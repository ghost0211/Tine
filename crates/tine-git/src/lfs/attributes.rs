use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::cli::GitCommandRunner;
use crate::error::{GitError, Result};
use crate::lfs::pointer::parse_pointer_bytes;
use crate::lfs::types::{
    LfsPointerStatus, LfsRenormalizeFileItem, LfsRenormalizeFileOutcome, LfsRenormalizePreview,
    LfsRenormalizeResult, LfsRuleAction, LfsRulePreview, LfsRuleSource, LfsRulesSnapshot,
    LfsTrackingRule, MAX_LFS_POINTER_BYTES,
};

const MAX_ATTRIBUTES_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_AFFECTED_PREVIEW_PATHS: usize = 200;

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Escapes a literal relative path for `.gitattributes` matching `git lfs track --filename`.
pub fn escape_gitattributes_literal_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len() + 8);
    for (idx, ch) in path.chars().enumerate() {
        match ch {
            ' ' => out.push_str("[[:space:]]"),
            '\\' | '[' | ']' | '*' | '?' => {
                out.push('\\');
                out.push(ch);
            }
            '#' | '!' if idx == 0 => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

/// Escapes a glob pattern containing spaces for `.gitattributes` (leaving glob wildcards intact).
pub fn normalize_gitattributes_pattern(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len() + 8);
    for ch in pattern.chars() {
        if ch == ' ' {
            out.push_str("[[:space:]]");
        } else {
            out.push(ch);
        }
    }
    out
}

/// Decodes `git lfs track`'s `[[:space:]]` and simple backslash escapes for human-readable display.
pub fn unescape_gitattributes_display(raw: &str) -> String {
    let replaced = raw.replace("[[:space:]]", " ");
    let mut out = String::with_capacity(replaced.len());
    let mut chars = replaced.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\'
            && let Some(next) = chars.next()
        {
            out.push(next);
            continue;
        }
        out.push(ch);
    }
    out
}

/// Validates a user-supplied tracking pattern or literal filename.
pub fn validate_track_pattern(input: &str, literal: bool) -> Result<String> {
    if input.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Pattern or file path cannot be empty.".into(),
        });
    }
    if input.trim().is_empty() {
        return Err(GitError::InvalidInput {
            message: "Pattern cannot be whitespace only.".into(),
        });
    }
    if input.chars().any(char::is_control) {
        return Err(GitError::InvalidInput {
            message: "Pattern cannot contain control characters or newlines.".into(),
        });
    }
    if input.contains('\\') && !literal {
        // Disallow Windows-style backslash separators or ambiguous escapes in glob input.
        return Err(GitError::InvalidInput {
            message: "Use forward slashes '/' in glob patterns (enable literal mode for filenames containing backslashes).".into(),
        });
    }
    if input.starts_with('/') || input.starts_with("//") {
        return Err(GitError::InvalidInput {
            message: "Pattern must be repository-relative (do not start with '/').".into(),
        });
    }
    // Reject Windows drive letter prefixes (e.g. C:/foo or C:\foo).
    let bytes = input.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(GitError::InvalidInput {
            message: "Pattern must be repository-relative, not a Windows drive path.".into(),
        });
    }
    for segment in input.split('/') {
        if segment == ".." {
            return Err(GitError::InvalidInput {
                message: "Pattern cannot contain '..' path traversal segments.".into(),
            });
        }
        if crate::worktree::contains_git_metadata_segment(Path::new(segment)) {
            return Err(GitError::InvalidInput {
                message: "Pattern cannot target the .git directory.".into(),
            });
        }
    }
    if !literal && input.ends_with('/') {
        return Err(GitError::InvalidInput {
            message: "Directory patterns ending with '/' are not valid Git LFS file patterns. Use e.g. 'dir/**'.".into(),
        });
    }
    if literal {
        if input.ends_with('/') {
            return Err(GitError::InvalidInput {
                message: "Select a file path, not a directory.".into(),
            });
        }
        Ok(escape_gitattributes_literal_path(input))
    } else {
        Ok(normalize_gitattributes_pattern(input))
    }
}

/// Validates a repository-relative literal path and ensures it does not escape via symlinks.
pub fn validate_safe_repo_file(workdir: &Path, path: &str) -> Result<PathBuf> {
    crate::cli::diff::validate_repo_relative_path(path)?;
    if path.chars().any(char::is_control) {
        return Err(GitError::InvalidInput {
            message: format!("Path contains disallowed control characters: {path}"),
        });
    }
    if crate::worktree::contains_git_metadata_segment(Path::new(path)) {
        return Err(GitError::InvalidInput {
            message: format!("Path cannot reference the .git directory: {path}"),
        });
    }
    let resolved = crate::conflict::resolve_worktree_entry_path(workdir, path)?;
    for component in Path::new(path).components() {
        if matches!(component, Component::CurDir | Component::ParentDir) {
            return Err(GitError::InvalidInput {
                message: format!("Path must be normalized: {path}"),
            });
        }
    }
    Ok(resolved)
}

fn split_attr_line(line: &str) -> std::result::Result<Option<(String, Vec<String>)>, String> {
    let trimmed = line.trim_end_matches('\r');
    let stripped = trimmed.trim_start();
    if stripped.is_empty() || stripped.starts_with('#') {
        return Ok(None);
    }
    let (pattern, rest) = if let Some(after_quote) = stripped.strip_prefix('"') {
        let mut pat = String::new();
        let mut chars = after_quote.chars();
        let mut closed = false;
        let mut consumed = 1usize;
        while let Some(ch) = chars.next() {
            consumed += ch.len_utf8();
            if ch == '\\' {
                let Some(esc) = chars.next() else {
                    return Err("Unterminated escape in quoted pattern.".into());
                };
                consumed += esc.len_utf8();
                pat.push('\\');
                pat.push(esc);
            } else if ch == '"' {
                closed = true;
                break;
            } else {
                pat.push(ch);
            }
        }
        if !closed {
            return Err("Unterminated double-quoted pattern.".into());
        }
        (pat, stripped[consumed..].trim_start())
    } else {
        let mut end = stripped.len();
        let mut escaped = false;
        for (idx, ch) in stripped.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
                continue;
            }
            if ch.is_ascii_whitespace() {
                end = idx;
                break;
            }
        }
        (stripped[..end].to_string(), stripped[end..].trim_start())
    };
    if pattern.is_empty() {
        return Err("Empty pattern in .gitattributes line.".into());
    }
    let attrs: Vec<String> = rest.split_whitespace().map(str::to_string).collect();
    Ok(Some((pattern, attrs)))
}

