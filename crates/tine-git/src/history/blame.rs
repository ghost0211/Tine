use std::path::Path;

use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};
use tokio::sync::watch;

use crate::cli::GitCommandRunner;
use crate::error::{GitError, Result};
use crate::history::content::{
    TreeEntry, WorktreeKind, count_lines_and_max_width, find_tree_entry, has_binary_sniff,
    probe_worktree_file, read_blob_bytes, read_worktree_bytes, short_oid, validate_full_commit_oid,
    validate_history_path,
};
use crate::history::types::{
    BlameOptions, BlameRequest, BlameResult, BlameScope, BlameStatus, MAX_BLAME_OUTPUT_BYTES,
    MAX_HISTORY_FILE_BYTES, MAX_HISTORY_FILE_HARD_BYTES, MAX_HISTORY_FILE_HARD_LINES,
    MAX_HISTORY_FILE_LINES, MAX_HISTORY_LINE_BYTES, MAX_HISTORY_LINE_HARD_BYTES,
    PreviousBlameRequest, PreviousBlameTarget, RevisionFileRef,
};
use crate::parse::blame::parse_blame_porcelain;
use crate::read::GixRepoHandle;

fn base_result(
    scope: BlameScope,
    oid: Option<String>,
    head_oid: Option<String>,
    path: &str,
    options: BlameOptions,
) -> BlameResult {
    BlameResult {
        scope,
        oid,
        head_oid,
        path: path.to_string(),
        options,
        status: BlameStatus::Ok,
        reason: None,
        is_binary: false,
        is_large: false,
        size_bytes: 0,
        line_count: None,
        can_force_large: false,
        commits: Vec::new(),
        groups: Vec::new(),
        lines: Vec::new(),
        uncommitted_lines: 0,
        fallback: None,
    }
}

fn blame_args<'a>(oid: Option<&'a str>, path: &'a str, options: BlameOptions) -> Vec<&'a str> {
    let mut args = vec![
        "--literal-pathspecs",
        "blame",
        "--porcelain",
        "--no-textconv",
    ];
    if options.ignore_whitespace {
        args.push("-w");
    }
    if options.detect_moved {
        args.push("-M");
    }
    if options.detect_copied {
        args.push("-C");
    }
    if let Some(oid) = oid {
        args.push(oid);
    }
    args.push("--");
    args.push(path);
    args
}

fn fallback_for_parent(
    handle: &GixRepoHandle,
    parents: &[String],
    path: &str,
) -> Option<RevisionFileRef> {
    for (index, parent) in parents.iter().enumerate() {
        if matches!(find_tree_entry(handle, parent, path), Ok(Some(_))) {
            return Some(RevisionFileRef {
                oid: parent.clone(),
                short_oid: short_oid(parent),
                path: path.to_string(),
                label: if parents.len() > 1 {
                    format!("parent {}", index + 1)
                } else {
                    "parent".to_string()
                },
            });
        }
    }
    None
}

fn validate_blame_path(path: &str) -> Result<()> {
    validate_history_path(path)?;
    if path.contains(['\n', '\r']) {
        return Err(GitError::InvalidInput {
            message: "Blame cannot represent filenames containing line breaks losslessly.".into(),
        });
    }
    Ok(())
}

enum SourceCheck {
    Ready {
        trailing_newline: bool,
        line_count: u32,
    },
    Blocked,
}

