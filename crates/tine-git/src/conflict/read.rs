use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use gix::hash::ObjectId;
use sha2::{Digest, Sha256};

use crate::cli::GitCommandRunner;
use crate::cli::diff::validate_repo_relative_path;
use crate::cli::status::get_status;
use crate::error::{GitError, Result};
use crate::read::GixRepoHandle;
use crate::rebase::types::RepoOperationKind;
use crate::types::{ConflictEntry, ConflictKind, StatusSummary};

use super::types::{
    ConflictContentKind, ConflictFile, ConflictSideLabel, ConflictSnapshot, ConflictSourceLabels,
    ConflictStyleConfig, DEFAULT_CONFLICT_MARKER_SIZE, MAX_CONFLICT_MERGE_BYTES,
    MAX_CONFLICT_MERGE_LINES, StageInfo, WorktreeEntryKind, WorktreeFileInfo, is_binary_bytes,
};

pub const UTF8_BOM: &[u8] = b"\xEF\xBB\xBF";

pub fn validate_conflict_path(path: &str) -> Result<()> {
    validate_repo_relative_path(path)?;
    let p = Path::new(path);
    let mut has_normal = false;
    for component in p.components() {
        match component {
            Component::Normal(part) => {
                has_normal = true;
                if part
                    .to_str()
                    .is_some_and(|s| s.eq_ignore_ascii_case(".git"))
                {
                    return Err(GitError::InvalidInput {
                        message: format!("path cannot reference the .git directory: {path}"),
                    });
                }
            }
            Component::CurDir => {
                return Err(GitError::InvalidInput {
                    message: format!("path must be a normalized repository-relative path: {path}"),
                });
            }
            _ => {
                return Err(GitError::InvalidInput {
                    message: format!("invalid repository-relative path: {path}"),
                });
            }
        }
    }
    if !has_normal {
        return Err(GitError::InvalidInput {
            message: format!("invalid repository-relative path: {path}"),
        });
    }
    Ok(())
}

/// Resolves a repository-relative path to an entry inside the working tree.
/// Rejects symlinked parent directories so writes cannot escape the repository.
pub fn resolve_worktree_entry_path(workdir: &Path, path: &str) -> Result<PathBuf> {
    validate_conflict_path(path)?;
    let canonical_root = fs::canonicalize(workdir).map_err(|err| GitError::InvalidInput {
        message: format!(
            "working tree is unavailable ({}): {err}",
            workdir.to_string_lossy()
        ),
    })?;
    let parts: Vec<&std::ffi::OsStr> = Path::new(path)
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part),
            _ => None,
        })
        .collect();
    let mut current = canonical_root.clone();
    for (index, part) in parts.iter().enumerate() {
        let is_last = index + 1 == parts.len();
        let next = current.join(part);
        match fs::symlink_metadata(&next) {
            Ok(meta) => {
                let file_type = meta.file_type();
                if file_type.is_symlink() {
                    if is_last {
                        return Ok(next);
                    }
                    return Err(GitError::InvalidInput {
                        message: format!(
                            "path traverses a symbolic link outside the safe working tree: {path}"
                        ),
                    });
                }
                if !is_last && !meta.is_dir() {
                    return Err(GitError::InvalidInput {
                        message: format!("parent component is not a directory: {path}"),
                    });
                }
                current = next;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                let mut rest = canonical_root.clone();
                for remaining in &parts {
                    rest.push(remaining);
                }
                return Ok(rest);
            }
            Err(err) => return Err(GitError::Io(err)),
        }
    }
    Ok(current)
}

pub fn sha256_bytes_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256_file_hex(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn unix_executable(metadata: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        false
    }
}

fn unix_mode(metadata: &fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Some(metadata.permissions().mode() & 0o777)
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        None
    }
}

pub fn inspect_worktree(workdir: &Path, path: &str) -> Result<WorktreeFileInfo> {
    let full = resolve_worktree_entry_path(workdir, path)?;
    let meta = match fs::symlink_metadata(&full) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(WorktreeFileInfo::missing());
        }
        Err(err) => return Err(GitError::Io(err)),
    };
    let file_type = meta.file_type();
    let (kind, is_regular_file, is_symlink, is_dir) = if file_type.is_symlink() {
        (WorktreeEntryKind::Symlink, false, true, false)
    } else if file_type.is_file() {
        (WorktreeEntryKind::File, true, false, false)
    } else if file_type.is_dir() {
        (WorktreeEntryKind::Directory, false, false, true)
    } else {
        (WorktreeEntryKind::Other, false, false, false)
    };
    let sha256 = if is_regular_file {
        Some(sha256_file_hex(&full)?)
    } else if is_symlink {
        let target = fs::read_link(&full)?;
        let mut bytes = b"symlink:".to_vec();
        bytes.extend_from_slice(target.to_string_lossy().as_bytes());
        Some(sha256_bytes_hex(&bytes))
    } else {
        None
    };
    Ok(WorktreeFileInfo {
        exists: true,
        kind,
        is_regular_file,
        is_symlink,
        is_dir,
        size: if is_regular_file || is_symlink {
            Some(meta.len())
        } else {
            None
        },
        executable: unix_executable(&meta),
        mode: unix_mode(&meta),
        sha256,
    })
}

pub fn read_worktree_bytes(workdir: &Path, path: &str) -> Result<Option<Vec<u8>>> {
    let full = resolve_worktree_entry_path(workdir, path)?;
    match fs::symlink_metadata(&full) {
        Ok(meta) if meta.file_type().is_file() => Ok(Some(fs::read(&full)?)),
        Ok(_) => Ok(None),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(GitError::Io(err)),
    }
}

fn read_sniff_bytes(path: &Path, max: usize) -> Result<Vec<u8>> {
    let mut file = fs::File::open(path)?;
    let mut buf = vec![0u8; max];
    let mut total = 0;
    while total < max {
        let n = file.read(&mut buf[total..])?;
        if n == 0 {
            break;
        }
        total += n;
    }
    buf.truncate(total);
    Ok(buf)
}