fn attr_value(attrs: &[String], name: &str) -> (Option<String>, bool) {
    let mut value = None;
    let mut excluded = false;
    for attr in attrs {
        if let Some((k, v)) = attr.split_once('=') {
            if k == name {
                value = Some(v.to_string());
                excluded = false;
            }
        } else if let Some(k) = attr.strip_prefix('-') {
            if k == name {
                value = Some("unset".to_string());
                excluded = true;
            }
        } else if let Some(k) = attr.strip_prefix('!') {
            if k == name {
                value = Some("unspecified".to_string());
                excluded = true;
            }
        } else if attr == name {
            value = Some("set".to_string());
            excluded = false;
        }
    }
    (value, excluded)
}

fn parse_rules_from_text(
    text: &str,
    source: LfsRuleSource,
    source_path: &str,
    editable: bool,
    read_only_reason: Option<String>,
) -> Vec<LfsTrackingRule> {
    let mut rules = Vec::new();
    for (idx, line) in text.lines().enumerate() {
        let line_no = idx + 1;
        match split_attr_line(line) {
            Ok(None) => {}
            Ok(Some((raw_pattern, attrs))) => {
                let (filter, filter_excluded) = attr_value(&attrs, "filter");
                let (diff, _) = attr_value(&attrs, "diff");
                let (merge, _) = attr_value(&attrs, "merge");
                let (text_attr, _) = attr_value(&attrs, "text");
                let lockable = attrs.iter().any(|a| a == "lockable");
                let mentions_lfs = filter.as_deref() == Some("lfs")
                    || diff.as_deref() == Some("lfs")
                    || merge.as_deref() == Some("lfs")
                    || (filter_excluded && attrs.iter().any(|a| a == "-filter" || a == "!filter"));
                if !mentions_lfs {
                    continue;
                }
                rules.push(LfsTrackingRule {
                    pattern: unescape_gitattributes_display(&raw_pattern),
                    raw_pattern,
                    line_number: line_no,
                    source,
                    source_path: source_path.to_string(),
                    attributes: attrs,
                    filter,
                    diff,
                    merge,
                    text: text_attr,
                    lockable,
                    is_excluded: filter_excluded,
                    editable,
                    read_only_reason: read_only_reason.clone(),
                    parse_error: None,
                });
            }
            Err(err) => {
                rules.push(LfsTrackingRule {
                    pattern: line.trim().to_string(),
                    raw_pattern: line.trim().to_string(),
                    line_number: line_no,
                    source,
                    source_path: source_path.to_string(),
                    attributes: Vec::new(),
                    filter: None,
                    diff: None,
                    merge: None,
                    text: None,
                    lockable: false,
                    is_excluded: false,
                    editable: false,
                    read_only_reason: Some("Rule line could not be parsed safely.".into()),
                    parse_error: Some(err),
                });
            }
        }
    }
    rules
}

pub(crate) struct RootAttrsStatus {
    pub exists: bool,
    pub is_symlink: bool,
    pub staged: bool,
    pub unstaged: bool,
    pub conflicted: bool,
    pub corrupt: bool,
    pub hash: Option<String>,
    pub text: Option<String>,
    pub line_ending: &'static str,
}

fn detect_line_ending(text: &str) -> &'static str {
    if text.contains("\r\n") { "\r\n" } else { "\n" }
}

pub(crate) async fn inspect_root_gitattributes(
    runner: &GitCommandRunner,
    workdir: &Path,
) -> Result<RootAttrsStatus> {
    let path = workdir.join(".gitattributes");
    let mut is_symlink = false;
    let mut exists = false;
    let mut corrupt = false;
    let mut text = None;
    let mut hash = None;
    let mut line_ending: &'static str = "\n";

    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            exists = true;
            if meta.file_type().is_symlink() {
                is_symlink = true;
            } else if !meta.file_type().is_file() || meta.len() > MAX_ATTRIBUTES_FILE_BYTES {
                corrupt = true;
            } else {
                let bytes = fs::read(&path)?;
                hash = Some(sha256_hex(&bytes));
                match String::from_utf8(bytes.clone()) {
                    Ok(decoded) => {
                        if decoded.contains('\0') {
                            corrupt = true;
                        } else {
                            line_ending = detect_line_ending(&decoded);
                            text = Some(decoded);
                        }
                    }
                    Err(_) => corrupt = true,
                }
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(GitError::Io(err)),
    }

    let mut staged = false;
    let mut unstaged = false;
    let mut conflicted = false;
    if let Ok(out) = runner
        .run_read(
            workdir,
            &[
                "--literal-pathspecs",
                "status",
                "--porcelain=v2",
                "--no-renames",
                "-z",
                "--",
                ".gitattributes",
            ],
        )
        .await
    {
        let status = crate::parse::status_v2::parse_status_v2_z(&out.stdout);
        staged = !status.staged.is_empty();
        unstaged = !status.unstaged.is_empty() || !status.untracked.is_empty();
        conflicted = !status.conflicted.is_empty();
    }
    if let Some(content) = &text
        && content.lines().any(|line| {
            line.starts_with("<<<<<<< ") || line == "=======" || line.starts_with(">>>>>>> ")
        })
    {
        conflicted = true;
    }

    Ok(RootAttrsStatus {
        exists,
        is_symlink,
        staged,
        unstaged,
        conflicted,
        corrupt,
        hash,
        text,
        line_ending,
    })
}

