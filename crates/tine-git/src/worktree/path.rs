use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::error::{GitError, Result};
use crate::submodule::path::simplify_path_key;

use super::types::MAX_WORKTREE_FIELD_LEN;

/// Normalizes a path by canonicalizing its deepest existing ancestor so symlinked
/// parent directories and missing leaf directories resolve consistently.
pub fn normalize_existing_or_parent(raw: &Path) -> Result<PathBuf> {
    let raw_str = raw.to_string_lossy();
    if raw_str.trim().is_empty() {
        return Err(GitError::InvalidInput {
            message: "Worktree path cannot be empty.".into(),
        });
    }
    if raw_str.len() > MAX_WORKTREE_FIELD_LEN {
        return Err(GitError::InvalidInput {
            message: "Worktree path is too long.".into(),
        });
    }
    if raw_str.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
        return Err(GitError::InvalidInput {
            message: "Worktree path cannot contain NUL or newline characters.".into(),
        });
    }
    if !raw.is_absolute() {
        return Err(GitError::InvalidInput {
            message: "Worktree path must be an absolute path.".into(),
        });
    }

    // Collect lexical components, resolving `.` and `..` safely without touching disk.
    let mut prefix_and_parts: Vec<Component<'_>> = Vec::new();
    for comp in raw.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => match prefix_and_parts.last() {
                Some(Component::Normal(_)) => {
                    prefix_and_parts.pop();
                }
                Some(Component::RootDir) | Some(Component::Prefix(_)) | None => {
                    return Err(GitError::InvalidInput {
                        message: "Worktree path escapes the filesystem root.".into(),
                    });
                }
                Some(Component::CurDir) | Some(Component::ParentDir) => {}
            },
            other => prefix_and_parts.push(other),
        }
    }
    let cleaned: PathBuf = prefix_and_parts.iter().collect();

    let mut cursor = cleaned.as_path();
    let mut suffix: Vec<std::ffi::OsString> = Vec::new();
    loop {
        match fs::symlink_metadata(cursor) {
            Ok(meta) => {
                // If the exact leaf target is a symlink, let callers inspect/reject it explicitly
                // instead of silently redirecting to the symlink destination.
                if suffix.is_empty() && meta.file_type().is_symlink() {
                    let canonical_parent = cursor
                        .parent()
                        .and_then(|p| fs::canonicalize(p).ok())
                        .unwrap_or_else(|| cursor.parent().unwrap_or(cursor).to_path_buf());
                    return Ok(match cursor.file_name() {
                        Some(name) => canonical_parent.join(name),
                        None => canonical_parent,
                    });
                }
                let mut resolved =
                    fs::canonicalize(cursor).map_err(|err| GitError::InvalidInput {
                        message: format!("Cannot resolve directory '{}': {err}", cursor.display()),
                    })?;
                for part in suffix.into_iter().rev() {
                    resolved.push(part);
                }
                return Ok(resolved);
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                if let Some(name) = cursor.file_name() {
                    suffix.push(name.to_os_string());
                    if let Some(parent) = cursor.parent() {
                        cursor = parent;
                        continue;
                    }
                }
                return Ok(cleaned);
            }
            Err(err) => {
                return Err(GitError::InvalidInput {
                    message: format!("Cannot inspect path '{}': {err}", cursor.display()),
                });
            }
        }
    }
}

/// Platform-aware path equality using simplified canonical keys.
pub fn paths_equal_platform(a: &Path, b: &Path) -> bool {
    let sa = simplify_path_key(a);
    let sb = simplify_path_key(b);
    #[cfg(windows)]
    {
        sa.replace('/', "\\")
            .eq_ignore_ascii_case(&sb.replace('/', "\\"))
    }
    #[cfg(not(windows))]
    {
        sa == sb
    }
}

/// Platform-aware overlap check (`a == b`, `a` inside `b`, or `b` inside `a`).
pub fn paths_overlap_platform(a: &Path, b: &Path) -> bool {
    let sa = PathBuf::from(simplify_path_key(a));
    let sb = PathBuf::from(simplify_path_key(b));
    #[cfg(windows)]
    {
        let la = sa.to_string_lossy().to_ascii_lowercase();
        let lb = sb.to_string_lossy().to_ascii_lowercase();
        let pa = Path::new(&la);
        let pb = Path::new(&lb);
        pa == pb || pa.starts_with(pb) || pb.starts_with(pa)
    }
    #[cfg(not(windows))]
    {
        sa == sb || sa.starts_with(&sb) || sb.starts_with(&sa)
    }
}