#[derive(Debug, Clone, Default)]
pub struct AttrProbe {
    pub diff_unset: bool,
    pub filter: Option<String>,
    pub working_tree_encoding: Option<String>,
    pub ident: bool,
    pub eol: Option<String>,
    pub text: Option<String>,
    pub crlf: Option<String>,
    pub merge_driver: Option<String>,
    pub marker_size: Option<usize>,
}

impl AttrProbe {
    pub fn unsupported_reason(&self) -> Option<String> {
        if let Some(filter) = &self.filter {
            if filter == "lfs" {
                return Some(
                    "This file uses the Git LFS filter. Use a whole-file version action or resolve it with Git LFS installed."
                        .into(),
                );
            }
            return Some(format!(
                "This file uses a custom Git filter (filter={filter}) that the built-in editor cannot safely write. Use a whole-file action or an external tool."
            ));
        }
        if let Some(encoding) = &self.working_tree_encoding {
            return Some(format!(
                "This file uses working-tree-encoding={encoding}. The built-in editor only writes UTF-8 and will not risk corrupting it; use a whole-file action or an external tool."
            ));
        }
        None
    }
}

fn attr_value(map: &HashMap<String, String>, name: &str) -> Option<String> {
    map.get(name).and_then(|value| {
        if value == "unspecified" || value == "unset" {
            None
        } else {
            Some(value.clone())
        }
    })
}

pub(crate) async fn probe_attributes(
    runner: &GitCommandRunner,
    workdir: &Path,
    path: &str,
) -> Result<AttrProbe> {
    let out = runner
        .run_read(
            workdir,
            &[
                "check-attr",
                "-z",
                "diff",
                "merge",
                "filter",
                "working-tree-encoding",
                "ident",
                "eol",
                "text",
                "crlf",
                "conflict-marker-size",
                "--",
                path,
            ],
        )
        .await?;
    let mut attrs: HashMap<String, String> = HashMap::new();
    let parts: Vec<&[u8]> = out.stdout.split(|b| *b == 0).collect();
    let mut idx = 0;
    while idx + 2 < parts.len() {
        // Format is path NUL attr NUL value NUL repeated.
        let attr = String::from_utf8_lossy(parts[idx + 1]).into_owned();
        let value = String::from_utf8_lossy(parts[idx + 2]).into_owned();
        if !attr.is_empty() {
            attrs.insert(attr, value);
        }
        idx += 3;
    }
    let marker_size = attr_value(&attrs, "conflict-marker-size")
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|size| *size > 0)
        .map(|size| size.min(1024));
    Ok(AttrProbe {
        diff_unset: attrs.get("diff").is_some_and(|value| value == "unset"),
        filter: attr_value(&attrs, "filter"),
        working_tree_encoding: attr_value(&attrs, "working-tree-encoding"),
        ident: attr_value(&attrs, "ident").is_some(),
        eol: attr_value(&attrs, "eol"),
        text: attr_value(&attrs, "text"),
        crlf: attr_value(&attrs, "crlf"),
        merge_driver: attr_value(&attrs, "merge"),
        marker_size,
    })
}

#[derive(Debug, Clone, Default)]
pub struct GitConfigProbe {
    pub autocrlf: Option<String>,
    pub eol: Option<String>,
    pub conflict_marker_size: Option<usize>,
    pub conflict_style: ConflictStyleConfig,
}

pub(crate) async fn probe_config(
    runner: &GitCommandRunner,
    workdir: &Path,
) -> Result<GitConfigProbe> {
    let out = runner.run_read(workdir, &["config", "--list"]).await?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut probe = GitConfigProbe::default();
    for line in text.lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim().to_string();
        match key.as_str() {
            "core.autocrlf" => probe.autocrlf = Some(value.to_ascii_lowercase()),
            "core.eol" => probe.eol = Some(value.to_ascii_lowercase()),
            "merge.conflictmarkersize" => {
                probe.conflict_marker_size = value
                    .parse::<usize>()
                    .ok()
                    .filter(|v| (1..=1024).contains(v));
            }
            "merge.conflictstyle" => {
                probe.conflict_style = match value.to_ascii_lowercase().as_str() {
                    "diff3" => ConflictStyleConfig::Diff3,
                    "zdiff3" => ConflictStyleConfig::Zdff3,
                    _ => ConflictStyleConfig::Merge,
                };
            }
            _ => {}
        }
    }
    Ok(probe)
}

fn truthy_git_bool(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "true" | "yes" | "on" | "1"
    )
}

fn needs_worktree_conversion(attrs: &AttrProbe, config: &GitConfigProbe) -> bool {
    attrs.eol.is_some()
        || attrs.text.is_some()
        || attrs.crlf.is_some()
        || attrs.ident
        || config
            .autocrlf
            .as_deref()
            .is_some_and(|v| truthy_git_bool(v) || v.eq_ignore_ascii_case("input"))
        || config
            .eol
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case("lf") || v.eq_ignore_ascii_case("crlf"))
}

pub fn strip_utf8_bom(bytes: &[u8]) -> (bool, &[u8]) {
    if let Some(rest) = bytes.strip_prefix(UTF8_BOM) {
        (true, rest)
    } else {
        (false, bytes)
    }
}

fn parse_stage_info(
    repo: &gix::Repository,
    oid: &Option<String>,
    mode: &Option<u32>,
) -> Result<StageInfo> {
    let Some(oid_hex) = oid.as_deref() else {
        return Ok(StageInfo::absent());
    };
    // A gitlink names a commit in a different object database.
    if *mode == Some(0o160000) {
        return Ok(StageInfo {
            present: true,
            oid: Some(oid_hex.to_string()),
            mode: *mode,
            size: None,
            executable: false,
        });
    }
    let object_id = ObjectId::from_hex(oid_hex.as_bytes()).map_err(|_| GitError::InvalidInput {
        message: format!("invalid conflict stage OID: {oid_hex}"),
    })?;
    let header = repo.find_header(object_id).map_err(|err| {
        GitError::Internal(format!(
            "conflict stage object {oid_hex} is missing or unreadable: {err}"
        ))
    })?;
    let size = header.size();
    let executable = mode.is_some_and(|m| m & 0o111 != 0);
    Ok(StageInfo {
        present: true,
        oid: Some(oid_hex.to_string()),
        mode: *mode,
        size: Some(size),
        executable,
    })
}