fn read_small_text_file(path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink()
        || !meta.file_type().is_file()
        || meta.len() > MAX_ATTRIBUTES_FILE_BYTES
    {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    String::from_utf8(bytes).ok()
}

/// Discovers LFS tracking rules from root `.gitattributes`, subdirectory `.gitattributes`,
/// `info/attributes`, and global attributes without mutating the repository.
pub async fn list_lfs_rules(
    runner: &GitCommandRunner,
    workdir: Option<&Path>,
    git_dir: &Path,
    common_dir: &Path,
) -> Result<LfsRulesSnapshot> {
    let mut rules = Vec::new();
    let mut warnings = Vec::new();

    let (
        root_attributes_hash,
        root_attributes_exists,
        root_attributes_staged,
        root_attributes_unstaged,
        root_attributes_conflicted,
        root_attributes_corrupt,
        root_attributes_symlink,
    ) = if let Some(wd) = workdir {
        let root = inspect_root_gitattributes(runner, wd).await?;
        let editable = !root.is_symlink && !root.conflicted && !root.corrupt;
        let ro_reason = if root.is_symlink {
            warnings.push(
                ".gitattributes is a symbolic link and cannot be edited automatically.".into(),
            );
            Some(".gitattributes is a symbolic link.".into())
        } else if root.conflicted {
            warnings.push(
                ".gitattributes has unresolved conflicts; resolve them before editing LFS rules."
                    .into(),
            );
            Some(".gitattributes has merge conflicts.".into())
        } else if root.corrupt {
            warnings.push(".gitattributes is not valid UTF-8 or exceeds the safety limit.".into());
            Some(".gitattributes cannot be edited safely.".into())
        } else {
            None
        };
        if let Some(content) = &root.text {
            rules.extend(parse_rules_from_text(
                content,
                LfsRuleSource::RootGitattributes,
                ".gitattributes",
                editable,
                ro_reason,
            ));
        }

        // Subdirectory .gitattributes (tracked and untracked, excluding ignored files).
        if let Ok(out) = runner
            .run_read(
                wd,
                &[
                    "ls-files",
                    "--cached",
                    "--others",
                    "--exclude-standard",
                    "-z",
                    "--",
                    ":(glob)**/.gitattributes",
                ],
            )
            .await
        {
            let mut seen_subdirs = BTreeSet::new();
            for raw_path in out.stdout.split(|b| *b == 0) {
                if raw_path.is_empty() {
                    continue;
                }
                let rel = String::from_utf8_lossy(raw_path).into_owned();
                if rel == ".gitattributes" || !seen_subdirs.insert(rel.clone()) {
                    continue;
                }
                if let Ok(safe) = validate_safe_repo_file(wd, &rel)
                    && let Some(content) = read_small_text_file(&safe)
                {
                    rules.extend(parse_rules_from_text(
                        &content,
                        LfsRuleSource::SubdirGitattributes,
                        &rel,
                        false,
                        Some(
                            "Subdirectory .gitattributes rules are read-only in this release."
                                .into(),
                        ),
                    ));
                }
            }
        }
        (
            root.hash,
            root.exists,
            root.staged,
            root.unstaged,
            root.conflicted,
            root.corrupt,
            root.is_symlink,
        )
    } else {
        (None, false, false, false, false, false, false)
    };

    // <common_dir>/info/attributes (and per-worktree git_dir/info/attributes if different)
    let mut info_candidates = vec![common_dir.join("info").join("attributes")];
    if git_dir != common_dir {
        info_candidates.push(git_dir.join("info").join("attributes"));
    }
    for info_path in info_candidates {
        if let Some(content) = read_small_text_file(&info_path) {
            let label = info_path.to_string_lossy().into_owned();
            rules.extend(parse_rules_from_text(
                &content,
                LfsRuleSource::InfoAttributes,
                &label,
                false,
                Some(
                    ".git/info/attributes rules are local overrides and are read-only in Tine."
                        .into(),
                ),
            ));
        }
    }

    // Global core.attributesFile (if configured)
    if let Some(wd) = workdir
        && let Ok(out) = runner
            .run_read(wd, &["config", "--path", "--get", "core.attributesFile"])
            .await
    {
        let global_path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !global_path.is_empty()
            && let Some(content) = read_small_text_file(Path::new(&global_path))
        {
            rules.extend(parse_rules_from_text(
                &content,
                LfsRuleSource::GlobalAttributes,
                &global_path,
                false,
                Some("Global Git attributes are read-only in Tine.".into()),
            ));
        }
    }

    Ok(LfsRulesSnapshot {
        rules,
        root_attributes_hash,
        root_attributes_exists,
        root_attributes_staged,
        root_attributes_unstaged,
        root_attributes_conflicted,
        root_attributes_corrupt,
        root_attributes_symlink,
        warnings,
    })
}

/// Batch queries effective Git attributes for a slice of paths in a single `git check-attr` call.
pub async fn check_attrs_batch(
    runner: &GitCommandRunner,
    workdir: &Path,
    paths: &[String],
    attrs: &[&str],
) -> Result<BTreeMap<String, BTreeMap<String, String>>> {
    let mut map: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    if paths.is_empty() || attrs.is_empty() {
        return Ok(map);
    }
    let mut args = vec!["check-attr", "-z", "--stdin"];
    args.extend_from_slice(attrs);
    let mut stdin_bytes = Vec::new();
    for p in paths {
        stdin_bytes.extend_from_slice(p.as_bytes());
        stdin_bytes.push(0);
    }
    let output = runner
        .run_write_with_env(
            workdir,
            &args,
            Some(&stdin_bytes),
            &[("GIT_OPTIONAL_LOCKS", "0")],
        )
        .await?;
    let parts: Vec<&[u8]> = output.stdout.split(|b| *b == 0).collect();
    let mut idx = 0usize;
    while idx + 2 < parts.len() {
        let path = String::from_utf8_lossy(parts[idx]).into_owned();
        let attr = String::from_utf8_lossy(parts[idx + 1]).into_owned();
        let val = String::from_utf8_lossy(parts[idx + 2]).into_owned();
        if !path.is_empty() && !attr.is_empty() {
            map.entry(path).or_default().insert(attr, val);
        }
        idx += 3;
    }
    Ok(map)
}

fn format_lfs_rule_line(raw_pattern: &str, lockable: bool) -> String {
    if lockable {
        format!("{raw_pattern} filter=lfs diff=lfs merge=lfs -text lockable")
    } else {
        format!("{raw_pattern} filter=lfs diff=lfs merge=lfs -text")
    }
}

fn compute_track_content(
    existing: Option<&str>,
    raw_pattern: &str,
    lockable: bool,
    line_ending: &str,
) -> (String, String, bool) {
    let existing = existing.unwrap_or("");
    let target_line = format_lfs_rule_line(raw_pattern, lockable);
    let mut out_lines: Vec<String> = Vec::new();
    let mut updated_existing = false;
    let mut duplicate = false;

    for line in existing.lines() {
        let clean = line.trim_end_matches('\r');
        if let Ok(Some((pat, attrs))) = split_attr_line(clean)
            && pat == raw_pattern
        {
            let (filter, excluded) = attr_value(&attrs, "filter");
            let has_lockable = attrs.iter().any(|a| a == "lockable");
            if filter.as_deref() == Some("lfs") && !excluded && has_lockable == lockable {
                duplicate = true;
                out_lines.push(clean.to_string());
                updated_existing = true;
                continue;
            }
            // Preserve unrelated non-LFS attributes on the same line.
            let mut kept: Vec<String> = attrs
                .into_iter()
                .filter(|a| {
                    !matches!(
                        a.as_str(),
                        "filter=lfs"
                            | "diff=lfs"
                            | "merge=lfs"
                            | "-text"
                            | "lockable"
                            | "-filter"
                            | "!filter"
                    )
                })
                .collect();
            let mut merged = vec![
                "filter=lfs".to_string(),
                "diff=lfs".to_string(),
                "merge=lfs".to_string(),
                "-text".to_string(),
            ];
            if lockable {
                merged.push("lockable".to_string());
            }
            merged.append(&mut kept);
            let new_line = format!("{raw_pattern} {}", merged.join(" "));
            out_lines.push(new_line);
            updated_existing = true;
            continue;
        }
        out_lines.push(clean.to_string());
    }

    if !updated_existing {
        out_lines.push(target_line.clone());
    }
    let mut content = out_lines.join(line_ending);
    if !content.is_empty() {
        content.push_str(line_ending);
    }
    let diff = if duplicate {
        String::new()
    } else if updated_existing {
        format!("~ {target_line}")
    } else {
        format!("+ {target_line}")
    };
    (content, diff, duplicate)
}

fn compute_untrack_content(
    existing: &str,
    target_raw_pattern: &str,
    line_ending: &str,
) -> (String, Vec<String>, bool) {
    let mut out_lines: Vec<String> = Vec::new();
    let mut diff_lines: Vec<String> = Vec::new();
    let mut matched = false;
    let display_target = unescape_gitattributes_display(target_raw_pattern);

    for line in existing.lines() {
        let clean = line.trim_end_matches('\r');
        if let Ok(Some((pat, attrs))) = split_attr_line(clean) {
            let (filter, _) = attr_value(&attrs, "filter");
            let matches_pattern =
                pat == target_raw_pattern || unescape_gitattributes_display(&pat) == display_target;
            if matches_pattern && filter.as_deref() == Some("lfs") {
                matched = true;
                let kept: Vec<String> = attrs
                    .into_iter()
                    .filter(|a| {
                        !matches!(
                            a.as_str(),
                            "filter=lfs" | "diff=lfs" | "merge=lfs" | "-text" | "lockable"
                        )
                    })
                    .collect();
                if kept.is_empty() {
                    diff_lines.push(format!("- {clean}"));
                } else {
                    let replacement = format!("{pat} {}", kept.join(" "));
                    diff_lines.push(format!("- {clean}"));
                    diff_lines.push(format!("+ {replacement}"));
                    out_lines.push(replacement);
                }
                continue;
            }
        }
        out_lines.push(clean.to_string());
    }

    let mut content = out_lines.join(line_ending);
    if !content.is_empty() {
        content.push_str(line_ending);
    }
    (content, diff_lines, matched)
}

async fn list_tracked_files_matching_pattern(
    runner: &GitCommandRunner,
    workdir: &Path,
    pattern: &str,
    literal: bool,
) -> (Vec<String>, usize) {
    let args: Vec<&str> = if literal {
        vec!["--literal-pathspecs", "ls-files", "-z", "--", pattern]
    } else {
        // In .gitattributes, patterns without '/' match at any directory depth;
        // Git pathspecs require `:(glob)**/<pattern>` to match nested files too.
        let glob_spec = if pattern.contains('/') {
            format!(":(glob){}", pattern.strip_prefix('/').unwrap_or(pattern))
        } else {
            format!(":(glob)**/{pattern}")
        };
        let Ok(out) = runner
            .run_read(workdir, &["ls-files", "-z", "--", &glob_spec])
            .await
        else {
            return (Vec::new(), 0);
        };
        let all: Vec<String> = out
            .stdout
            .split(|b| *b == 0)
            .filter(|s| !s.is_empty())
            .map(|s| String::from_utf8_lossy(s).into_owned())
            .collect();
        let total = all.len();
        return (
            all.into_iter().take(MAX_AFFECTED_PREVIEW_PATHS).collect(),
            total,
        );
    };
    let Ok(out) = runner.run_read(workdir, &args).await else {
        return (Vec::new(), 0);
    };
    let all: Vec<String> = out
        .stdout
        .split(|b| *b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).into_owned())
        .collect();
    let total = all.len();
    (
        all.into_iter().take(MAX_AFFECTED_PREVIEW_PATHS).collect(),
        total,
    )
}