fn check_loaded_source(result: &mut BlameResult, bytes: &[u8], force_large: bool) -> SourceCheck {
    let size = bytes.len() as u64;
    result.size_bytes = size;
    if has_binary_sniff(bytes) {
        result.status = BlameStatus::Binary;
        result.is_binary = true;
        result.reason = Some("Binary file — line blame is unavailable.".into());
        return SourceCheck::Blocked;
    }
    if std::str::from_utf8(bytes).is_err() {
        result.status = BlameStatus::NonUtf8;
        result.reason = Some("File is not valid UTF-8 text; blame is unavailable.".into());
        return SourceCheck::Blocked;
    }
    let (line_count, max_line_width) = count_lines_and_max_width(bytes);
    result.line_count = Some(line_count);
    if max_line_width > MAX_HISTORY_LINE_HARD_BYTES {
        result.status = BlameStatus::LargeFile;
        result.is_large = true;
        result.can_force_large = false;
        result.reason = Some(format!(
            "File contains a line of {max_line_width} bytes, exceeding the {MAX_HISTORY_LINE_HARD_BYTES} byte per-line safety limit."
        ));
        return SourceCheck::Blocked;
    }
    if max_line_width > MAX_HISTORY_LINE_BYTES && !force_large {
        result.status = BlameStatus::LargeFile;
        result.is_large = true;
        result.can_force_large = true;
        result.reason = Some(format!(
            "File contains a line of {max_line_width} bytes (default per-line limit: {MAX_HISTORY_LINE_BYTES} bytes). Confirm loading full blame."
        ));
        return SourceCheck::Blocked;
    }
    if max_line_width > MAX_HISTORY_LINE_BYTES {
        result.is_large = true;
    }
    if line_count as usize > MAX_HISTORY_FILE_HARD_LINES {
        result.status = BlameStatus::LargeFile;
        result.is_large = true;
        result.can_force_large = false;
        result.reason = Some(format!(
            "File has {line_count} lines, exceeding the {} line safety limit.",
            MAX_HISTORY_FILE_HARD_LINES
        ));
        return SourceCheck::Blocked;
    }
    if line_count as usize > MAX_HISTORY_FILE_LINES && !force_large {
        result.status = BlameStatus::LargeFile;
        result.is_large = true;
        result.can_force_large = true;
        result.reason = Some(format!(
            "File has {line_count} lines (default blame limit: {}). Confirm loading full blame.",
            MAX_HISTORY_FILE_LINES
        ));
        return SourceCheck::Blocked;
    }
    if line_count as usize > MAX_HISTORY_FILE_LINES {
        result.is_large = true;
    }
    SourceCheck::Ready {
        trailing_newline: bytes.last() == Some(&b'\n'),
        line_count,
    }
}