/// Returns true if any path segment names `.git` (case-insensitive, including Windows
/// trailing dot/space tricks and `GIT~1` 8.3 alias).
pub fn contains_git_metadata_segment(path: &Path) -> bool {
    for comp in path.components() {
        if let Component::Normal(seg) = comp {
            let text = seg.to_string_lossy();
            let trimmed = text.trim_end_matches(['.', ' ']);
            if trimmed.eq_ignore_ascii_case(".git") || trimmed.eq_ignore_ascii_case("git~1") {
                return true;
            }
        }
    }
    false
}

/// Returns true if `target` sits equal to or inside the repository's Git directory,
/// common directory, or any `.git` metadata segment.
pub fn is_inside_git_metadata_dir(target: &Path, git_dir: &Path, common_dir: &Path) -> bool {
    if contains_git_metadata_segment(target) {
        return true;
    }
    let simplified_target = PathBuf::from(simplify_path_key(target));
    for dir in [git_dir, common_dir] {
        let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
        let simplified = PathBuf::from(simplify_path_key(&canonical));
        #[cfg(windows)]
        {
            let lt = simplified_target.to_string_lossy().to_ascii_lowercase();
            let ld = simplified.to_string_lossy().to_ascii_lowercase();
            if Path::new(&lt).starts_with(Path::new(&ld)) {
                return true;
            }
        }
        #[cfg(not(windows))]
        {
            if simplified_target.starts_with(&simplified) {
                return true;
            }
        }
    }
    false
}

/// Returns true if `target` equals a filesystem root (e.g. `/` or `C:\`).
pub fn is_filesystem_root(path: &Path) -> bool {
    path.parent().is_none()
}

/// Checks if a target directory for `git worktree add` or `git worktree move` is safe.
///
/// Rejects relative paths, control chars, symlinks, `.git`/common-dir escapes,
/// non-empty directories, files, and collisions with existing registered worktrees.
pub fn validate_target_path(
    raw_target: &str,
    existing_worktree_paths: &[PathBuf],
    git_dir: &Path,
    common_dir: &Path,
    allow_empty_existing_dir: bool,
) -> Result<PathBuf> {
    let trimmed = raw_target.trim();
    if trimmed.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Target worktree path cannot be empty.".into(),
        });
    }
    if trimmed.chars().any(|c| c.is_control() || c == '\0') {
        return Err(GitError::InvalidInput {
            message: "Target worktree path cannot contain control or NUL characters.".into(),
        });
    }
    let raw_path = Path::new(trimmed);
    let resolved = normalize_existing_or_parent(raw_path)?;

    if is_filesystem_root(&resolved) {
        return Err(GitError::InvalidInput {
            message: "Cannot use the filesystem root as a worktree directory.".into(),
        });
    }

    // Reject if the leaf itself or a lexical parent tries to sneak into `.git`.
    if contains_git_metadata_segment(raw_path)
        || is_inside_git_metadata_dir(&resolved, git_dir, common_dir)
    {
        return Err(GitError::InvalidInput {
            message: "Target path cannot be inside a Git metadata directory (.git or common dir)."
                .into(),
        });
    }

    // Check symlink on the target itself (even dangling symlinks).
    if let Ok(meta) = fs::symlink_metadata(&resolved) {
        if meta.file_type().is_symlink() {
            return Err(GitError::InvalidInput {
                message: "Target path is a symbolic link and cannot be used for a worktree.".into(),
            });
        }
        if !meta.is_dir() {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Target path already exists and is not a directory: {}",
                    simplify_path_key(&resolved)
                ),
            });
        }
        if !allow_empty_existing_dir {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Target directory already exists: {}",
                    simplify_path_key(&resolved)
                ),
            });
        }
        let mut entries = fs::read_dir(&resolved).map_err(|err| GitError::InvalidInput {
            message: format!(
                "Cannot inspect target directory '{}': {err}",
                simplify_path_key(&resolved)
            ),
        })?;
        if entries.next().is_some() {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Target directory is not empty: {}",
                    simplify_path_key(&resolved)
                ),
            });
        }
    }

    // Reject if any existing parent component is a regular file or symlink escaping into Git metadata.
    for ancestor in resolved.ancestors().skip(1) {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) if !meta.is_dir() => {
                return Err(GitError::InvalidInput {
                    message: format!(
                        "Parent path '{}' exists and is not a directory.",
                        simplify_path_key(ancestor)
                    ),
                });
            }
            Ok(_) => break,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => {
                return Err(GitError::InvalidInput {
                    message: format!(
                        "Cannot inspect parent directory '{}': {err}",
                        simplify_path_key(ancestor)
                    ),
                });
            }
        }
    }

    // A missing registered worktree may use an alias (including a Windows
    // short name) for an existing ancestor. Resolve both sides identically.
    for existing in existing_worktree_paths {
        let existing_norm =
            normalize_existing_or_parent(existing).unwrap_or_else(|_| existing.clone());
        if paths_equal_platform(raw_path, existing)
            || paths_equal_platform(&resolved, &existing_norm)
        {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Target path conflicts with an existing worktree: {}",
                    simplify_path_key(&existing_norm)
                ),
            });
        }
    }

    // Also guard against putting a linked worktree inside an existing worktree's `.git` dir or
    // vice versa? Wait: putting a linked worktree *inside* another worktree's working tree
    // would appear as untracked files unless ignored, so only warn at preview time (do not
    // forbid nested if user intentionally ignores it, except exact equality which we already reject).
    Ok(resolved)
}