fn read_blob_via_gix(repo: &gix::Repository, oid_hex: &str) -> Result<Vec<u8>> {
    let object_id = ObjectId::from_hex(oid_hex.as_bytes()).map_err(|_| GitError::InvalidInput {
        message: format!("invalid conflict stage OID: {oid_hex}"),
    })?;
    let object = repo.find_object(object_id).map_err(|err| {
        GitError::Internal(format!(
            "failed to read conflict stage blob {oid_hex}: {err}"
        ))
    })?;
    let blob = object.try_into_blob().map_err(|_| {
        GitError::Internal(format!("conflict stage object {oid_hex} is not a blob"))
    })?;
    Ok(blob.data.clone())
}

async fn read_stage_bytes(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    path: &str,
    oid_hex: &str,
    filtered: bool,
) -> Result<Vec<u8>> {
    if !filtered {
        let repo = handle.open_local();
        return read_blob_via_gix(&repo, oid_hex);
    }
    let path_arg = format!("--path={path}");
    let out = runner
        .run_read(workdir, &["cat-file", "--filters", &path_arg, oid_hex])
        .await?;
    Ok(out.stdout)
}

pub fn find_conflict_entry<'a>(status: &'a StatusSummary, path: &str) -> Option<&'a ConflictEntry> {
    status.conflicted.iter().find(|entry| entry.path == path)
}

