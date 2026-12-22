use std::fs;
use std::io::Write;
use std::path::Path;

use similar::{Algorithm, DiffOp, capture_diff_slices};
use uuid::Uuid;

use crate::cli::GitCommandRunner;
use crate::cli::status::get_status;
use crate::error::{GitError, Result, SerializableError};
use crate::read::GixRepoHandle;

use super::merge::{
    LineEnding, MergeRawInputs, build_merge_document, count_conflict_marker_blocks,
    normalize_editor_text, split_normalized_lines, split_raw_lines, strip_git_split_bom,
};
use super::read::{
    LoadedConflict, build_snapshot, find_conflict_entry, inspect_worktree, load_conflict,
    probe_attributes, probe_config, read_worktree_bytes, resolve_worktree_entry_path,
    strip_utf8_bom, validate_conflict_path, verify_snapshot,
};
use super::types::*;

fn decode_stage_text(bytes: &[u8]) -> Result<(String, bool)> {
    let (bom, rest) = strip_utf8_bom(bytes);
    let text = std::str::from_utf8(rest).map_err(|_| GitError::InvalidInput {
        message: "This conflict contains non-UTF-8 content and cannot be edited as text.".into(),
    })?;
    Ok((text.to_string(), bom))
}

pub async fn get_conflict_merge_document(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    use_worktree: bool,
) -> Result<MergeDocument> {
    let loaded = load_conflict(runner, handle, workdir, git_dir, path).await?;
    if !loaded.file.can_text_merge {
        let message = loaded.file.unsupported_reason.clone().unwrap_or_else(|| {
            "This conflict type does not support the built-in text merge editor.".into()
        });
        return Err(GitError::InvalidInput { message });
    }
    let (ours_raw, ours_bom) = decode_stage_text(
        loaded
            .ours_bytes
            .as_deref()
            .ok_or_else(|| GitError::Internal("missing ours stage bytes".into()))?,
    )?;
    let (theirs_raw, theirs_bom) = decode_stage_text(
        loaded
            .theirs_bytes
            .as_deref()
            .ok_or_else(|| GitError::Internal("missing theirs stage bytes".into()))?,
    )?;
    let (base_raw, base_bom) = match loaded.base_bytes.as_deref() {
        Some(bytes) => {
            let (text, bom) = decode_stage_text(bytes)?;
            (Some(text), bom)
        }
        None => (None, false),
    };
    let stages_have_bom = base_bom || ours_bom || theirs_bom;
    let (worktree_raw, worktree_bom, worktree_exists) = match loaded.worktree_bytes.as_deref() {
        Some(bytes) => {
            let (text, bom) = decode_stage_text(bytes)?;
            let (cleaned, removed_split_bom) =
                strip_git_split_bom(&text, loaded.file.marker_size, stages_have_bom);
            (Some(cleaned), bom || removed_split_bom, true)
        }
        None => (None, false, loaded.file.worktree.exists),
    };
    let _ = worktree_exists;
    let file = loaded.file;
    let conflict_style = loaded.config.conflict_style;
    let mut document = tokio::task::spawn_blocking(move || {
        build_merge_document(
            file,
            MergeRawInputs {
                base_raw: base_raw.as_deref(),
                ours_raw: &ours_raw,
                theirs_raw: &theirs_raw,
                worktree_raw: worktree_raw.as_deref(),
                use_worktree,
                base_bom,
                ours_bom,
                theirs_bom,
                worktree_bom,
                conflict_style,
            },
        )
    })
    .await
    .map_err(|err| GitError::Internal(format!("merge computation task failed: {err}")))??;
    if !use_worktree
        && !document
            .notices
            .iter()
            .any(|n| n.contains("generated merge"))
    {
        document.notices.push(
            "Showing the regenerated merge result with conflict markers. Saving will overwrite the working tree file."
                .into(),
        );
    }
    Ok(document)
}