/// Validates a lock reason string (rejects NUL / control chars / oversized strings).
pub fn validate_lock_reason(reason: Option<&str>) -> Result<Option<String>> {
    let Some(raw) = reason else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > 512 {
        return Err(GitError::InvalidInput {
            message: "Lock reason must be 512 characters or fewer.".into(),
        });
    }
    if trimmed.chars().any(|c| c.is_control() || c == '\0') {
        return Err(GitError::InvalidInput {
            message: "Lock reason cannot contain control characters or newlines.".into(),
        });
    }
    Ok(Some(trimmed.to_string()))
}

/// Sanitizes a branch or ref name into a safe single directory suffix.
pub fn sanitize_branch_for_dir_name(raw: &str) -> String {
    let trimmed = raw.trim();
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        if matches!(
            ch,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'
        ) || ch.is_control()
        {
            if !out.ends_with('-') {
                out.push('-');
            }
        } else {
            out.push(ch);
        }
    }
    let cleaned = out.trim_matches(['.', ' ', '-']);
    if cleaned.is_empty() {
        "worktree".to_string()
    } else {
        cleaned.chars().take(80).collect()
    }
}

/// Suggests a sibling directory path for a new worktree based on repository layout and branch/ref name.
pub fn suggest_worktree_path(
    root_path: &Path,
    common_dir: &Path,
    is_bare: bool,
    branch_or_ref: &str,
) -> String {
    let base_dir = if is_bare { common_dir } else { root_path };
    let canonical_base = fs::canonicalize(base_dir).unwrap_or_else(|_| base_dir.to_path_buf());
    let repo_name_raw = canonical_base
        .file_name()
        .map(OsStr::to_string_lossy)
        .unwrap_or_else(|| "repo".into());
    let repo_name = repo_name_raw
        .strip_suffix(".git")
        .filter(|s| !s.is_empty())
        .unwrap_or(&repo_name_raw);
    let suffix = sanitize_branch_for_dir_name(branch_or_ref);
    let folder_name = format!("{repo_name}-{suffix}");
    let parent = canonical_base.parent().unwrap_or(canonical_base.as_path());
    simplify_path_key(&parent.join(folder_name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_nonexistent_leaf_and_checks_git_metadata_guards() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        let git_dir = repo.join(".git");
        let common_dir = git_dir.clone();
        fs::create_dir_all(git_dir.join("worktrees")).unwrap();

        let target = dir.path().join("new-wt-中文 空格");
        let resolved =
            validate_target_path(target.to_str().unwrap(), &[], &git_dir, &common_dir, true)
                .unwrap();
        assert!(resolved.ends_with("new-wt-中文 空格"));

        // Leading dash directory name must be allowed.
        let dash_target = dir.path().join("-dash-wt");
        assert!(
            validate_target_path(
                dash_target.to_str().unwrap(),
                &[],
                &git_dir,
                &common_dir,
                true
            )
            .is_ok()
        );

        // Non-empty directory rejected.
        let nonempty = dir.path().join("nonempty");
        fs::create_dir_all(&nonempty).unwrap();
        fs::write(nonempty.join("keep.txt"), "data").unwrap();
        assert!(
            validate_target_path(nonempty.to_str().unwrap(), &[], &git_dir, &common_dir, true)
                .is_err()
        );

        // Empty directory allowed for add, rejected for move.
        let empty = dir.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        assert!(
            validate_target_path(empty.to_str().unwrap(), &[], &git_dir, &common_dir, true).is_ok()
        );
        assert!(
            validate_target_path(empty.to_str().unwrap(), &[], &git_dir, &common_dir, false)
                .is_err()
        );

        // Inside `.git` or common dir rejected.
        let inside_git = git_dir.join("worktrees/evil");
        assert!(
            validate_target_path(
                inside_git.to_str().unwrap(),
                &[],
                &git_dir,
                &common_dir,
                true
            )
            .is_err()
        );

        // Relative path rejected.
        assert!(validate_target_path("relative/wt", &[], &git_dir, &common_dir, true).is_err());

        // Collision with existing worktree rejected.
        let existing = dir.path().join("existing-wt");
        assert!(
            validate_target_path(
                existing.to_str().unwrap(),
                std::slice::from_ref(&existing),
                &git_dir,
                &common_dir,
                true
            )
            .is_err()
        );

        #[cfg(unix)]
        {
            let parent_alias = dir.path().join("parent-alias");
            std::os::unix::fs::symlink(dir.path(), &parent_alias).unwrap();
            let registered = parent_alias.join("existing-wt");
            assert!(
                validate_target_path(
                    existing.to_str().unwrap(),
                    &[registered],
                    &git_dir,
                    &common_dir,
                    true
                )
                .is_err()
            );
            // Symlink leaf rejected.
            let link = dir.path().join("sym-wt");
            let real_outside = dir.path().join("real-outside");
            fs::create_dir_all(&real_outside).unwrap();
            std::os::unix::fs::symlink(&real_outside, &link).unwrap();
            assert!(
                validate_target_path(link.to_str().unwrap(), &[], &git_dir, &common_dir, true)
                    .is_err()
            );
            // Symlink parent pointing into `.git` rejected.
            let git_link = dir.path().join("git-escape");
            std::os::unix::fs::symlink(&git_dir, &git_link).unwrap();
            let escaped = git_link.join("nested");
            assert!(
                validate_target_path(escaped.to_str().unwrap(), &[], &git_dir, &common_dir, true)
                    .is_err()
            );
        }
    }

    #[test]
    fn suggests_clean_sibling_paths_for_branches_and_bare_repos() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("my-repo");
        fs::create_dir_all(&repo).unwrap();
        let suggested = suggest_worktree_path(&repo, &repo.join(".git"), false, "feature/登录 UI");
        assert!(suggested.ends_with("my-repo-feature-登录 UI"));

        let bare = dir.path().join("hub.git");
        fs::create_dir_all(&bare).unwrap();
        let bare_suggested = suggest_worktree_path(&bare, &bare, true, "release/v1.0");
        assert!(bare_suggested.ends_with("hub-release-v1.0"));
    }

    #[test]
    fn validates_lock_reasons_and_git_segments() {
        assert_eq!(validate_lock_reason(None).unwrap(), None);
        assert_eq!(validate_lock_reason(Some("   ")).unwrap(), None);
        assert_eq!(
            validate_lock_reason(Some("  Removable drive  ")).unwrap(),
            Some("Removable drive".into())
        );
        assert!(validate_lock_reason(Some("line1\nline2")).is_err());
        assert!(contains_git_metadata_segment(Path::new("/a/.GIT/b")));
        assert!(contains_git_metadata_segment(Path::new("/a/.git./b")));
        assert!(contains_git_metadata_segment(Path::new("/a/GIT~1/b")));
        assert!(!contains_git_metadata_segment(Path::new("/a/my-git-wt")));
    }
}