fn read_trimmed(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn read_first_line(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .and_then(|value| value.lines().next().map(|line| line.trim().to_string()))
        .filter(|value| !value.is_empty())
}

fn read_u32_file(path: &Path) -> Option<u32> {
    read_trimmed(path).and_then(|value| value.parse::<u32>().ok())
}

fn normalize_head_name(value: &str) -> Option<String> {
    if let Some(branch) = value.strip_prefix("refs/heads/") {
        Some(branch.to_string())
    } else if !value.is_empty() && !value.eq_ignore_ascii_case("detached HEAD") {
        Some(value.to_string())
    } else {
        None
    }
}

fn short_oid(oid: &str) -> String {
    oid.chars().take(7).collect()
}

struct DetectedContext {
    operation_kind: Option<RepoOperationKind>,
    interactive: bool,
    progress_current: Option<u32>,
    progress_total: Option<u32>,
    head_branch: Option<String>,
    stopped_oid: Option<String>,
    merge_branch_hint: Option<String>,
    merge_msg_exists: bool,
}

fn detect_context(git_dir: &Path, head_branch: Option<&str>, detached: bool) -> DetectedContext {
    let rebase_merge = git_dir.join("rebase-merge");
    let rebase_apply = git_dir.join("rebase-apply");
    let merge_head = git_dir.join("MERGE_HEAD");
    let cherry_head = git_dir.join("CHERRY_PICK_HEAD");
    let revert_head = git_dir.join("REVERT_HEAD");
    let mut ctx = DetectedContext {
        operation_kind: None,
        interactive: false,
        progress_current: None,
        progress_total: None,
        head_branch: if detached {
            None
        } else {
            head_branch.map(str::to_string)
        },
        stopped_oid: None,
        merge_branch_hint: None,
        merge_msg_exists: false,
    };
    if rebase_merge.is_dir() {
        ctx.operation_kind = Some(RepoOperationKind::Rebase);
        ctx.interactive = true;
        ctx.head_branch = read_trimmed(&rebase_merge.join("head-name"))
            .and_then(|value| normalize_head_name(&value))
            .or(ctx.head_branch);
        let current = read_u32_file(&rebase_merge.join("msgnum"));
        let total = read_u32_file(&rebase_merge.join("end"));
        ctx.progress_total = total;
        ctx.progress_current = match (current, total) {
            (Some(c), Some(t)) => Some(c.min(t)),
            (c, t) => c.or(t),
        };
        ctx.stopped_oid = read_trimmed(&rebase_merge.join("stopped-sha"))
            .or_else(|| read_first_line(&git_dir.join("REBASE_HEAD")));
        return ctx;
    }
    if rebase_apply.is_dir() {
        ctx.operation_kind = Some(RepoOperationKind::Rebase);
        ctx.head_branch = read_trimmed(&rebase_apply.join("head-name"))
            .and_then(|value| normalize_head_name(&value))
            .or(ctx.head_branch);
        let next = read_u32_file(&rebase_apply.join("next"));
        let last = read_u32_file(&rebase_apply.join("last"));
        if let (Some(n), Some(l)) = (next, last) {
            ctx.progress_current = Some(n.min(l));
            ctx.progress_total = Some(l);
        }
        ctx.stopped_oid = read_first_line(&git_dir.join("REBASE_HEAD"));
        return ctx;
    }
    if merge_head.is_file() {
        ctx.operation_kind = Some(RepoOperationKind::Merge);
        ctx.stopped_oid = read_first_line(&merge_head);
        let msg_path = git_dir.join("MERGE_MSG");
        if msg_path.is_file() {
            ctx.merge_msg_exists = true;
            if let Ok(msg) = fs::read_to_string(&msg_path) {
                ctx.merge_branch_hint = parse_merge_branch_hint(&msg);
            }
        }
        return ctx;
    }
    if cherry_head.is_file() {
        ctx.operation_kind = Some(RepoOperationKind::CherryPick);
        ctx.stopped_oid = read_first_line(&cherry_head);
        return ctx;
    }
    if revert_head.is_file() {
        ctx.operation_kind = Some(RepoOperationKind::Revert);
        ctx.stopped_oid = read_first_line(&revert_head);
        return ctx;
    }
    let sequencer_todo = git_dir.join("sequencer/todo");
    if sequencer_todo.is_file() {
        let first = read_first_line(&sequencer_todo).unwrap_or_default();
        let command = first.split_whitespace().next().unwrap_or("");
        ctx.operation_kind = Some(if command == "revert" {
            RepoOperationKind::Revert
        } else {
            RepoOperationKind::CherryPick
        });
        ctx.stopped_oid = read_first_line(&git_dir.join("sequencer/current"));
    }
    ctx
}

fn parse_merge_branch_hint(message: &str) -> Option<String> {
    let first = message.lines().next()?.trim();
    for prefix in [
        "Merge branch '",
        "Merge remote-tracking branch '",
        "Merge tag '",
    ] {
        if let Some(rest) = first.strip_prefix(prefix)
            && let Some(end) = rest.find('\'')
        {
            return Some(rest[..end].to_string());
        }
    }
    None
}

fn commit_summary(handle: &GixRepoHandle, oid: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(oid) = oid else {
        return (None, None);
    };
    match handle.read_commit_metadata(oid) {
        Ok(meta) => (Some(meta.short_oid), Some(meta.subject)),
        Err(_) => (Some(short_oid(oid)), None),
    }
}

fn append_subject(text: String, short: Option<&str>, subject: Option<&str>) -> String {
    match (short, subject) {
        (Some(short), Some(subject)) if !subject.is_empty() => {
            format!("{text} · {short} {subject}")
        }
        (Some(short), _) => format!("{text} · {short}"),
        _ => text,
    }
}

fn build_source_labels(
    handle: &GixRepoHandle,
    git_dir: &Path,
    entry: &ConflictEntry,
) -> (ConflictSourceLabels, DetectedContext) {
    let info = handle.repo_info().ok();
    let head_branch = info.as_ref().and_then(|i| i.head_branch.clone());
    let head_oid = info.as_ref().and_then(|i| i.head_oid.clone());
    let detached = info.as_ref().is_some_and(|i| i.is_detached);
    let ctx = detect_context(git_dir, head_branch.as_deref(), detached);
    let (head_short, head_subject) = commit_summary(handle, head_oid.as_deref());
    let (stopped_short, stopped_subject) = commit_summary(handle, ctx.stopped_oid.as_deref());

    let operation_label = match ctx.operation_kind {
        Some(RepoOperationKind::Rebase) | None if ctx.interactive => {
            let label = if ctx.interactive {
                "Interactive Rebase"
            } else {
                "Rebase"
            };
            match (ctx.progress_current, ctx.progress_total) {
                (Some(c), Some(t)) => format!("{label} {c}/{t}"),
                _ => label.to_string(),
            }
        }
        Some(RepoOperationKind::Rebase) => match (ctx.progress_current, ctx.progress_total) {
            (Some(c), Some(t)) => format!("Rebase {c}/{t}"),
            _ => "Rebase".to_string(),
        },
        Some(RepoOperationKind::Merge) => "Merge".to_string(),
        Some(RepoOperationKind::CherryPick) => "Cherry-pick".to_string(),
        Some(RepoOperationKind::Revert) => "Revert".to_string(),
        None => "Conflict resolution".to_string(),
    };

    let ours_present = entry.ours_oid.is_some();
    let theirs_present = entry.theirs_oid.is_some();
    let ours_branch_suffix = ctx
        .head_branch
        .as_deref()
        .map(|b| format!(" ({b})"))
        .unwrap_or_default();

    let (ours_title, ours_description, theirs_title, theirs_description, note) = match ctx
        .operation_kind
    {
        Some(RepoOperationKind::Rebase) => {
            let ours_title = format!("Ours · Rebased branch{ours_branch_suffix}");
            let ours_description = append_subject(
                "Rebase target and commits already replayed (stage 2)".to_string(),
                head_short.as_deref(),
                head_subject.as_deref(),
            );
            let theirs_title = match &stopped_short {
                Some(short) => format!("Theirs · Replayed commit ({short})"),
                None => "Theirs · Replayed commit (stage 3)".to_string(),
            };
            let theirs_description = match &stopped_subject {
                Some(subject) if !subject.is_empty() => {
                    format!("{subject} · original commit being replayed (stage 3)")
                }
                _ => "Original commit currently being replayed (stage 3)".to_string(),
            };
            let note = "During a rebase, Git sides differ from a merge: Ours (stage 2) is the branch being rebased onto plus commits already replayed, while Theirs (stage 3) is the original commit currently being replayed.".to_string();
            (
                ours_title,
                ours_description,
                theirs_title,
                theirs_description,
                note,
            )
        }
        Some(RepoOperationKind::Merge) => {
            let ours_title = format!("Ours · Current branch{ours_branch_suffix}");
            let ours_description = append_subject(
                "Currently checked-out branch (stage 2)".to_string(),
                head_short.as_deref(),
                head_subject.as_deref(),
            );
            let theirs_display = ctx
                .merge_branch_hint
                .clone()
                .or_else(|| stopped_short.clone())
                .unwrap_or_else(|| "merged commit".to_string());
            let theirs_title = format!("Theirs · {theirs_display}");
            let theirs_description = match &stopped_subject {
                Some(subject) if !subject.is_empty() => {
                    format!("{subject} · branch/commit being merged in (stage 3)")
                }
                _ => "Branch or commit being merged in (stage 3)".to_string(),
            };
            let note = "During a merge, Ours (stage 2) is the currently checked-out branch and Theirs (stage 3) is the branch or commit being merged into it.".to_string();
            (
                ours_title,
                ours_description,
                theirs_title,
                theirs_description,
                note,
            )
        }
        Some(RepoOperationKind::CherryPick) => {
            let ours_title = format!("Ours · Current branch{ours_branch_suffix}");
            let ours_description = append_subject(
                "Currently checked-out branch (stage 2)".to_string(),
                head_short.as_deref(),
                head_subject.as_deref(),
            );
            let theirs_title = match &stopped_short {
                Some(short) => format!("Theirs · Cherry-picked commit ({short})"),
                None => "Theirs · Cherry-picked commit (stage 3)".to_string(),
            };
            let theirs_description = match &stopped_subject {
                Some(subject) if !subject.is_empty() => {
                    format!("{subject} · commit being cherry-picked (stage 3)")
                }
                _ => "Commit being cherry-picked (stage 3)".to_string(),
            };
            let note = "Ours (stage 2) is the current branch; Theirs (stage 3) is the commit being cherry-picked.".to_string();
            (
                ours_title,
                ours_description,
                theirs_title,
                theirs_description,
                note,
            )
        }
        Some(RepoOperationKind::Revert) => {
            let ours_title = format!("Ours · Current branch{ours_branch_suffix}");
            let ours_description = append_subject(
                "Currently checked-out branch (stage 2)".to_string(),
                head_short.as_deref(),
                head_subject.as_deref(),
            );
            let theirs_title = match &stopped_short {
                Some(short) => format!("Theirs · Reverted commit ({short})"),
                None => "Theirs · Reverted commit (stage 3)".to_string(),
            };
            let theirs_description = match &stopped_subject {
                Some(subject) if !subject.is_empty() => {
                    format!("{subject} · change being reverted (stage 3)")
                }
                _ => "Change being reverted (stage 3)".to_string(),
            };
            let note = "Ours (stage 2) is the current branch; Theirs (stage 3) is the commit being reverted.".to_string();
            (
                ours_title,
                ours_description,
                theirs_title,
                theirs_description,
                note,
            )
        }
        None => {
            let ours_title = format!("Ours · HEAD{ours_branch_suffix} (stage 2)");
            let ours_description = append_subject(
                "Version currently on the checked-out side (stage 2)".to_string(),
                head_short.as_deref(),
                head_subject.as_deref(),
            );
            let theirs_title = "Theirs · Incoming change (stage 3)".to_string();
            let theirs_description = if ctx.merge_msg_exists {
                "Incoming version recorded in stage 3".to_string()
            } else {
                "Incoming version recorded by Git in stage 3 (no active merge/rebase/cherry-pick/revert was detected; for example a stash apply)"
                        .to_string()
            };
            let note = "No active rebase, merge, cherry-pick, or revert metadata was found. Git stages are shown literally: stage 2 is Ours (the checked-out side) and stage 3 is Theirs (the incoming side).".to_string();
            (
                ours_title,
                ours_description,
                theirs_title,
                theirs_description,
                note,
            )
        }
    };

    let labels = ConflictSourceLabels {
        operation_kind: ctx.operation_kind,
        operation_label,
        interactive: ctx.interactive,
        progress_current: ctx.progress_current,
        progress_total: ctx.progress_total,
        ours: ConflictSideLabel {
            stage: 2,
            short: "Ours".into(),
            title: ours_title,
            description: if ours_present {
                ours_description
            } else {
                format!("{ours_description} · deleted / not present in this side")
            },
            present: ours_present,
        },
        theirs: ConflictSideLabel {
            stage: 3,
            short: "Theirs".into(),
            title: theirs_title,
            description: if theirs_present {
                theirs_description
            } else {
                format!("{theirs_description} · deleted / not present in this side")
            },
            present: theirs_present,
        },
        note,
    };
    (labels, ctx)
}

fn hash_field(hasher: &mut Sha256, bytes: &[u8]) {
    hasher.update((bytes.len() as u64).to_le_bytes());
    hasher.update(bytes);
}

fn operation_context_digest(handle: &GixRepoHandle, git_dir: &Path) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Ok(info) = handle.repo_info() {
        parts.push(format!(
            "head_oid={:?};head_branch={:?};detached={};state={:?}",
            info.head_oid, info.head_branch, info.is_detached, info.state
        ));
    }
    for marker in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "REBASE_HEAD",
    ] {
        let path = git_dir.join(marker);
        if let Some(value) = read_trimmed(&path) {
            parts.push(format!("{marker}={value}"));
        }
    }
    for dir in ["rebase-merge", "rebase-apply"] {
        let base = git_dir.join(dir);
        if base.is_dir() {
            parts.push(format!("{dir}=present"));
            for file in [
                "head-name",
                "onto",
                "msgnum",
                "end",
                "stopped-sha",
                "next",
                "last",
                "orig-head",
                "amend",
            ] {
                let path = base.join(file);
                if path.exists() {
                    let value = read_trimmed(&path).unwrap_or_else(|| "<present>".to_string());
                    parts.push(format!("{dir}/{file}={value}"));
                }
            }
            for file in ["done", "git-rebase-todo"] {
                let path = base.join(file);
                if let Ok(bytes) = fs::read(&path) {
                    parts.push(format!("{dir}/{file}={}", sha256_bytes_hex(&bytes)));
                }
            }
        }
    }
    let sequencer = git_dir.join("sequencer");
    if sequencer.is_dir() {
        parts.push("sequencer=present".into());
        if let Ok(bytes) = fs::read(sequencer.join("todo")) {
            parts.push(format!("sequencer/todo={}", sha256_bytes_hex(&bytes)));
        }
        if let Ok(bytes) = fs::read(sequencer.join("head")) {
            parts.push(format!("sequencer/head={}", sha256_bytes_hex(&bytes)));
        }
    }
    let mut hasher = Sha256::new();
    for part in parts {
        hash_field(&mut hasher, part.as_bytes());
    }
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn worktree_kind_key(kind: WorktreeEntryKind) -> &'static str {
    match kind {
        WorktreeEntryKind::Missing => "missing",
        WorktreeEntryKind::File => "file",
        WorktreeEntryKind::Symlink => "symlink",
        WorktreeEntryKind::Directory => "directory",
        WorktreeEntryKind::Other => "other",
    }
}