async fn load_for_write(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    snapshot_id: &str,
) -> Result<LoadedConflict> {
    validate_conflict_path(path)?;
    let status = get_status(runner, workdir).await?;
    if find_conflict_entry(&status, path).is_none() {
        return Err(GitError::StaleSnapshot {
            message: "The conflict is no longer present. It may already have been resolved or the operation was aborted; refresh the conflict list.".into(),
        });
    }
    let loaded = load_conflict(runner, handle, workdir, git_dir, path).await?;
    verify_snapshot(&loaded.file.snapshot, snapshot_id)?;
    if loaded.file.content_kind == ConflictContentKind::Special {
        return Err(GitError::InvalidInput {
            message: "Resolve symlinks, submodules and other special entries with Git or an external tool.".into(),
        });
    }
    Ok(loaded)
}

fn dominant_eol_from_raw(raw: &str) -> Option<LineEnding> {
    let lines = split_raw_lines(raw);
    let mut lf = 0usize;
    let mut crlf = 0usize;
    for line in lines {
        match line.eol {
            LineEnding::Lf => lf += 1,
            LineEnding::CrLf => crlf += 1,
            LineEnding::None => {}
        }
    }
    if lf == 0 && crlf == 0 {
        None
    } else if crlf >= lf {
        Some(LineEnding::CrLf)
    } else {
        Some(LineEnding::Lf)
    }
}

fn default_worktree_eol(loaded: &LoadedConflict) -> LineEnding {
    if let Some(bytes) = loaded.worktree_bytes.as_ref()
        && let Ok((raw, _)) = decode_stage_text(bytes)
        && let Some(eol) = dominant_eol_from_raw(&raw)
    {
        return eol;
    }
    for bytes in [
        loaded.ours_bytes.as_ref(),
        loaded.theirs_bytes.as_ref(),
        loaded.base_bytes.as_ref(),
    ]
    .into_iter()
    .flatten()
    {
        if let Ok((raw, _)) = decode_stage_text(bytes)
            && let Some(eol) = dominant_eol_from_raw(&raw)
        {
            return eol;
        }
    }
    if let Some(eol) = loaded.attrs.eol.as_deref() {
        if eol.eq_ignore_ascii_case("crlf") {
            return LineEnding::CrLf;
        }
        if eol.eq_ignore_ascii_case("lf") {
            return LineEnding::Lf;
        }
    }
    if let Some(eol) = loaded.config.eol.as_deref() {
        if eol.eq_ignore_ascii_case("crlf") {
            return LineEnding::CrLf;
        }
        if eol.eq_ignore_ascii_case("lf") {
            return LineEnding::Lf;
        }
    }
    match loaded.config.autocrlf.as_deref() {
        Some("input") => LineEnding::Lf,
        Some("true" | "yes" | "on" | "1") => LineEnding::CrLf,
        _ => LineEnding::Lf,
    }
}

fn stage_has_bom(bytes: Option<&Vec<u8>>) -> bool {
    bytes.is_some_and(|bytes| bytes.starts_with(super::read::UTF8_BOM))
}

/// Converts normalized editor text back into worktree bytes, preserving original
/// EOLs for unchanged lines and applying the repository/worktree default EOL to
/// new or modified lines.
pub fn encode_worktree_content(
    original_worktree: Option<&[u8]>,
    content_norm: &str,
    default_eol: LineEnding,
    bom: bool,
) -> Vec<u8> {
    let original_raw = original_worktree.and_then(|bytes| {
        let (_, rest) = strip_utf8_bom(bytes);
        std::str::from_utf8(rest).ok()
    });
    let orig_lines = original_raw.map(split_raw_lines).unwrap_or_default();
    let orig_contents: Vec<String> = orig_lines.iter().map(|l| l.content.clone()).collect();
    let new_norm = normalize_editor_text(content_norm);
    let new_lines = split_normalized_lines(&new_norm);
    let new_contents: Vec<String> = new_lines.iter().map(|l| l.content.clone()).collect();

    let mut mapped_old: Vec<Option<usize>> = vec![None; new_lines.len()];
    if !orig_contents.is_empty() && !new_contents.is_empty() {
        let ops = capture_diff_slices(Algorithm::Myers, &orig_contents, &new_contents);
        for op in ops {
            if let DiffOp::Equal {
                old_index,
                new_index,
                len,
            } = op
            {
                for offset in 0..len {
                    if let Some(slot) = mapped_old.get_mut(new_index + offset) {
                        *slot = Some(old_index + offset);
                    }
                }
            }
        }
    }

    let mut out = Vec::new();
    if bom {
        out.extend_from_slice(super::read::UTF8_BOM);
    }
    for (idx, line) in new_lines.iter().enumerate() {
        out.extend_from_slice(line.content.as_bytes());
        if !line.has_newline {
            continue;
        }
        let eol = mapped_old[idx]
            .and_then(|old_idx| orig_lines.get(old_idx))
            .map(|raw| raw.eol)
            .filter(|eol| *eol != LineEnding::None)
            .unwrap_or(default_eol);
        match eol {
            LineEnding::CrLf => out.extend_from_slice(b"\r\n"),
            LineEnding::Lf | LineEnding::None => out.push(b'\n'),
        }
    }
    out
}

