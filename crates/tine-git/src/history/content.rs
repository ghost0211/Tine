use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use gix::hash::ObjectId;

use crate::error::{GitError, Result};
use crate::history::types::{
    HistoricalFileContent, HistoricalFileKind, HistoricalFileRequest, MAX_HISTORY_FILE_BYTES,
    MAX_HISTORY_FILE_HARD_BYTES, MAX_HISTORY_FILE_HARD_LINES, MAX_HISTORY_FILE_LINES,
    MAX_HISTORY_LINE_BYTES, MAX_HISTORY_LINE_HARD_BYTES, RevisionFileRef,
};
use crate::read::GixRepoHandle;

const BINARY_SNIFF_LEN: usize = 8192;

pub(crate) fn validate_full_commit_oid(oid: &str) -> Result<ObjectId> {
    if (oid.len() != 40 && oid.len() != 64) || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(GitError::InvalidInput {
            message: "Select a full commit SHA (40 or 64 hex characters).".into(),
        });
    }
    ObjectId::from_hex(oid.as_bytes()).map_err(|_| GitError::InvalidInput {
        message: format!("Invalid commit SHA: {oid}"),
    })
}

pub fn validate_history_path(path: &str) -> Result<()> {
    if path.is_empty() || path.contains('\0') {
        return Err(GitError::InvalidInput {
            message: "File path cannot be empty or contain NUL.".into(),
        });
    }
    if path.ends_with('/') || path.contains("//") || path.split('/').any(|seg| seg.is_empty()) {
        return Err(GitError::InvalidInput {
            message: format!("Path must be a normalized repository-relative path: {path}"),
        });
    }
    let p = Path::new(path);
    if p.is_absolute() {
        return Err(GitError::InvalidInput {
            message: format!("File path must be repository-relative: {path}"),
        });
    }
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
                        message: format!("Path cannot reference the .git directory: {path}"),
                    });
                }
            }
            Component::CurDir => {
                return Err(GitError::InvalidInput {
                    message: format!("Path must be normalized: {path}"),
                });
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(GitError::InvalidInput {
                    message: format!("Disallowed path traversal component in: {path}"),
                });
            }
        }
    }
    if !has_normal {
        return Err(GitError::InvalidInput {
            message: format!("Invalid repository-relative path: {path}"),
        });
    }
    Ok(())
}

pub(crate) fn short_oid(oid: &str) -> String {
    oid[..oid.len().min(7)].to_string()
}

/// Returns `(line_count, max_line_width_in_bytes)` while ignoring CR in CRLF.
pub(crate) fn count_lines_and_max_width(bytes: &[u8]) -> (u32, usize) {
    if bytes.is_empty() {
        return (0, 0);
    }
    let mut lines = 0u32;
    let mut current = 0usize;
    let mut max_width = 0usize;
    for &byte in bytes {
        if byte == b'\n' {
            max_width = max_width.max(current);
            current = 0;
            lines += 1;
        } else if byte != b'\r' {
            current += 1;
        }
    }
    if bytes.last() != Some(&b'\n') {
        max_width = max_width.max(current);
        lines += 1;
    }
    (lines, max_width)
}

pub(crate) fn has_binary_sniff(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(BINARY_SNIFF_LEN)].contains(&0)
}

pub(crate) enum TreeEntry {
    Blob {
        oid: ObjectId,
        size: u64,
        mode: u32,
        executable: bool,
    },
    Symlink {
        oid: ObjectId,
        size: u64,
        mode: u32,
    },
    Gitlink {
        oid: ObjectId,
        mode: u32,
    },
    Tree {
        mode: u32,
    },
}