pub fn build_snapshot(
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    entry: &ConflictEntry,
    worktree: &WorktreeFileInfo,
) -> Result<ConflictSnapshot> {
    let workdir_canonical = fs::canonicalize(workdir).unwrap_or_else(|_| workdir.to_path_buf());
    let git_dir_canonical = fs::canonicalize(git_dir).unwrap_or_else(|_| git_dir.to_path_buf());
    let repo_identity = format!(
        "{}|{}",
        workdir_canonical.to_string_lossy(),
        git_dir_canonical.to_string_lossy()
    );
    let operation_context = operation_context_digest(handle, git_dir);
    let mut hasher = Sha256::new();
    hash_field(&mut hasher, repo_identity.as_bytes());
    hash_field(&mut hasher, entry.path.as_bytes());
    hash_field(&mut hasher, format!("{:?}", entry.kind).as_bytes());
    for (oid, mode) in [
        (entry.base_oid.as_deref(), entry.base_mode),
        (entry.ours_oid.as_deref(), entry.ours_mode),
        (entry.theirs_oid.as_deref(), entry.theirs_mode),
    ] {
        hash_field(&mut hasher, oid.unwrap_or("<none>").as_bytes());
        hash_field(
            &mut hasher,
            mode.map_or_else(|| "<none>".to_string(), |m| format!("{m:o}"))
                .as_bytes(),
        );
    }
    hash_field(&mut hasher, worktree_kind_key(worktree.kind).as_bytes());
    hash_field(
        &mut hasher,
        &worktree.mode.unwrap_or_default().to_le_bytes(),
    );
    hash_field(
        &mut hasher,
        worktree.sha256.as_deref().unwrap_or("<none>").as_bytes(),
    );
    hash_field(&mut hasher, operation_context.as_bytes());
    let digest = hasher.finalize();
    let snapshot_id: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    Ok(ConflictSnapshot {
        repo_identity,
        path: entry.path.clone(),
        conflict_kind: entry.kind,
        base_oid: entry.base_oid.clone(),
        ours_oid: entry.ours_oid.clone(),
        theirs_oid: entry.theirs_oid.clone(),
        base_mode: entry.base_mode,
        ours_mode: entry.ours_mode,
        theirs_mode: entry.theirs_mode,
        worktree_exists: worktree.exists,
        worktree_kind: worktree.kind,
        worktree_sha256: worktree.sha256.clone(),
        operation_context,
        snapshot_id,
    })
}