fn choose_new_file_mode(loaded: &LoadedConflict) -> u32 {
    [
        loaded.entry.ours_mode,
        loaded.entry.theirs_mode,
        loaded.entry.base_mode,
    ]
    .into_iter()
    .flatten()
    .find(|mode| matches!(mode, 0o100644 | 0o100755))
    .unwrap_or(0o100644)
}

fn set_temp_permissions(temp: &Path, existing: Option<&Path>, desired_git_mode: u32) -> Result<()> {
    if let Some(existing) = existing {
        let metadata = fs::metadata(existing)?;
        fs::set_permissions(temp, metadata.permissions())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = metadata.permissions().mode() & 0o777;
            fs::set_permissions(temp, fs::Permissions::from_mode(mode))?;
        }
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if desired_git_mode & 0o111 != 0 {
                0o755
            } else {
                0o644
            };
            fs::set_permissions(temp, fs::Permissions::from_mode(mode))?;
        }
        #[cfg(not(unix))]
        {
            let _ = desired_git_mode;
        }
    }
    Ok(())
}

/// Atomically replaces the worktree file after confirming it has not changed.
fn atomic_write_worktree(
    workdir: &Path,
    path: &str,
    expected: &WorktreeFileInfo,
    desired_git_mode: u32,
    bytes: &[u8],
) -> Result<()> {
    let full = resolve_worktree_entry_path(workdir, path)?;
    let current = inspect_worktree(workdir, path)?;
    if current.exists != expected.exists
        || current.kind != expected.kind
        || current.mode != expected.mode
        || current.sha256 != expected.sha256
    {
        return Err(GitError::StaleSnapshot {
            message: "The working tree file changed while saving. Your editor content was preserved; reload the file and try again.".into(),
        });
    }
    if current.is_dir {
        return Err(GitError::InvalidInput {
            message: "The target path is a directory and cannot be overwritten as a file.".into(),
        });
    }
    if current.is_symlink {
        return Err(GitError::InvalidInput {
            message: "The target path is a symbolic link and will not be overwritten as text."
                .into(),
        });
    }
    let parent = full.parent().ok_or_else(|| GitError::InvalidInput {
        message: "invalid target path".into(),
    })?;
    let canonical_root = fs::canonicalize(workdir)?;
    if !parent.exists() {
        fs::create_dir_all(parent)?;
    }
    let canonical_parent = fs::canonicalize(parent)?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err(GitError::InvalidInput {
            message: "refusing to write outside the repository working tree".into(),
        });
    }
    let temp = parent.join(format!(".tine-conflict-{}", Uuid::new_v4().simple()));
    let result = (|| -> Result<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        let existing = if current.is_regular_file {
            Some(full.as_path())
        } else {
            None
        };
        set_temp_permissions(&temp, existing, desired_git_mode)?;
        // Re-check immediately before rename so an external edit cannot be silently overwritten.
        let latest = inspect_worktree(workdir, path)?;
        if latest.exists != expected.exists
            || latest.kind != expected.kind
            || latest.mode != expected.mode
            || latest.sha256 != expected.sha256
        {
            return Err(GitError::StaleSnapshot {
                message: "The working tree file changed while saving. Your editor content was preserved; reload the file and try again.".into(),
            });
        }
        if let Err(err) = fs::rename(&temp, &full) {
            return Err(GitError::Io(err));
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn current_snapshot_after_worktree_change(
    loaded: &LoadedConflict,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
) -> Result<(ConflictSnapshot, WorktreeFileInfo)> {
    let info = inspect_worktree(workdir, &loaded.entry.path)?;
    let snapshot = build_snapshot(handle, workdir, git_dir, &loaded.entry, &info)?;
    Ok((snapshot, info))
}

fn result_with_stage_error(
    resolved: bool,
    snapshot: ConflictSnapshot,
    err: GitError,
    saved_worktree: bool,
) -> ResolveConflictResult {
    let notice = if saved_worktree {
        Some(format!(
            "The file was written to the working tree, but Git could not stage it: {}. Your content is preserved; fix the staging problem and save/mark resolved again.",
            err.to_serializable().message
        ))
    } else {
        Some(format!(
            "The working tree was updated, but Git could not stage the resolution: {}",
            err.to_serializable().message
        ))
    };
    ResolveConflictResult {
        resolved,
        snapshot,
        stage_error: Some(err.to_serializable()),
        notice,
    }
}

fn stage_error_serializable(err: GitError) -> SerializableError {
    err.to_serializable()
}

pub async fn save_conflict_result(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    request: &SaveConflictRequest,
) -> Result<SaveConflictResult> {
    validate_conflict_path(&request.path)?;
    let loaded = load_for_write(
        runner,
        handle,
        workdir,
        git_dir,
        &request.path,
        &request.snapshot_id,
    )
    .await?;
    if !loaded.file.can_text_merge {
        return Err(GitError::InvalidInput {
            message: loaded.file.unsupported_reason.clone().unwrap_or_else(|| {
                "This conflict does not support saving manually edited text.".into()
            }),
        });
    }
    let mut content = normalize_editor_text(&request.content);
    let mut content_bom = false;
    if let Some(rest) = content.strip_prefix('\u{feff}') {
        content = rest.to_string();
        content_bom = true;
    }
    if request.mark_resolved {
        let count = count_conflict_marker_blocks(&content, loaded.marker_size);
        if count > 0 && !request.confirm_unresolved {
            return Err(GitError::UnresolvedConflicts {
                message: format!(
                    "The result still contains {count} unresolved conflict marker block(s). Resolve them first, or confirm that you want to mark the file resolved anyway."
                ),
            });
        }
    }

    let original = loaded.worktree_bytes.as_deref();
    let default_eol = default_worktree_eol(&loaded);
    let bom = if original.is_some() {
        loaded.file.bom
    } else {
        content_bom
            || stage_has_bom(loaded.base_bytes.as_ref())
            || stage_has_bom(loaded.ours_bytes.as_ref())
            || stage_has_bom(loaded.theirs_bytes.as_ref())
    } || content_bom;
    let bytes = encode_worktree_content(original, &content, default_eol, bom);
    let desired_mode = choose_new_file_mode(&loaded);
    let expected_info = loaded.file.worktree.clone();
    let workdir_owned = workdir.to_path_buf();
    let path_owned = request.path.clone();
    tokio::task::spawn_blocking(move || {
        atomic_write_worktree(
            &workdir_owned,
            &path_owned,
            &expected_info,
            desired_mode,
            &bytes,
        )
    })
    .await
    .map_err(|err| GitError::Internal(format!("file write task failed: {err}")))??;

    let (new_snapshot, _new_info) =
        current_snapshot_after_worktree_change(&loaded, handle, workdir, git_dir)?;

    if !request.mark_resolved {
        return Ok(SaveConflictResult {
            saved: true,
            resolved: false,
            snapshot: new_snapshot,
            stage_error: None,
            notice: Some("Saved to the working tree. The conflict remains unresolved.".into()),
        });
    }

    let add_result = runner
        .run_write(
            workdir,
            &["--literal-pathspecs", "add", "--", &request.path],
            None,
        )
        .await;
    match add_result {
        Ok(_) => {
            let final_info = inspect_worktree(workdir, &request.path)?;
            let final_snapshot =
                build_snapshot(handle, workdir, git_dir, &loaded.entry, &final_info)
                    .unwrap_or(new_snapshot);
            Ok(SaveConflictResult {
                saved: true,
                resolved: true,
                snapshot: final_snapshot,
                stage_error: None,
                notice: Some("Saved and marked resolved.".into()),
            })
        }
        Err(err) => {
            let serializable = stage_error_serializable(err);
            Ok(SaveConflictResult {
                saved: true,
                resolved: false,
                snapshot: new_snapshot,
                stage_error: Some(serializable.clone()),
                notice: Some(format!(
                    "The file was saved to the working tree, but staging failed: {}. Your resolved content is preserved; fix the staging problem and try Save & Mark Resolved again.",
                    serializable.message
                )),
            })
        }
    }
}

pub async fn resolve_conflict_current(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    snapshot_id: &str,
    confirm_unresolved: bool,
) -> Result<ResolveConflictResult> {
    let loaded = load_for_write(runner, handle, workdir, git_dir, path, snapshot_id).await?;
    if !loaded.file.worktree.is_regular_file {
        return Err(GitError::InvalidInput {
            message: "Only a regular file can be staged here. Confirm deletion separately.".into(),
        });
    }
    if !confirm_unresolved {
        require_complete_marker_scan(&loaded.file.worktree)?;
        let markers = if loaded.file.worktree.is_regular_file
            && let Some(bytes) = loaded.worktree_bytes.as_ref()
            && let Ok((raw, _)) = decode_stage_text(bytes)
        {
            count_conflict_marker_blocks(&raw, loaded.marker_size)
        } else {
            0
        };
        if markers > 0 {
            return Err(GitError::UnresolvedConflicts {
                message: format!(
                    "The working tree file still contains {markers} unresolved conflict marker block(s). Resolve them first, or confirm marking the file resolved anyway."
                ),
            });
        }
    }
    let snapshot = loaded.file.snapshot.clone();
    let add_result = runner
        .run_write(
            workdir,
            &["--literal-pathspecs", "add", "-A", "--", path],
            None,
        )
        .await;
    match add_result {
        Ok(_) => Ok(ResolveConflictResult {
            resolved: true,
            snapshot,
            stage_error: None,
            notice: Some("Marked resolved.".into()),
        }),
        Err(err) => {
            let result = result_with_stage_error(false, snapshot, err, false);
            Ok(result)
        }
    }
}

pub async fn resolve_conflict_with_side(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    snapshot_id: &str,
    side: ConflictSide,
) -> Result<ResolveConflictResult> {
    let loaded = load_for_write(runner, handle, workdir, git_dir, path, snapshot_id).await?;
    let present = match side {
        ConflictSide::Ours => loaded.entry.ours_oid.is_some(),
        ConflictSide::Theirs => loaded.entry.theirs_oid.is_some(),
    };
    if !present {
        let label = match side {
            ConflictSide::Ours => "Ours (stage 2)",
            ConflictSide::Theirs => "Theirs (stage 3)",
        };
        return Err(GitError::InvalidInput {
            message: format!(
                "{label} does not exist for this conflict (that side deleted the file). Use Delete File to resolve it."
            ),
        });
    }
    let flag = match side {
        ConflictSide::Ours => "--ours",
        ConflictSide::Theirs => "--theirs",
    };
    runner
        .run_write(
            workdir,
            &["--literal-pathspecs", "checkout", flag, "--", path],
            None,
        )
        .await?;
    let (snapshot, _) = current_snapshot_after_worktree_change(&loaded, handle, workdir, git_dir)?;
    let add_result = runner
        .run_write(
            workdir,
            &["--literal-pathspecs", "add", "-A", "--", path],
            None,
        )
        .await;
    match add_result {
        Ok(_) => Ok(ResolveConflictResult {
            resolved: true,
            snapshot,
            stage_error: None,
            notice: Some("Resolved using the selected version.".into()),
        }),
        Err(err) => Ok(result_with_stage_error(false, snapshot, err, true)),
    }
}

pub async fn resolve_conflict_as_deleted(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    snapshot_id: &str,
) -> Result<ResolveConflictResult> {
    let loaded = load_for_write(runner, handle, workdir, git_dir, path, snapshot_id).await?;
    let snapshot = loaded.file.snapshot.clone();
    runner
        .run_write(
            workdir,
            &[
                "--literal-pathspecs",
                "rm",
                "-f",
                "--ignore-unmatch",
                "--",
                path,
            ],
            None,
        )
        .await?;
    Ok(ResolveConflictResult {
        resolved: true,
        snapshot,
        stage_error: None,
        notice: Some("Deleted the file and marked the conflict resolved.".into()),
    })
}

fn require_complete_marker_scan(info: &WorktreeFileInfo) -> Result<()> {
    if info
        .size
        .is_some_and(|n| n > MAX_CONFLICT_MERGE_BYTES as u64)
    {
        return Err(GitError::UnresolvedConflicts {
            message: "This file exceeds the text scan limit. Review the entire file externally and confirm that all conflicts are resolved.".into(),
        });
    }
    Ok(())
}

/// Prevents generic staging commands from silently staging conflict markers.
pub async fn ensure_no_unresolved_marker_blocks(
    runner: &GitCommandRunner,
    workdir: &Path,
    path: &str,
) -> Result<()> {
    validate_conflict_path(path)?;
    let status = get_status(runner, workdir).await?;
    if find_conflict_entry(&status, path).is_none() {
        return Ok(());
    }
    let attrs = probe_attributes(runner, workdir, path).await?;
    let config = probe_config(runner, workdir).await?;
    let marker_size = attrs
        .marker_size
        .or(config.conflict_marker_size)
        .unwrap_or(DEFAULT_CONFLICT_MARKER_SIZE);
    let info = inspect_worktree(workdir, path)?;
    require_complete_marker_scan(&info)?;
    if !info.is_regular_file {
        return Err(GitError::UnresolvedConflicts {
            message: "Use the conflict editor to resolve a missing or special file.".into(),
        });
    }
    let bytes = read_worktree_bytes(workdir, path)?;
    let Some(bytes) = bytes else {
        return Ok(());
    };
    if bytes.len() > MAX_CONFLICT_MERGE_BYTES || super::types::is_binary_bytes(&bytes) {
        return Ok(());
    }
    let (_, rest) = strip_utf8_bom(&bytes);
    let Ok(text) = std::str::from_utf8(rest) else {
        return Ok(());
    };
    let count = count_conflict_marker_blocks(text, marker_size);
    if count > 0 {
        return Err(GitError::UnresolvedConflicts {
            message: format!(
                "This conflicted file still contains {count} unresolved conflict marker block(s). Open the conflict editor instead of staging it directly."
            ),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_crlf_and_preserves_mixed_eol_for_unchanged_lines() {
        let original = b"one\r\ntwo\nthree\r\n";
        let encoded =
            encode_worktree_content(Some(original), "one\ntwo\nTHREE\n", LineEnding::Lf, false);
        assert_eq!(encoded, b"one\r\ntwo\nTHREE\n");
        let encoded_default_crlf =
            encode_worktree_content(Some(original), "one\ntwo\nTHREE\n", LineEnding::CrLf, false);
        assert_eq!(encoded_default_crlf, b"one\r\ntwo\nTHREE\r\n");
    }

    #[test]
    fn encodes_bom_no_final_newline_and_new_file_defaults() {
        let encoded = encode_worktree_content(None, "a\nb", LineEnding::CrLf, true);
        assert_eq!(encoded, b"\xEF\xBB\xBFa\r\nb");
        let original_without_final = b"a\r\nb";
        let unchanged = encode_worktree_content(
            Some(original_without_final),
            "a\nb",
            LineEnding::CrLf,
            false,
        );
        assert_eq!(unchanged, b"a\r\nb");
        let added_newline = encode_worktree_content(
            Some(original_without_final),
            "a\nb\n",
            LineEnding::CrLf,
            false,
        );
        assert_eq!(added_newline, b"a\r\nb\r\n");
    }
}