pub(crate) fn find_tree_entry(
    handle: &GixRepoHandle,
    commit_oid: &str,
    path: &str,
) -> Result<Option<TreeEntry>> {
    validate_history_path(path)?;
    let oid = validate_full_commit_oid(commit_oid)?;
    let repo = handle.open_local();
    let commit = repo.find_commit(oid).map_err(|_| GitError::InvalidInput {
        message: format!("Commit not found: {commit_oid}"),
    })?;
    let tree = commit
        .tree()
        .map_err(|e| GitError::Internal(format!("failed to read tree: {e}")))?;
    let entry = tree
        .lookup_entry_by_path(Path::new(path))
        .map_err(|e| GitError::Internal(format!("failed to look up path {path}: {e}")))?;
    let Some(entry) = entry else {
        return Ok(None);
    };
    let mode = entry.mode().value() as u32;
    let entry_oid = entry.object_id();
    use gix::objs::tree::EntryKind;
    match entry.mode().kind() {
        EntryKind::Tree => Ok(Some(TreeEntry::Tree { mode })),
        EntryKind::Commit => Ok(Some(TreeEntry::Gitlink {
            oid: entry_oid,
            mode,
        })),
        EntryKind::Link => {
            let size = repo.find_header(entry_oid).map(|h| h.size()).unwrap_or(0);
            Ok(Some(TreeEntry::Symlink {
                oid: entry_oid,
                size,
                mode,
            }))
        }
        EntryKind::Blob | EntryKind::BlobExecutable => {
            let executable = matches!(entry.mode().kind(), EntryKind::BlobExecutable);
            let header = repo.find_header(entry_oid).map_err(|e| {
                GitError::Internal(format!("failed to read blob header for {path}: {e}"))
            })?;
            if header.kind() != gix::objs::Kind::Blob {
                return Err(GitError::Internal(format!(
                    "tree entry {path} does not point to a blob"
                )));
            }
            Ok(Some(TreeEntry::Blob {
                oid: entry_oid,
                size: header.size(),
                mode,
                executable,
            }))
        }
    }
}