pub async fn get_file_blame(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
    workdir: Option<&Path>,
    request: &BlameRequest,
    cancel: Option<watch::Receiver<bool>>,
) -> Result<BlameResult> {
    validate_blame_path(&request.path)?;

    if let Some(requested_oid) = request.oid.as_deref() {
        validate_full_commit_oid(requested_oid)?;
        let metadata =
            handle
                .read_commit_metadata(requested_oid)
                .map_err(|_| GitError::InvalidInput {
                    message: "The selected commit no longer exists in this repository.".into(),
                })?;
        let mut result = base_result(
            BlameScope::Commit,
            Some(metadata.oid.clone()),
            None,
            &request.path,
            request.options,
        );

        let entry = find_tree_entry(handle, &metadata.oid, &request.path)?;
        let (trailing_newline, expected_lines) = match entry {
            None => {
                result.status = BlameStatus::FileMissing;
                result.reason = Some(
                    "This file does not exist in the selected commit (deleted or never added)."
                        .into(),
                );
                result.fallback = fallback_for_parent(handle, &metadata.parents, &request.path);
                return Ok(result);
            }
            Some(TreeEntry::Tree { .. }) => {
                result.status = BlameStatus::UnsupportedFile;
                result.reason = Some("Path is a directory, not a file.".into());
                return Ok(result);
            }
            Some(TreeEntry::Gitlink { oid, .. }) => {
                result.status = BlameStatus::UnsupportedFile;
                result.reason = Some(format!(
                    "Submodule (gitlink) entry points to commit {}.",
                    oid.to_hex()
                ));
                return Ok(result);
            }
            Some(TreeEntry::Symlink { .. }) => {
                result.status = BlameStatus::UnsupportedFile;
                result.reason = Some("Symbolic links do not have line blame.".into());
                return Ok(result);
            }
            Some(TreeEntry::Blob { oid, size, .. }) => {
                result.size_bytes = size;
                if size > MAX_HISTORY_FILE_HARD_BYTES as u64 {
                    result.status = BlameStatus::LargeFile;
                    result.is_large = true;
                    result.can_force_large = false;
                    result.reason = Some(format!(
                        "File is {size} bytes, exceeding the {} MiB safety limit.",
                        MAX_HISTORY_FILE_HARD_BYTES / (1024 * 1024)
                    ));
                    return Ok(result);
                }
                if size > MAX_HISTORY_FILE_BYTES as u64 && !request.force_large {
                    result.status = BlameStatus::LargeFile;
                    result.is_large = true;
                    result.can_force_large = true;
                    result.reason = Some(format!(
                        "File is {size} bytes (default blame limit: {} MiB). Confirm loading full blame.",
                        MAX_HISTORY_FILE_BYTES / (1024 * 1024)
                    ));
                    return Ok(result);
                }
                let Some(bytes) = read_blob_bytes(handle, oid, MAX_HISTORY_FILE_HARD_BYTES)? else {
                    result.status = BlameStatus::LargeFile;
                    result.is_large = true;
                    result.can_force_large = false;
                    result.reason = Some("File exceeds the safety limit while reading.".into());
                    return Ok(result);
                };
                match check_loaded_source(&mut result, &bytes, request.force_large) {
                    SourceCheck::Ready {
                        trailing_newline,
                        line_count,
                    } => (trailing_newline, Some(line_count)),
                    SourceCheck::Blocked => return Ok(result),
                }
            }
        };

        let args = blame_args(Some(&metadata.oid), &request.path, request.options);
        let output = match runner
            .run_read_bounded(repo_path, &args, Some(MAX_BLAME_OUTPUT_BYTES), cancel)
            .await
        {
            Ok(output) => output,
            Err(GitError::OutputLimitExceeded { .. }) => {
                result.status = BlameStatus::OutputTooLarge;
                result.is_large = true;
                result.can_force_large = false;
                result.reason = Some(format!(
                    "Blame output exceeded the {} MiB safety limit.",
                    MAX_BLAME_OUTPUT_BYTES / (1024 * 1024)
                ));
                return Ok(result);
            }
            Err(err) => return Err(err),
        };
        let parsed = parse_blame_porcelain(&output.stdout, &request.path, trailing_newline)?;
        if let Some(expected) = expected_lines
            && parsed.lines.len() as u32 != expected
        {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Blame output is incomplete ({}/{} lines).",
                    parsed.lines.len(),
                    expected
                ),
            });
        }
        result.commits = parsed.commits;
        result.groups = parsed.groups;
        result.lines = parsed.lines;
        result.uncommitted_lines = parsed.uncommitted_lines;
        return Ok(result);
    }

    // Worktree blame (no revision supplied).
    let info = handle.repo_info()?;
    let head_oid = info.head_oid.clone();
    let mut result = base_result(
        BlameScope::Worktree,
        None,
        head_oid.clone(),
        &request.path,
        request.options,
    );
    let Some(workdir) = workdir else {
        result.status = BlameStatus::UnsupportedFile;
        result.reason = Some("Bare repositories have no working tree to blame.".into());
        return Ok(result);
    };
    let probe = probe_worktree_file(workdir, &request.path)?;
    result.size_bytes = probe.size;
    match probe.kind {
        WorktreeKind::Missing => {
            result.status = BlameStatus::WorktreeMissing;
            let mut fallback = None;
            if let Some(head) = head_oid.as_deref()
                && matches!(find_tree_entry(handle, head, &request.path), Ok(Some(_)))
            {
                fallback = Some(RevisionFileRef {
                    oid: head.to_string(),
                    short_oid: short_oid(head),
                    path: request.path.clone(),
                    label: "HEAD".to_string(),
                });
            }
            result.fallback = fallback;
            result.reason = Some(
                "The file does not exist in the working tree (deleted, renamed, or not checked out)."
                    .into(),
            );
            return Ok(result);
        }
        WorktreeKind::Symlink => {
            result.status = BlameStatus::UnsupportedFile;
            result.reason =
                Some("Symbolic links are not followed or blamed in the working tree.".into());
            return Ok(result);
        }
        WorktreeKind::Directory | WorktreeKind::Other => {
            result.status = BlameStatus::UnsupportedFile;
            result.reason = Some("Only regular text files support working tree blame.".into());
            return Ok(result);
        }
        WorktreeKind::Regular => {}
    }
    if probe.size > MAX_HISTORY_FILE_HARD_BYTES as u64 {
        result.status = BlameStatus::LargeFile;
        result.is_large = true;
        result.can_force_large = false;
        result.reason = Some(format!(
            "File is {} bytes, exceeding the {} MiB safety limit.",
            probe.size,
            MAX_HISTORY_FILE_HARD_BYTES / (1024 * 1024)
        ));
        return Ok(result);
    }
    if probe.size > MAX_HISTORY_FILE_BYTES as u64 && !request.force_large {
        result.status = BlameStatus::LargeFile;
        result.is_large = true;
        result.can_force_large = true;
        result.reason = Some(format!(
            "File is {} bytes (default blame limit: {} MiB). Confirm loading full blame.",
            probe.size,
            MAX_HISTORY_FILE_BYTES / (1024 * 1024)
        ));
        return Ok(result);
    }
    let bytes = match read_worktree_bytes(&probe.full_path, MAX_HISTORY_FILE_HARD_BYTES) {
        Ok(bytes) => bytes,
        Err(GitError::OutputLimitExceeded { .. }) => {
            result.status = BlameStatus::LargeFile;
            result.is_large = true;
            result.can_force_large = false;
            result.reason = Some("File exceeds the safety limit while reading.".into());
            return Ok(result);
        }
        Err(err) => return Err(err),
    };
    let (trailing_newline, expected_lines) =
        match check_loaded_source(&mut result, &bytes, request.force_large) {
            SourceCheck::Ready {
                trailing_newline,
                line_count,
            } => (trailing_newline, Some(line_count)),
            SourceCheck::Blocked => return Ok(result),
        };

    let args = blame_args(None, &request.path, request.options);
    let output = match runner
        .run_read_bounded(workdir, &args, Some(MAX_BLAME_OUTPUT_BYTES), cancel)
        .await
    {
        Ok(output) => output,
        Err(GitError::OutputLimitExceeded { .. }) => {
            result.status = BlameStatus::OutputTooLarge;
            result.is_large = true;
            result.can_force_large = false;
            result.reason = Some(format!(
                "Blame output exceeded the {} MiB safety limit.",
                MAX_BLAME_OUTPUT_BYTES / (1024 * 1024)
            ));
            return Ok(result);
        }
        Err(GitError::CommandFailed {
            stderr, message, ..
        }) if stderr.contains("no such path")
            || message.contains("no such path")
            || stderr.contains("not tracked")
            || message.contains("has no history") =>
        {
            result.status = BlameStatus::FileMissing;
            result.reason = Some(
                "This working tree file is not tracked in HEAD; blame is unavailable until it is committed."
                    .into(),
            );
            return Ok(result);
        }
        Err(err) => return Err(err),
    };
    let parsed = parse_blame_porcelain(&output.stdout, &request.path, trailing_newline)?;
    if let Some(expected) = expected_lines
        && parsed.lines.len() as u32 != expected
    {
        return Err(GitError::InvalidInput {
            message: format!(
                "Blame output is incomplete ({}/{} lines).",
                parsed.lines.len(),
                expected
            ),
        });
    }
    result.commits = parsed.commits;
    result.groups = parsed.groups;
    result.lines = parsed.lines;
    result.uncommitted_lines = parsed.uncommitted_lines;
    Ok(result)
}