async fn read_head_oid(runner: &GitCommandRunner, repo_path: &Path) -> Option<String> {
    runner
        .run_read(repo_path, &["rev-parse", "--verify", "HEAD"])
        .await
        .ok()
        .and_then(|out| {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            (!s.is_empty()).then_some(s)
        })
}

/// Previews adding a Git LFS tracking rule to the repository root `.gitattributes`.
pub async fn preview_track_rule(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    common_dir: &Path,
    input_pattern: &str,
    literal: bool,
    lockable: bool,
) -> Result<LfsRulePreview> {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let effective_pattern = match validate_track_pattern(input_pattern, literal) {
        Ok(p) => p,
        Err(err) => {
            errors.push(err.to_string());
            return Ok(LfsRulePreview {
                action: LfsRuleAction::Track,
                input_pattern: input_pattern.to_string(),
                effective_pattern: String::new(),
                literal,
                lockable,
                valid: false,
                duplicate: false,
                errors,
                warnings,
                target_file: ".gitattributes".into(),
                diff_preview: String::new(),
                affected_tracked_files: Vec::new(),
                affected_tracked_count: 0,
                other_covering_rules: Vec::new(),
                expected_root_attributes_hash: None,
                expected_head_oid: read_head_oid(runner, workdir).await,
            });
        }
    };

    if literal && let Err(err) = validate_safe_repo_file(workdir, input_pattern) {
        errors.push(err.to_string());
    }

    let root = inspect_root_gitattributes(runner, workdir).await?;
    if root.is_symlink {
        errors.push("Root .gitattributes is a symbolic link and will not be modified.".into());
    }
    if root.conflicted {
        errors.push("Root .gitattributes has unresolved conflicts. Resolve them first.".into());
    }
    if root.corrupt {
        errors.push("Root .gitattributes cannot be parsed safely (non-UTF-8 or oversized).".into());
    }
    if root.staged {
        warnings.push("Root .gitattributes already has staged edits; this change will be written to the working tree only without modifying staged changes.".into());
    }
    if root.unstaged {
        warnings.push("Root .gitattributes has unstaged edits; Tine will preserve all existing unrelated lines.".into());
    }

    let (_, diff_preview, duplicate) = compute_track_content(
        root.text.as_deref(),
        &effective_pattern,
        lockable,
        root.line_ending,
    );
    if duplicate {
        warnings.push("This exact Git LFS tracking rule already exists in .gitattributes.".into());
    }

    let (affected_tracked_files, affected_tracked_count) =
        list_tracked_files_matching_pattern(runner, workdir, input_pattern, literal).await;
    if affected_tracked_count > 0 {
        warnings.push(format!(
            "{affected_tracked_count} already-tracked file(s) match this pattern. Adding the rule does not automatically convert them; use Renormalize afterwards."
        ));
    }

    let snapshot = list_lfs_rules(runner, Some(workdir), git_dir, common_dir).await?;
    let other_covering_rules: Vec<String> = snapshot
        .rules
        .iter()
        .filter(|r| {
            r.source != LfsRuleSource::RootGitattributes
                && (r.raw_pattern == effective_pattern
                    || r.pattern == unescape_gitattributes_display(&effective_pattern))
        })
        .map(|r| format!("{} (line {}): {}", r.source_path, r.line_number, r.pattern))
        .collect();

    Ok(LfsRulePreview {
        action: LfsRuleAction::Track,
        input_pattern: input_pattern.to_string(),
        effective_pattern,
        literal,
        lockable,
        valid: errors.is_empty() && !duplicate,
        duplicate,
        errors,
        warnings,
        target_file: ".gitattributes".into(),
        diff_preview,
        affected_tracked_files,
        affected_tracked_count,
        other_covering_rules,
        expected_root_attributes_hash: root.hash,
        expected_head_oid: read_head_oid(runner, workdir).await,
    })
}