pub fn verify_snapshot(current: &ConflictSnapshot, provided: &str) -> Result<()> {
    if !provided.is_empty() && current.snapshot_id == provided {
        Ok(())
    } else {
        Err(GitError::StaleSnapshot {
            message: "The conflict changed on disk or in Git since it was loaded. Refresh or reload the file before saving; your editor content is preserved.".into(),
        })
    }
}

pub struct LoadedConflict {
    pub entry: ConflictEntry,
    pub file: ConflictFile,
    pub base_bytes: Option<Vec<u8>>,
    pub ours_bytes: Option<Vec<u8>>,
    pub theirs_bytes: Option<Vec<u8>>,
    pub worktree_bytes: Option<Vec<u8>>,
    pub marker_size: usize,
    pub attrs: AttrProbe,
    pub config: GitConfigProbe,
}

fn line_count_bytes(bytes: &[u8]) -> usize {
    let (_, rest) = strip_utf8_bom(bytes);
    if rest.is_empty() {
        return 0;
    }
    rest.iter().filter(|b| **b == b'\n').count() + usize::from(!rest.ends_with(b"\n"))
}

fn mode_is_special(mode: Option<u32>) -> bool {
    match mode {
        Some(mode) => !matches!(mode, 0o100644 | 0o100755),
        None => false,
    }
}