pub(crate) fn read_blob_bytes(
    handle: &GixRepoHandle,
    oid: ObjectId,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>> {
    let repo = handle.open_local();
    let header = repo
        .find_header(oid)
        .map_err(|e| GitError::Internal(format!("failed to read blob header: {e}")))?;
    if header.kind() != gix::objs::Kind::Blob {
        return Ok(None);
    }
    if header.size() > max_bytes as u64 {
        return Ok(None);
    }
    let mut blob = repo
        .find_blob(oid)
        .map_err(|e| GitError::Internal(format!("failed to read blob: {e}")))?;
    Ok(Some(std::mem::take(&mut blob.data)))
}

fn find_fallback_parent(
    handle: &GixRepoHandle,
    parents: &[String],
    path: &str,
) -> Option<RevisionFileRef> {
    for (index, parent) in parents.iter().enumerate() {
        if let Ok(Some(_)) = find_tree_entry(handle, parent, path) {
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

pub fn get_historical_file(
    handle: &GixRepoHandle,
    request: &HistoricalFileRequest,
) -> Result<HistoricalFileContent> {
    validate_history_path(&request.path)?;
    let _ = validate_full_commit_oid(&request.oid)?;
    let metadata = handle.read_commit_metadata(&request.oid)?;
    let short = short_oid(&metadata.oid);
    let base = |exists: bool, kind: HistoricalFileKind| HistoricalFileContent {
        oid: metadata.oid.clone(),
        short_oid: short.clone(),
        path: request.path.clone(),
        exists,
        kind,
        size_bytes: None,
        line_count: None,
        is_binary: false,
        is_large: false,
        is_truncated: false,
        can_force_large: false,
        content: None,
        reason: None,
        fallback: None,
        executable: false,
        mode: None,
        object_oid: None,
        is_lfs_pointer: false,
        lfs_pointer: None,
        lfs_object_cached: None,
        lfs_pointer_error: None,
        bom: false,
    };

    let entry = find_tree_entry(handle, &request.oid, &request.path)?;
    let Some(entry) = entry else {
        let fallback = find_fallback_parent(handle, &metadata.parents, &request.path);
        let mut result = base(false, HistoricalFileKind::Missing);
        result.fallback = fallback.clone();
        result.reason = Some(if fallback.is_some() {
            "This file does not exist in the selected commit (deleted in this revision)."
                .to_string()
        } else {
            "This file does not exist in the selected commit.".to_string()
        });
        return Ok(result);
    };

    match entry {
        TreeEntry::Tree { mode } => {
            let mut result = base(true, HistoricalFileKind::Directory);
            result.mode = Some(mode);
            result.reason = Some("Path refers to a directory, not a file.".into());
            Ok(result)
        }
        TreeEntry::Gitlink { oid, mode } => {
            let mut result = base(true, HistoricalFileKind::Gitlink);
            result.mode = Some(mode);
            result.object_oid = Some(oid.to_hex().to_string());
            result.reason = Some(format!(
                "Submodule (gitlink) entry points to commit {}.",
                oid.to_hex()
            ));
            Ok(result)
        }
        TreeEntry::Symlink { oid, size, mode } => {
            let mut result = base(true, HistoricalFileKind::Symlink);
            result.mode = Some(mode);
            result.size_bytes = Some(size);
            result.object_oid = Some(oid.to_hex().to_string());
            if size > MAX_HISTORY_FILE_BYTES as u64 && !request.force_large {
                result.is_large = true;
                result.is_truncated = true;
                result.can_force_large = size <= MAX_HISTORY_FILE_HARD_BYTES as u64;
                result.reason = Some("Symbolic link target is large and was not loaded.".into());
                return Ok(result);
            }
            if size > MAX_HISTORY_FILE_HARD_BYTES as u64 {
                result.is_large = true;
                result.is_truncated = true;
                result.reason = Some("Symbolic link target exceeds the safety limit.".into());
                return Ok(result);
            }
            if let Some(bytes) = read_blob_bytes(handle, oid, MAX_HISTORY_FILE_HARD_BYTES)? {
                match String::from_utf8(bytes) {
                    Ok(target) => {
                        result.content = Some(target.clone());
                        result.reason = Some(format!("Symbolic link → {target}"));
                    }
                    Err(_) => {
                        result.kind = HistoricalFileKind::NonUtf8;
                        result.reason = Some("Symbolic link target is not valid UTF-8.".into());
                    }
                }
            }
            Ok(result)
        }
        TreeEntry::Blob {
            oid,
            size,
            mode,
            executable,
        } => {
            let mut result = base(true, HistoricalFileKind::Text);
            result.mode = Some(mode);
            result.executable = executable;
            result.size_bytes = Some(size);
            result.object_oid = Some(oid.to_hex().to_string());

            if size > MAX_HISTORY_FILE_HARD_BYTES as u64 {
                result.kind = HistoricalFileKind::TooLarge;
                result.is_large = true;
                result.is_truncated = true;
                result.reason = Some(format!(
                    "File is {} bytes, exceeding the {} MiB safety limit.",
                    size,
                    MAX_HISTORY_FILE_HARD_BYTES / (1024 * 1024)
                ));
                return Ok(result);
            }
            if size > MAX_HISTORY_FILE_BYTES as u64 && !request.force_large {
                result.is_large = true;
                result.is_truncated = true;
                result.can_force_large = true;
                result.reason = Some(format!(
                    "File is {} bytes (default preview limit: {} MiB). Confirm loading the full file.",
                    size,
                    MAX_HISTORY_FILE_BYTES / (1024 * 1024)
                ));
                return Ok(result);
            }
            let Some(bytes) = read_blob_bytes(handle, oid, MAX_HISTORY_FILE_HARD_BYTES)? else {
                result.kind = HistoricalFileKind::TooLarge;
                result.is_truncated = true;
                result.reason =
                    Some("File changed or exceeded the safety limit while reading.".into());
                return Ok(result);
            };
            result.is_binary = has_binary_sniff(&bytes);
            if result.is_binary {
                result.kind = HistoricalFileKind::Binary;
                result.reason = Some("Binary file preview is unavailable.".into());
                return Ok(result);
            }
            let Ok(text) = String::from_utf8(bytes) else {
                result.kind = HistoricalFileKind::NonUtf8;
                result.reason = Some("File is not valid UTF-8 text.".into());
                return Ok(result);
            };
            let (line_count, max_line_width) = count_lines_and_max_width(text.as_bytes());
            result.line_count = Some(line_count);
            if max_line_width > MAX_HISTORY_LINE_HARD_BYTES {
                result.kind = HistoricalFileKind::TooLarge;
                result.is_large = true;
                result.is_truncated = true;
                result.reason = Some(format!(
                    "File contains a line of {max_line_width} bytes, exceeding the {MAX_HISTORY_LINE_HARD_BYTES} byte per-line safety limit."
                ));
                return Ok(result);
            }
            if max_line_width > MAX_HISTORY_LINE_BYTES && !request.force_large {
                result.is_large = true;
                result.is_truncated = true;
                result.can_force_large = true;
                result.reason = Some(format!(
                    "File contains a line of {max_line_width} bytes (default per-line limit: {MAX_HISTORY_LINE_BYTES} bytes). Confirm loading the full file."
                ));
                return Ok(result);
            }
            if max_line_width > MAX_HISTORY_LINE_BYTES {
                result.is_large = true;
            }
            if line_count as usize > MAX_HISTORY_FILE_HARD_LINES {
                result.kind = HistoricalFileKind::TooLarge;
                result.is_large = true;
                result.is_truncated = true;
                result.reason = Some(format!(
                    "File has {line_count} lines, exceeding the safety limit of {MAX_HISTORY_FILE_HARD_LINES} lines."
                ));
                return Ok(result);
            }
            if line_count as usize > MAX_HISTORY_FILE_LINES && !request.force_large {
                result.is_large = true;
                result.is_truncated = true;
                result.can_force_large = true;
                result.reason = Some(format!(
                    "File has {line_count} lines (default preview limit: {MAX_HISTORY_FILE_LINES}). Confirm loading the full file."
                ));
                return Ok(result);
            }
            if line_count as usize > MAX_HISTORY_FILE_LINES {
                result.is_large = true;
            }
            result.bom = text.as_bytes().starts_with(&[0xEF, 0xBB, 0xBF]);
            let parsed_lfs = crate::lfs::pointer::parse_pointer_bytes(text.as_bytes());
            match parsed_lfs.status {
                crate::lfs::types::LfsPointerStatus::Valid => {
                    result.is_lfs_pointer = true;
                    if let Some(ptr) = parsed_lfs.pointer {
                        let common = crate::worktree::canonical_common_dir(handle.git_dir());
                        let media_dir = common.join("lfs").join("objects");
                        result.lfs_object_cached = Some(
                            crate::lfs::pointer::local_object_cache_size(
                                &media_dir,
                                &ptr.oid_type,
                                &ptr.oid,
                            )
                            .is_some(),
                        );
                        result.lfs_pointer = Some(ptr);
                    }
                    result.reason =
                        Some("This is a Git LFS pointer file, not the stored object.".into());
                }
                crate::lfs::types::LfsPointerStatus::CorruptOrNonStandard
                | crate::lfs::types::LfsPointerStatus::TooLargeToConfirm => {
                    result.is_lfs_pointer = true;
                    result.lfs_pointer_error = parsed_lfs.reason.clone();
                    result.reason = parsed_lfs.reason.or_else(|| {
                        Some(
                            "This file resembles a Git LFS pointer but is invalid or non-standard."
                                .into(),
                        )
                    });
                }
                crate::lfs::types::LfsPointerStatus::NotAPointer => {}
            }
            result.content = Some(text);
            Ok(result)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WorktreeKind {
    Missing,
    Regular,
    Symlink,
    Directory,
    Other,
}

#[derive(Debug, Clone)]
pub(crate) struct WorktreeProbe {
    pub full_path: PathBuf,
    pub kind: WorktreeKind,
    pub size: u64,
}

pub(crate) fn probe_worktree_file(workdir: &Path, path: &str) -> Result<WorktreeProbe> {
    validate_history_path(path)?;
    let full_path = crate::conflict::resolve_worktree_entry_path(workdir, path)?;
    let meta = match fs::symlink_metadata(&full_path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(WorktreeProbe {
                full_path,
                kind: WorktreeKind::Missing,
                size: 0,
            });
        }
        Err(err) => return Err(GitError::Io(err)),
    };
    let file_type = meta.file_type();
    let kind = if file_type.is_symlink() {
        WorktreeKind::Symlink
    } else if file_type.is_file() {
        WorktreeKind::Regular
    } else if file_type.is_dir() {
        WorktreeKind::Directory
    } else {
        WorktreeKind::Other
    };
    Ok(WorktreeProbe {
        full_path,
        kind,
        size: meta.len(),
    })
}

pub(crate) fn read_worktree_bytes(full_path: &Path, max_bytes: usize) -> Result<Vec<u8>> {
    let file = fs::File::open(full_path)?;
    let mut bytes = Vec::new();
    file.take(max_bytes as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max_bytes {
        return Err(GitError::OutputLimitExceeded { limit: max_bytes });
    }
    Ok(bytes)
}