fn map_line_with_diff(old_lines: &[&str], new_lines: &[&str], line_no: u32) -> (Option<u32>, bool) {
    if line_no == 0 || line_no as usize > new_lines.len() {
        return (None, false);
    }
    let target = (line_no - 1) as usize;
    let ops = capture_diff_slices_deadline(
        Algorithm::Myers,
        old_lines,
        new_lines,
        Some(std::time::Instant::now() + std::time::Duration::from_millis(500)),
    );
    for op in ops {
        let (_, old_range, new_range) = op.as_tag_tuple();
        if !new_range.contains(&target) {
            continue;
        }
        match op {
            DiffOp::Equal {
                old_index,
                new_index,
                ..
            } => {
                // A matching run alone cannot disambiguate repeated text.
                let text = new_lines[target];
                let unique = |lines: &[&str]| {
                    lines.iter().filter(|&&line| line == text).take(2).count() == 1
                };
                return (
                    Some((old_index + (target - new_index) + 1) as u32),
                    unique(old_lines) && unique(new_lines),
                );
            }
            DiffOp::Insert { .. } | DiffOp::Replace { .. } => {
                let fallback = if old_lines.is_empty() {
                    None
                } else {
                    let start = old_range.start.min(old_lines.len() - 1);
                    Some((start + 1) as u32)
                };
                return (fallback, false);
            }
            DiffOp::Delete { .. } => {}
        }
    }
    (None, false)
}