pub async fn load_conflict(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
) -> Result<LoadedConflict> {
    validate_conflict_path(path)?;
    let status = get_status(runner, workdir).await?;
    let entry = find_conflict_entry(&status, path)
        .cloned()
        .ok_or_else(|| GitError::InvalidInput {
            message: "This file is not currently in a conflicted state. Refresh the conflict list and try again."
                .into(),
        })?;

    let attrs = probe_attributes(runner, workdir, path).await?;
    let config = probe_config(runner, workdir).await?;
    let marker_size = attrs
        .marker_size
        .or(config.conflict_marker_size)
        .unwrap_or(DEFAULT_CONFLICT_MARKER_SIZE);
    let filtered = needs_worktree_conversion(&attrs, &config);

    let (base, ours, theirs) = {
        let repo = handle.open_local();
        let base = parse_stage_info(&repo, &entry.base_oid, &entry.base_mode)?;
        let ours = parse_stage_info(&repo, &entry.ours_oid, &entry.ours_mode)?;
        let theirs = parse_stage_info(&repo, &entry.theirs_oid, &entry.theirs_mode)?;
        (base, ours, theirs)
    };

    let worktree_info = inspect_worktree(workdir, path)?;
    let mut worktree_bytes = if worktree_info.is_regular_file
        && worktree_info
            .size
            .is_some_and(|size| size <= MAX_CONFLICT_MERGE_BYTES as u64)
    {
        read_worktree_bytes(workdir, path)?
    } else if worktree_info.is_regular_file {
        // Sniff binary without loading a huge file.
        let full = resolve_worktree_entry_path(workdir, path)?;
        Some(read_sniff_bytes(&full, 8192)?)
    } else {
        None
    };

    let mut special_reason: Option<String> = None;
    for (stage, name) in [(&base, "base"), (&ours, "ours"), (&theirs, "theirs")] {
        if stage.present && mode_is_special(stage.mode) {
            let mode = stage.mode.unwrap_or(0);
            let desc = if mode == 0o120000 {
                "symbolic link"
            } else if mode == 0o160000 {
                "submodule"
            } else {
                "special file type"
            };
            special_reason = Some(format!(
                "The {name} side is a {desc} (mode {mode:o}). Resolve it using Git or an external tool."
            ));
            break;
        }
    }
    if special_reason.is_none() {
        if worktree_info.is_symlink {
            special_reason = Some(
                "The working tree entry is a symbolic link. Resolve it using Git or an external tool."
                    .into(),
            );
        } else if worktree_info.is_dir {
            special_reason = Some(
                "The working tree entry is a directory. It cannot be edited as a regular file here."
                    .into(),
            );
        } else if worktree_info.kind == WorktreeEntryKind::Other {
            special_reason = Some(
                "The working tree entry is a special file type and cannot be edited safely here."
                    .into(),
            );
        }
    }

    let unsupported_reason = attrs.unsupported_reason();
    let mut is_large = base.size.unwrap_or(0) > MAX_CONFLICT_MERGE_BYTES as u64
        || ours.size.unwrap_or(0) > MAX_CONFLICT_MERGE_BYTES as u64
        || theirs.size.unwrap_or(0) > MAX_CONFLICT_MERGE_BYTES as u64
        || worktree_info
            .size
            .is_some_and(|size| size > MAX_CONFLICT_MERGE_BYTES as u64);
    let mut large_reason: Option<String> = is_large.then(|| {
        format!(
            "This file exceeds the built-in merge editor limit of {} bytes per side. Use a whole-file version action or resolve it in an external editor.",
            MAX_CONFLICT_MERGE_BYTES
        )
    });

    let mut base_bytes: Option<Vec<u8>> = None;
    let mut ours_bytes: Option<Vec<u8>> = None;
    let mut theirs_bytes: Option<Vec<u8>> = None;
    let mut content_kind = ConflictContentKind::Text;
    let mut is_binary = false;

    if let Some(reason) = &special_reason {
        content_kind = ConflictContentKind::Special;
        large_reason = None;
        base_bytes = None;
        ours_bytes = None;
        theirs_bytes = None;
        let _ = reason;
    } else if let Some(_reason) = &unsupported_reason {
        content_kind = ConflictContentKind::Unsupported;
        large_reason = None;
        base_bytes = None;
        ours_bytes = None;
        theirs_bytes = None;
    } else if !is_large {
        if base.present {
            let oid = entry.base_oid.as_deref().unwrap_or_default();
            base_bytes =
                Some(read_stage_bytes(runner, handle, workdir, path, oid, filtered).await?);
        }
        if ours.present {
            let oid = entry.ours_oid.as_deref().unwrap_or_default();
            ours_bytes =
                Some(read_stage_bytes(runner, handle, workdir, path, oid, filtered).await?);
        }
        if theirs.present {
            let oid = entry.theirs_oid.as_deref().unwrap_or_default();
            theirs_bytes =
                Some(read_stage_bytes(runner, handle, workdir, path, oid, filtered).await?);
        }
        // Read the real worktree bytes even when it was huge? Only here if within size limit.
        if worktree_info.is_regular_file {
            worktree_bytes = read_worktree_bytes(workdir, path)?;
        }
        let mut any_binary = attrs.diff_unset;
        for bytes in [
            base_bytes.as_ref(),
            ours_bytes.as_ref(),
            theirs_bytes.as_ref(),
            worktree_bytes.as_ref(),
        ]
        .into_iter()
        .flatten()
        {
            if is_binary_bytes(bytes) {
                any_binary = true;
            }
        }
        if any_binary {
            content_kind = ConflictContentKind::Binary;
            is_binary = true;
        } else {
            let mut invalid_utf8 = false;
            for bytes in [
                base_bytes.as_ref(),
                ours_bytes.as_ref(),
                theirs_bytes.as_ref(),
                worktree_bytes.as_ref(),
            ]
            .into_iter()
            .flatten()
            {
                let (_, rest) = strip_utf8_bom(bytes);
                if std::str::from_utf8(rest).is_err() {
                    invalid_utf8 = true;
                    break;
                }
            }
            if invalid_utf8 {
                content_kind = ConflictContentKind::NonUtf8;
            }
        }
        let too_many_lines = [
            base_bytes.as_ref(),
            ours_bytes.as_ref(),
            theirs_bytes.as_ref(),
            worktree_bytes.as_ref(),
        ]
        .into_iter()
        .flatten()
        .any(|bytes| line_count_bytes(bytes) > MAX_CONFLICT_MERGE_LINES);
        if too_many_lines {
            is_large = true;
            large_reason = Some(format!(
                "This file has more than {MAX_CONFLICT_MERGE_LINES} lines. Use a whole-file version action or resolve it in an external editor."
            ));
        }
    } else {
        // Large file: sniff only the worktree prefix for binary classification.
        let mut any_binary = attrs.diff_unset;
        if let Some(bytes) = worktree_bytes.as_ref()
            && is_binary_bytes(bytes)
        {
            any_binary = true;
        }
        if any_binary {
            content_kind = ConflictContentKind::Binary;
            is_binary = true;
        }
        base_bytes = None;
        ours_bytes = None;
        theirs_bytes = None;
    }

    let unsupported_final = if content_kind == ConflictContentKind::Special {
        special_reason
    } else if content_kind == ConflictContentKind::Unsupported {
        unsupported_reason
    } else if is_large {
        large_reason
    } else {
        None
    };

    if is_large {
        base_bytes = None;
        ours_bytes = None;
        theirs_bytes = None;
        if worktree_info
            .size
            .is_some_and(|size| size > MAX_CONFLICT_MERGE_BYTES as u64)
        {
            worktree_bytes = None;
        }
    }
    if content_kind != ConflictContentKind::Text {
        base_bytes = None;
        ours_bytes = None;
        theirs_bytes = None;
        if !worktree_info.is_regular_file
            || worktree_info
                .size
                .is_some_and(|size| size > MAX_CONFLICT_MERGE_BYTES as u64)
        {
            worktree_bytes = None;
        }
    }

    let (sources, _ctx) = build_source_labels(handle, git_dir, &entry);
    let snapshot = build_snapshot(handle, workdir, git_dir, &entry, &worktree_info)?;

    let worktree_eol = worktree_bytes
        .as_ref()
        .and_then(|bytes| {
            let (_, rest) = strip_utf8_bom(bytes);
            std::str::from_utf8(rest).ok()
        })
        .map(|text| {
            let (_, _, summary) = super::merge::normalize_stage_text(text);
            summary
        })
        .unwrap_or_default();
    let any_stage_bom = [
        base_bytes.as_ref(),
        ours_bytes.as_ref(),
        theirs_bytes.as_ref(),
    ]
    .into_iter()
    .flatten()
    .any(|bytes| bytes.starts_with(UTF8_BOM));
    let worktree_bom = worktree_bytes
        .as_ref()
        .is_some_and(|bytes| bytes.starts_with(UTF8_BOM))
        || any_stage_bom;

    let can_text_merge = match entry.kind {
        ConflictKind::BothModified => {
            content_kind == ConflictContentKind::Text
                && !is_large
                && base_bytes.is_some()
                && ours_bytes.is_some()
                && theirs_bytes.is_some()
        }
        ConflictKind::BothAdded => {
            content_kind == ConflictContentKind::Text
                && !is_large
                && ours_bytes.is_some()
                && theirs_bytes.is_some()
        }
        _ => false,
    };

    let lfs_meta = if attrs.filter.as_deref() == Some("lfs") {
        let common = crate::worktree::canonical_common_dir(git_dir);
        let media = crate::lfs::resolve_lfs_media_dir(runner, workdir, &common).await;
        crate::lfs::discover::inspect_conflict_lfs_meta(handle, &entry, Some(&media))
    } else {
        None
    };

    let file = ConflictFile {
        path: path.to_string(),
        conflict_kind: entry.kind,
        content_kind,
        can_text_merge,
        editable: can_text_merge,
        is_binary,
        is_large,
        size_limit: MAX_CONFLICT_MERGE_BYTES,
        line_limit: MAX_CONFLICT_MERGE_LINES,
        unsupported_reason: unsupported_final,
        base,
        ours,
        theirs,
        worktree: worktree_info,
        snapshot,
        sources,
        marker_size,
        worktree_eol,
        bom: worktree_bom,
        lfs_meta,
    };

    Ok(LoadedConflict {
        entry,
        file,
        base_bytes,
        ours_bytes,
        theirs_bytes,
        worktree_bytes,
        marker_size,
        attrs,
        config,
    })
}