/// Applies a validated Track rule to root `.gitattributes` after verifying the snapshot hash.
#[allow(clippy::too_many_arguments)]
pub async fn apply_track_rule(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    common_dir: &Path,
    input_pattern: &str,
    literal: bool,
    lockable: bool,
    expected_root_attributes_hash: Option<&str>,
) -> Result<LfsRulesSnapshot> {
    let effective_pattern = validate_track_pattern(input_pattern, literal)?;
    if literal {
        validate_safe_repo_file(workdir, input_pattern)?;
    }
    let root = inspect_root_gitattributes(runner, workdir).await?;
    if root.hash.as_deref() != expected_root_attributes_hash {
        return Err(GitError::StaleSnapshot {
            message: ".gitattributes changed since the preview was opened. Refresh and review the rule again.".into(),
        });
    }
    if root.is_symlink || root.conflicted || root.corrupt {
        return Err(GitError::InvalidInput {
            message: "Root .gitattributes cannot be modified safely (symlink, conflicted, or unreadable).".into(),
        });
    }
    let (next_content, _, duplicate) = compute_track_content(
        root.text.as_deref(),
        &effective_pattern,
        lockable,
        root.line_ending,
    );
    if !duplicate {
        write_atomic_file(&workdir.join(".gitattributes"), next_content.as_bytes())?;
    }
    list_lfs_rules(runner, Some(workdir), git_dir, common_dir).await
}