pub fn get_previous_blame_target(
    handle: &GixRepoHandle,
    request: &PreviousBlameRequest,
) -> Result<PreviousBlameTarget> {
    validate_full_commit_oid(&request.commit_oid)?;
    validate_full_commit_oid(&request.previous_oid)?;
    validate_history_path(&request.path)?;
    validate_history_path(&request.previous_path)?;
    let _ = handle
        .read_commit_metadata(&request.commit_oid)
        .map_err(|_| GitError::InvalidInput {
            message: "The selected commit no longer exists in this repository.".into(),
        })?;
    let _ = handle
        .read_commit_metadata(&request.previous_oid)
        .map_err(|_| GitError::InvalidInput {
            message: "The previous revision no longer exists in this repository.".into(),
        })?;

    let read_side = |oid: &str, path: &str, label: &str| -> Result<String> {
        let entry = find_tree_entry(handle, oid, path)?.ok_or_else(|| GitError::InvalidInput {
            message: format!("{label} does not contain {path}."),
        })?;
        let TreeEntry::Blob {
            oid: blob_oid,
            size,
            ..
        } = entry
        else {
            return Err(GitError::InvalidInput {
                message: format!("{label} path {path} is not a regular text file."),
            });
        };
        if size > MAX_HISTORY_FILE_HARD_BYTES as u64 {
            return Err(GitError::InvalidInput {
                message: format!("{label} file {path} exceeds the size limit."),
            });
        }
        let bytes =
            read_blob_bytes(handle, blob_oid, MAX_HISTORY_FILE_HARD_BYTES)?.ok_or_else(|| {
                GitError::InvalidInput {
                    message: format!("Could not read previous blob for {path}."),
                }
            })?;
        let (lines, width) = count_lines_and_max_width(&bytes);
        if has_binary_sniff(&bytes)
            || lines as usize > MAX_HISTORY_FILE_HARD_LINES
            || width > MAX_HISTORY_LINE_HARD_BYTES
        {
            return Err(GitError::InvalidInput {
                message: format!("{label} file is binary or exceeds the line safety limits."),
            });
        }
        String::from_utf8(bytes).map_err(|_| GitError::InvalidInput {
            message: format!("{label} file {path} is not valid UTF-8 text."),
        })
    };

    let previous_text = read_side(
        &request.previous_oid,
        &request.previous_path,
        "Previous revision",
    )?;
    let current_text = read_side(&request.commit_oid, &request.path, "Commit")?;
    let old_lines: Vec<&str> = previous_text.lines().collect();
    let new_lines: Vec<&str> = current_text.lines().collect();
    if request.original_line_no == 0 || request.original_line_no as usize > new_lines.len() {
        return Err(GitError::InvalidInput {
            message: format!(
                "Line {} is out of range for {} in commit {}.",
                request.original_line_no, request.path, request.commit_oid
            ),
        });
    }
    let (line, exact) = map_line_with_diff(&old_lines, &new_lines, request.original_line_no);
    let notice = if exact {
        None
    } else if line.is_some() {
        Some(format!(
            "No unique line match in {}. Opened the previous revision near the change; locate the original line manually.",
            short_oid(&request.commit_oid)
        ))
    } else {
        Some(format!(
            "The previous revision has no corresponding line for a change introduced in {}.",
            short_oid(&request.commit_oid)
        ))
    };
    Ok(PreviousBlameTarget {
        oid: request.previous_oid.clone(),
        short_oid: short_oid(&request.previous_oid),
        path: request.previous_path.clone(),
        line,
        exact,
        notice,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_mapping_is_exact_only_for_unchanged_lines() {
        let old = ["a", "b", "c"];
        let new = ["a", "changed", "c", "d"];
        assert_eq!(map_line_with_diff(&old, &new, 1), (Some(1), true));
        assert_eq!(map_line_with_diff(&old, &new, 2), (Some(2), false));
        assert_eq!(map_line_with_diff(&old, &new, 3), (Some(3), true));
        assert_eq!(map_line_with_diff(&old, &new, 4), (Some(3), false));
        assert_eq!(map_line_with_diff(&old, &new, 0), (None, false));
        assert_eq!(map_line_with_diff(&old, &new, 99), (None, false));
    }

    #[test]
    fn repeated_lines_are_not_a_unique_match() {
        let (line, exact) = map_line_with_diff(&["repeat", "other", "repeat"], &["repeat"], 1);
        assert!(line.is_some());
        assert!(!exact);
    }

    #[test]
    fn line_mapping_handles_empty_previous_file() {
        let old: [&str; 0] = [];
        let new = ["added"];
        assert_eq!(map_line_with_diff(&old, &new, 1), (None, false));
    }
}