pub async fn get_conflict_file(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
) -> Result<ConflictFile> {
    Ok(load_conflict(runner, handle, workdir, git_dir, path)
        .await?
        .file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    #[test]
    fn path_validation_rejects_absolute_traversal_git_and_empty_paths() {
        for bad in [
            "",
            "/etc/passwd",
            "../outside.txt",
            "dir/../../outside.txt",
            ".git/config",
            "sub/.GIT/index",
            "./file.txt",
        ] {
            assert!(
                validate_conflict_path(bad).is_err(),
                "should reject {bad:?}"
            );
        }
        assert!(validate_conflict_path("dir/中文 file [1].txt").is_ok());
        assert!(validate_conflict_path("-leading.txt").is_ok());
    }

    #[test]
    fn worktree_resolution_rejects_symlinked_parent_escape() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("repo");
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), "secret").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
            let err = resolve_worktree_entry_path(&root, "link/secret.txt").unwrap_err();
            assert!(matches!(err, GitError::InvalidInput { .. }));
        }
        let resolved = resolve_worktree_entry_path(&root, "new-dir/file.txt").unwrap();
        assert!(resolved.starts_with(std::fs::canonicalize(&root).unwrap()));
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn snapshot_verification_detects_changed_worktree_or_stage_state() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let init = std::process::Command::new("git")
            .current_dir(root)
            .args(["init", "-q", "-b", "main"])
            .output()
            .unwrap();
        assert!(init.status.success());
        let handle = GixRepoHandle::discover(root).unwrap();
        let entry = ConflictEntry {
            path: "f.txt".into(),
            kind: ConflictKind::BothModified,
            base_oid: Some("a".repeat(40)),
            ours_oid: Some("b".repeat(40)),
            theirs_oid: Some("c".repeat(40)),
            base_mode: Some(0o100644),
            ours_mode: Some(0o100644),
            theirs_mode: Some(0o100644),
            worktree_mode: Some(0o100644),
        };
        let worktree = WorktreeFileInfo {
            exists: true,
            kind: WorktreeEntryKind::File,
            is_regular_file: true,
            is_symlink: false,
            is_dir: false,
            size: Some(4),
            executable: false,
            mode: Some(0o644),
            sha256: Some("digest1".into()),
        };
        let git_dir = handle.git_dir().to_path_buf();
        let snapshot = build_snapshot(&handle, root, &git_dir, &entry, &worktree).unwrap();
        verify_snapshot(&snapshot, &snapshot.snapshot_id).unwrap();
        let err = verify_snapshot(&snapshot, "wrong").unwrap_err();
        assert!(matches!(err, GitError::StaleSnapshot { .. }));
        assert_eq!(err.to_serializable().code, ErrorCode::StaleSnapshot);

        let mut changed = worktree.clone();
        changed.sha256 = Some("digest2".into());
        let snapshot2 = build_snapshot(&handle, root, &git_dir, &entry, &changed).unwrap();
        assert_ne!(snapshot.snapshot_id, snapshot2.snapshot_id);
        assert!(verify_snapshot(&snapshot2, &snapshot.snapshot_id).is_err());

        let mut entry2 = entry.clone();
        entry2.ours_oid = Some("d".repeat(40));
        let snapshot3 = build_snapshot(&handle, root, &git_dir, &entry2, &worktree).unwrap();
        assert_ne!(snapshot.snapshot_id, snapshot3.snapshot_id);
    }
}