/// Previews removing a Git LFS tracking rule from the repository root `.gitattributes`.
pub async fn preview_untrack_rule(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    common_dir: &Path,
    pattern: &str,
) -> Result<LfsRulePreview> {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    if pattern.is_empty() || pattern.chars().any(char::is_control) {
        errors.push("Select a valid rule pattern to untrack.".into());
    }
    let root = inspect_root_gitattributes(runner, workdir).await?;
    if !root.exists {
        errors.push("Root .gitattributes does not exist.".into());
    }
    if root.is_symlink {
        errors.push("Root .gitattributes is a symbolic link and will not be modified.".into());
    }
    if root.conflicted {
        errors.push("Root .gitattributes has unresolved conflicts.".into());
    }
    if root.corrupt {
        errors.push("Root .gitattributes cannot be parsed safely.".into());
    }
    if root.staged {
        warnings.push(
            "Root .gitattributes has staged edits; untracking updates the working tree file only."
                .into(),
        );
    }
    warnings.push(
        "Existing LFS objects and historical commits are not converted or deleted by untracking."
            .into(),
    );

    let (_, diff_lines, matched) = match root.text.as_deref() {
        Some(text) => compute_untrack_content(text, pattern, root.line_ending),
        None => (String::new(), Vec::new(), false),
    };
    if !matched {
        errors.push("No matching editable Git LFS rule was found in root .gitattributes.".into());
    }

    let snapshot = list_lfs_rules(runner, Some(workdir), git_dir, common_dir).await?;
    let display_target = unescape_gitattributes_display(pattern);
    let other_covering_rules: Vec<String> = snapshot
        .rules
        .iter()
        .filter(|r| {
            !r.is_excluded
                && r.filter.as_deref() == Some("lfs")
                && !(r.source == LfsRuleSource::RootGitattributes
                    && (r.raw_pattern == pattern || r.pattern == display_target))
        })
        .map(|r| format!("{} (line {}): {}", r.source_path, r.line_number, r.pattern))
        .collect();
    if !other_covering_rules.is_empty() {
        warnings.push(
            "Other LFS rules exist in this repository and may continue covering matching files."
                .into(),
        );
    }

    let (affected_tracked_files, affected_tracked_count) =
        list_tracked_files_matching_pattern(runner, workdir, &display_target, false).await;

    Ok(LfsRulePreview {
        action: LfsRuleAction::Untrack,
        input_pattern: pattern.to_string(),
        effective_pattern: pattern.to_string(),
        literal: false,
        lockable: false,
        valid: errors.is_empty(),
        duplicate: false,
        errors,
        warnings,
        target_file: ".gitattributes".into(),
        diff_preview: diff_lines.join("\n"),
        affected_tracked_files,
        affected_tracked_count,
        other_covering_rules,
        expected_root_attributes_hash: root.hash,
        expected_head_oid: read_head_oid(runner, workdir).await,
    })
}

/// Removes only the targeted Git LFS rule from root `.gitattributes` while preserving comments
/// and unrelated attributes.
pub async fn apply_untrack_rule(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    common_dir: &Path,
    pattern: &str,
    expected_root_attributes_hash: Option<&str>,
) -> Result<LfsRulesSnapshot> {
    let root = inspect_root_gitattributes(runner, workdir).await?;
    if root.hash.as_deref() != expected_root_attributes_hash {
        return Err(GitError::StaleSnapshot {
            message: ".gitattributes changed since the preview was opened. Refresh and try again."
                .into(),
        });
    }
    if root.is_symlink || root.conflicted || root.corrupt {
        return Err(GitError::InvalidInput {
            message: "Root .gitattributes cannot be modified safely.".into(),
        });
    }
    let Some(existing) = root.text.as_deref() else {
        return Err(GitError::InvalidInput {
            message: "Root .gitattributes does not exist.".into(),
        });
    };
    let (next_content, _, matched) = compute_untrack_content(existing, pattern, root.line_ending);
    if !matched {
        return Err(GitError::InvalidInput {
            message: "No matching editable Git LFS rule found in root .gitattributes.".into(),
        });
    }
    write_atomic_file(&workdir.join(".gitattributes"), next_content.as_bytes())?;
    list_lfs_rules(runner, Some(workdir), git_dir, common_dir).await
}

fn write_atomic_file(target: &Path, bytes: &[u8]) -> Result<()> {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let tmp_name = format!(".tine-tmp-{}.attributes", uuid::Uuid::new_v4());
    let tmp_path = parent.join(tmp_name);
    fs::write(&tmp_path, bytes)?;
    if let Ok(file) = fs::File::open(&tmp_path) {
        let _ = file.sync_all();
    }
    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(GitError::Io(err));
    }
    Ok(())
}

async fn read_index_blob_oid_and_pointer(
    runner: &GitCommandRunner,
    handle: &crate::read::GixRepoHandle,
    workdir: &Path,
    path: &str,
) -> (Option<String>, bool, Option<String>, Option<u64>) {
    let spec = format!(":{path}");
    let Ok(out) = runner
        .run_read(workdir, &["ls-files", "--stage", "-z", "--", path])
        .await
    else {
        return (None, false, None, None);
    };
    let mut oid_opt = None;
    for rec in out.stdout.split(|b| *b == 0) {
        if let Some(tab) = rec.iter().position(|b| *b == b'\t')
            && &rec[tab + 1..] == path.as_bytes()
        {
            let meta = &rec[..tab];
            let meta_s = String::from_utf8_lossy(meta);
            let mut parts = meta_s.split_whitespace();
            let (_mode, oid, stage) = (parts.next(), parts.next(), parts.next());
            if stage == Some("0") {
                oid_opt = oid.map(str::to_string);
            }
        }
    }
    let _ = spec;
    let Some(oid_hex) = oid_opt else {
        return (None, false, None, None);
    };
    let Ok(oid) = gix::hash::ObjectId::from_hex(oid_hex.as_bytes()) else {
        return (Some(oid_hex), false, None, None);
    };
    let repo = handle.open_local();
    let Ok(header) = repo.find_header(oid) else {
        return (Some(oid_hex), false, None, None);
    };
    if header.kind() != gix::objs::Kind::Blob || header.size() > MAX_LFS_POINTER_BYTES as u64 {
        return (Some(oid_hex), false, None, None);
    }
    if let Ok(blob) = repo.find_blob(oid) {
        let parsed = parse_pointer_bytes(&blob.data);
        if parsed.status == LfsPointerStatus::Valid
            && let Some(ptr) = parsed.pointer
        {
            return (Some(oid_hex), true, Some(ptr.oid), Some(ptr.size));
        }
    }
    (Some(oid_hex), false, None, None)
}

/// Previews renormalizing an explicit list of already-tracked files into Git LFS pointers.
pub async fn preview_renormalize(
    runner: &GitCommandRunner,
    handle: &crate::read::GixRepoHandle,
    workdir: &Path,
    paths: &[String],
) -> Result<LfsRenormalizePreview> {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let mut unique_paths: Vec<String> = Vec::new();
    let mut seen = BTreeSet::new();
    for raw in paths {
        if seen.insert(raw.clone()) {
            unique_paths.push(raw.clone());
        }
    }
    if unique_paths.is_empty() {
        errors.push("Select at least one tracked file to renormalize.".into());
    }

    let root = inspect_root_gitattributes(runner, workdir).await?;
    let head_oid = read_head_oid(runner, workdir).await;
    if root.staged || root.unstaged {
        warnings.push("Root .gitattributes has uncommitted changes; Tine will not stage .gitattributes automatically.".into());
    }

    let attrs_map = check_attrs_batch(runner, workdir, &unique_paths, &["filter"])
        .await
        .unwrap_or_default();

    // Single status query for all selected paths
    let mut status_args = vec![
        "--literal-pathspecs",
        "status",
        "--porcelain=v2",
        "--no-renames",
        "-z",
        "--",
    ];
    for p in &unique_paths {
        status_args.push(p.as_str());
    }
    let status = match runner.run_read(workdir, &status_args).await {
        Ok(out) => crate::parse::status_v2::parse_status_v2_z(&out.stdout),
        Err(_) => crate::types::StatusSummary::default(),
    };
    let staged_set: BTreeSet<&str> = status.staged.iter().map(|e| e.path.as_str()).collect();
    let unstaged_set: BTreeSet<&str> = status.unstaged.iter().map(|e| e.path.as_str()).collect();
    let conflict_set: BTreeSet<&str> = status.conflicted.iter().map(|e| e.path.as_str()).collect();

    let mut files = Vec::with_capacity(unique_paths.len());
    let mut hasher = Sha256::new();
    hasher.update(b"renormalize-v1\0");
    hasher.update(head_oid.as_deref().unwrap_or("unborn").as_bytes());
    hasher.update(b"\0");
    hasher.update(root.hash.as_deref().unwrap_or("none").as_bytes());
    hasher.update(b"\0");

    let mut eligible_count = 0usize;
    let mut blocked_count = 0usize;

    for path in &unique_paths {
        let mut block_reason = None;
        let resolved = validate_safe_repo_file(workdir, path);
        let worktree_size = match &resolved {
            Ok(full) => match fs::symlink_metadata(full) {
                Ok(meta) if meta.file_type().is_file() => Some(meta.len()),
                Ok(meta) if meta.file_type().is_symlink() => {
                    block_reason = Some("Symbolic links cannot be renormalized into LFS.".into());
                    None
                }
                Ok(_) => {
                    block_reason = Some("Only regular files can be renormalized.".into());
                    None
                }
                Err(_) => {
                    block_reason = Some("File is missing from the working tree.".into());
                    None
                }
            },
            Err(err) => {
                block_reason = Some(err.to_string());
                None
            }
        };

        let (index_oid, already_pointer, _, _) =
            read_index_blob_oid_and_pointer(runner, handle, workdir, path).await;
        let is_tracked = index_oid.is_some();
        let effective_filter = attrs_map
            .get(path)
            .and_then(|m| m.get("filter"))
            .cloned()
            .filter(|v| v != "unspecified" && v != "unset");
        let has_staged_changes = staged_set.contains(path.as_str());
        let has_unstaged_changes = unstaged_set.contains(path.as_str());
        let has_conflict = conflict_set.contains(path.as_str());

        if block_reason.is_none() {
            if has_conflict {
                block_reason = Some("File has unresolved merge conflicts.".into());
            } else if !is_tracked {
                block_reason = Some("File is not currently tracked in the Git index.".into());
            } else if effective_filter.as_deref() != Some("lfs") {
                block_reason =
                    Some("File does not match an active filter=lfs attribute rule.".into());
            } else if has_staged_changes && has_unstaged_changes {
                block_reason = Some("File has both staged and unstaged changes (partial staging). Commit, unstage, or discard one side first.".into());
            } else if already_pointer {
                block_reason = Some("Index entry is already a valid Git LFS pointer.".into());
            }
        }

        let eligible = block_reason.is_none();
        if eligible {
            eligible_count += 1;
        } else {
            blocked_count += 1;
        }

        hasher.update(path.as_bytes());
        hasher.update(b"\0");
        hasher.update(index_oid.as_deref().unwrap_or("none").as_bytes());
        hasher.update(b"\0");
        hasher.update(effective_filter.as_deref().unwrap_or("none").as_bytes());
        hasher.update(b"\0");
        hasher.update(
            worktree_size
                .map(|s| s.to_string())
                .unwrap_or_default()
                .as_bytes(),
        );
        hasher
            .update(format!("{has_staged_changes}{has_unstaged_changes}{has_conflict}").as_bytes());
        hasher.update(b"\n");

        files.push(LfsRenormalizeFileItem {
            path: path.clone(),
            effective_filter,
            is_tracked,
            already_pointer,
            has_staged_changes,
            has_unstaged_changes,
            has_conflict,
            worktree_size,
            index_oid,
            eligible,
            block_reason,
        });
    }

    let snapshot_id: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if eligible_count > 0 {
        warnings.push("Renormalizing stages the selected file(s) as Git LFS pointers in the index. It does not commit or rewrite history.".into());
    }

    Ok(LfsRenormalizePreview {
        files,
        valid: errors.is_empty() && blocked_count == 0 && eligible_count > 0,
        eligible_count,
        blocked_count,
        root_attributes_hash: root.hash,
        head_oid,
        snapshot_id,
        warnings,
        errors,
    })
}

/// Renormalizes strictly the user-selected tracked files after re-verifying the preview snapshot.
pub async fn execute_renormalize(
    runner: &GitCommandRunner,
    handle: &crate::read::GixRepoHandle,
    workdir: &Path,
    paths: &[String],
    expected_snapshot_id: &str,
) -> Result<LfsRenormalizeResult> {
    let preview = preview_renormalize(runner, handle, workdir, paths).await?;
    if preview.snapshot_id != expected_snapshot_id {
        return Err(GitError::StaleSnapshot {
            message: "Repository state, .gitattributes, or selected files changed since the renormalization preview. Re-preview before continuing.".into(),
        });
    }
    if !preview.valid {
        let first_err = preview
            .files
            .iter()
            .find_map(|f| f.block_reason.clone())
            .or_else(|| preview.errors.first().cloned())
            .unwrap_or_else(|| "Selected files cannot be renormalized safely.".into());
        return Err(GitError::InvalidInput { message: first_err });
    }

    let mut args = vec!["--literal-pathspecs", "add", "--renormalize", "--"];
    for item in &preview.files {
        args.push(item.path.as_str());
    }
    runner.run_write(workdir, &args, None).await?;

    let mut outcomes = Vec::with_capacity(preview.files.len());
    let mut converted_count = 0usize;
    let mut warnings = Vec::new();
    for item in &preview.files {
        let (after_oid, is_ptr, ptr_oid, ptr_size) =
            read_index_blob_oid_and_pointer(runner, handle, workdir, &item.path).await;
        if is_ptr {
            converted_count += 1;
        } else {
            warnings.push(format!(
                "'{}' was staged, but its index blob is not a valid Git LFS pointer. Confirm filter.lfs.clean is configured.",
                item.path
            ));
        }
        outcomes.push(LfsRenormalizeFileOutcome {
            path: item.path.clone(),
            before_oid: item.index_oid.clone(),
            after_oid,
            converted_to_pointer: is_ptr,
            pointer_oid: ptr_oid,
            pointer_size: ptr_size,
            note: if is_ptr {
                Some("Staged as valid Git LFS pointer.".into())
            } else {
                Some("Index entry is not a valid Git LFS pointer.".into())
            },
        });
    }

    let ok = converted_count == outcomes.len();
    let message = if ok {
        format!("Renormalized {converted_count} file(s) into Git LFS pointers in the index.")
    } else {
        format!(
            "Renormalized {converted_count}/{} file(s); review warnings for remaining files.",
            outcomes.len()
        )
    };
    Ok(LfsRenormalizeResult {
        ok,
        converted_count,
        files: outcomes,
        message,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_escapes_track_patterns() {
        assert_eq!(validate_track_pattern("*.psd", false).unwrap(), "*.psd");
        assert_eq!(
            validate_track_pattern("assets/**/*.bin", false).unwrap(),
            "assets/**/*.bin"
        );
        assert_eq!(
            validate_track_pattern("dir/中文 file.bin", false).unwrap(),
            "dir/中文[[:space:]]file.bin"
        );
        assert_eq!(
            validate_track_pattern("dir/file [1],a*.bin", true).unwrap(),
            r"dir/file[[:space:]]\[1\],a\*.bin"
        );
        assert_eq!(
            validate_track_pattern("-dash.bin", true).unwrap(),
            "-dash.bin"
        );
        assert_eq!(
            validate_track_pattern("#hash.bin", true).unwrap(),
            r"\#hash.bin"
        );
        assert_eq!(
            validate_track_pattern("!bang.bin", true).unwrap(),
            r"\!bang.bin"
        );

        assert!(validate_track_pattern("", false).is_err());
        assert!(validate_track_pattern("../secret.bin", false).is_err());
        assert!(validate_track_pattern("/abs/file.bin", false).is_err());
        assert!(validate_track_pattern(".git/config", false).is_err());
        assert!(validate_track_pattern("C:/windows/file.bin", false).is_err());
        assert!(validate_track_pattern("a\nb", false).is_err());
        assert!(validate_track_pattern("dir/", true).is_err());
    }

    #[test]
    fn tracks_and_untracks_preserving_comments_and_unrelated_attrs() {
        let initial = "# header comment\n*.txt text eol=lf\n*.bin filter=lfs diff=lfs merge=lfs -text eol=lf\n";
        let (added, diff, dup) = compute_track_content(Some(initial), "*.psd", true, "\n");
        assert!(!dup);
        assert!(diff.contains("*.psd filter=lfs diff=lfs merge=lfs -text lockable"));
        assert!(added.contains("# header comment"));
        assert!(added.contains("*.txt text eol=lf"));

        let (_, _, dup2) = compute_track_content(Some(&added), "*.psd", true, "\n");
        assert!(dup2);

        let (removed, rem_diff, matched) = compute_untrack_content(&added, "*.bin", "\n");
        assert!(matched);
        assert!(removed.contains("# header comment"));
        assert!(removed.contains("*.txt text eol=lf"));
        assert!(removed.contains("*.bin eol=lf"));
        assert!(!removed.contains("*.bin filter=lfs"));
        assert!(removed.contains("*.psd filter=lfs"));
        assert_eq!(rem_diff.len(), 2);

        let (removed2, _, matched2) = compute_untrack_content(&removed, "*.psd", "\n");
        assert!(matched2);
        assert!(!removed2.contains("*.psd"));
        assert!(removed2.contains("# header comment"));
    }

    #[test]
    fn decodes_git_lfs_space_and_bracket_escapes() {
        assert_eq!(
            unescape_gitattributes_display(r"dir/file[[:space:]]\[1\],a.bin"),
            "dir/file [1],a.bin"
        );
    }
}
