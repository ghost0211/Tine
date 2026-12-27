use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::cli::GitCommandRunner;
use crate::cli::proxy::ProxyConfigResolution;
use crate::error::Result;
use crate::lfs::attributes::{
    check_attrs_batch, inspect_root_gitattributes, validate_safe_repo_file,
};
use crate::lfs::capability::run_git_lfs_raw;
use crate::lfs::network::{describe_lfs_proxy_info, resolve_lfs_endpoint};
use crate::lfs::pointer::{
    inspect_pointer_file, local_object_cache_size, parse_pointer_bytes, parse_pointer_text,
};
use crate::lfs::types::{
    LfsConflictMeta, LfsConflictStageMeta, LfsDiffMetadata, LfsEffectiveAttribute, LfsEnvironment,
    LfsFileDetail, LfsFileEntry, LfsFileStatus, LfsFilesSummary, LfsLayerState, LfsPointer,
    LfsPointerStatus, MAX_LFS_POINTER_SNIFF_BYTES,
};
use crate::parse::status_v2::parse_status_v2_z;
use crate::read::GixRepoHandle;
use crate::types::{ConflictEntry, DiffLineKind, FileChangeKind, FileDiff, StatusSummary};

const LFS_LIST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Deserialize)]
struct RawLsFilesJson {
    #[serde(default)]
    files: Option<Vec<RawLsFileRecord>>,
}

#[derive(Debug, Deserialize)]
struct RawLsFileRecord {
    name: String,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    checkout: bool,
    #[serde(default)]
    downloaded: bool,
    #[serde(default)]
    oid_type: Option<String>,
    #[serde(default)]
    oid: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawStatusJson {
    #[serde(default)]
    files: Option<BTreeMap<String, RawStatusFile>>,
}

#[derive(Debug, Deserialize)]
struct RawStatusFile {
    #[serde(default)]
    status: String,
}

#[derive(Debug, Clone)]
struct DiscoveredRecord {
    path: String,
    oid: Option<String>,
    oid_type: Option<String>,
    size: Option<u64>,
    pointer_size: Option<u64>,
    cli_downloaded: Option<bool>,
    cli_checkout: bool,
    invalid_pointer: bool,
}

/// Parses human-readable size strings emitted by `git lfs ls-files --size` (e.g. `1.5 MB`, `12 B`).
fn parse_human_size(text: &str) -> Option<u64> {
    let mut parts = text.split_whitespace();
    let num_str = parts.next()?;
    let unit = parts.next()?.to_ascii_uppercase();
    let num = num_str.parse::<f64>().ok()?;
    let mult: f64 = match unit.as_str() {
        "B" => 1.0,
        "KB" => 1_000.0,
        "KIB" => 1024.0,
        "MB" => 1_000_000.0,
        "MIB" => 1024.0 * 1024.0,
        "GB" => 1_000_000_000.0,
        "GIB" => 1024.0 * 1024.0 * 1024.0,
        "TB" => 1_000_000_000_000.0,
        "TIB" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    Some((num * mult).round() as u64)
}

/// Parses `git lfs ls-files --long --size` output as a fallback when `--json` is unavailable.
pub fn parse_ls_files_long_size(raw: &str) -> Vec<(String, String, bool, Option<u64>)> {
    let mut records = Vec::new();
    for line in raw.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        // Format: `<64-hex-oid> <*|-> <path> [(<size unit>)]`
        let Some((oid, rest)) = line.split_once(' ') else {
            continue;
        };
        if oid.len() < 10 || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let Some((flag, tail)) = rest.split_once(' ') else {
            continue;
        };
        let checked_out = flag == "*";
        let (path, size) = if let Some(open) = tail.rfind(" (")
            && let Some(inner) = tail[open + 2..].strip_suffix(')')
            && let Some(parsed) = parse_human_size(inner)
        {
            (tail[..open].to_string(), Some(parsed))
        } else {
            (tail.to_string(), None)
        };
        if !path.is_empty() {
            records.push((path, oid.to_ascii_lowercase(), checked_out, size));
        }
    }
    records
}

async fn scan_index_for_lfs_pointers(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
) -> Vec<DiscoveredRecord> {
    let Ok(out) = runner
        .run_read(repo_path, &["ls-files", "--stage", "-z"])
        .await
    else {
        return Vec::new();
    };
    let mut records = Vec::new();
    let repo = handle.open_local();
    for rec in out.stdout.split(|b| *b == 0) {
        if rec.is_empty() {
            continue;
        }
        let Some(tab) = rec.iter().position(|b| *b == b'\t') else {
            continue;
        };
        let (meta, raw_path) = (&rec[..tab], &rec[tab + 1..]);
        let meta_s = String::from_utf8_lossy(meta);
        let mut parts = meta_s.split_whitespace();
        let (Some(mode), Some(oid_hex), Some(stage)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        if stage != "0" || (mode != "100644" && mode != "100755") {
            continue;
        }
        let Ok(oid) = gix::hash::ObjectId::from_hex(oid_hex.as_bytes()) else {
            continue;
        };
        let Ok(header) = repo.find_header(oid) else {
            continue;
        };
        if header.kind() != gix::objs::Kind::Blob
            || header.size() > MAX_LFS_POINTER_SNIFF_BYTES as u64
        {
            continue;
        }
        let Ok(blob) = repo.find_blob(oid) else {
            continue;
        };
        let parsed = parse_pointer_bytes(&blob.data);
        match parsed.status {
            LfsPointerStatus::Valid => {
                if let Some(ptr) = parsed.pointer {
                    records.push(DiscoveredRecord {
                        path: String::from_utf8_lossy(raw_path).into_owned(),
                        oid: Some(ptr.oid),
                        oid_type: Some(ptr.oid_type),
                        size: Some(ptr.size),
                        pointer_size: Some(header.size()),
                        cli_downloaded: None,
                        cli_checkout: false,
                        invalid_pointer: false,
                    });
                }
            }
            LfsPointerStatus::CorruptOrNonStandard => {
                records.push(DiscoveredRecord {
                    path: String::from_utf8_lossy(raw_path).into_owned(),
                    oid: None,
                    oid_type: None,
                    size: None,
                    pointer_size: Some(header.size()),
                    cli_downloaded: None,
                    cli_checkout: false,
                    invalid_pointer: true,
                });
            }
            LfsPointerStatus::NotAPointer | LfsPointerStatus::TooLargeToConfirm => {}
        }
    }
    records
}

async fn load_cli_records(
    runner: &GitCommandRunner,
    repo_path: &Path,
    env: &LfsEnvironment,
) -> Option<(Vec<DiscoveredRecord>, bool, Vec<String>)> {
    if !env.installed {
        return None;
    }
    let mut warnings = Vec::new();
    // Try `git lfs ls-files --json` first (supported by 3.0+ including 3.4.1 even though omitted in --help).
    if let Ok((Some(0), stdout, _)) =
        run_git_lfs_raw(runner, repo_path, &["ls-files", "--json"], LFS_LIST_TIMEOUT).await
        && let Ok(parsed) = serde_json::from_slice::<RawLsFilesJson>(&stdout)
    {
        let list = parsed
            .files
            .unwrap_or_default()
            .into_iter()
            .map(|r| DiscoveredRecord {
                path: r.name,
                oid: r.oid,
                oid_type: r.oid_type.or_else(|| Some("sha256".into())),
                size: r.size,
                pointer_size: None,
                cli_downloaded: Some(r.downloaded),
                cli_checkout: r.checkout,
                invalid_pointer: false,
            })
            .collect();
        return Some((list, true, warnings));
    }

    // Fallback for older Git LFS versions without `--json`
    match run_git_lfs_raw(
        runner,
        repo_path,
        &["ls-files", "--long", "--size"],
        LFS_LIST_TIMEOUT,
    )
    .await
    {
        Ok((Some(0), stdout, _)) => {
            let text = String::from_utf8_lossy(&stdout);
            let list = parse_ls_files_long_size(&text)
                .into_iter()
                .map(|(path, oid, checked_out, size)| DiscoveredRecord {
                    path,
                    oid: Some(oid),
                    oid_type: Some("sha256".into()),
                    size,
                    pointer_size: None,
                    cli_downloaded: None,
                    cli_checkout: checked_out,
                    invalid_pointer: false,
                })
                .collect();
            Some((list, false, warnings))
        }
        Ok((code, _, stderr)) => {
            warnings.push(format!(
                "`git lfs ls-files` exited with {code:?}: {}; falling back to index pointer scan.",
                stderr.trim()
            ));
            None
        }
        Err(err) => {
            warnings.push(format!(
                "`git lfs ls-files` failed ({err}); falling back to index pointer scan."
            ));
            None
        }
    }
}

/// Computes the LFS file list and per-file states without reading large binaries into memory
/// or spawning per-file subprocesses.
pub async fn list_lfs_files(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
    workdir: Option<&Path>,
    _common_dir: &Path,
    env: &LfsEnvironment,
) -> Result<LfsFilesSummary> {
    let mut warnings = Vec::new();
    let media_dir = env.local_media_dir.as_deref().map(Path::new);

    let (records, used_json_output, used_fallback_scan) = if env.is_unborn {
        if env.installed {
            (Vec::new(), false, false)
        } else {
            (
                scan_index_for_lfs_pointers(runner, handle, repo_path).await,
                false,
                true,
            )
        }
    } else if let Some((recs, used_json, ws)) = load_cli_records(runner, repo_path, env).await {
        warnings.extend(ws);
        (recs, used_json, false)
    } else {
        (
            scan_index_for_lfs_pointers(runner, handle, repo_path).await,
            false,
            true,
        )
    };

    let mut by_path: BTreeMap<String, DiscoveredRecord> = BTreeMap::new();
    for rec in records {
        by_path.insert(rec.path.clone(), rec);
    }

    // Merge staged/unstaged/untracked state from a single git status call.
    let status = if let Some(wd) = workdir {
        match runner
            .run_read(
                wd,
                &["status", "--porcelain=v2", "--no-renames", "-z", "-uall"],
            )
            .await
        {
            Ok(out) => parse_status_v2_z(&out.stdout),
            Err(_) => StatusSummary::default(),
        }
    } else {
        StatusSummary::default()
    };

    let staged_map: BTreeMap<&str, FileChangeKind> = status
        .staged
        .iter()
        .map(|e| (e.path.as_str(), e.index_status))
        .collect();
    let unstaged_map: BTreeMap<&str, FileChangeKind> = status
        .unstaged
        .iter()
        .map(|e| (e.path.as_str(), e.worktree_status))
        .collect();
    let untracked_set: BTreeSet<&str> = status.untracked.iter().map(|e| e.path.as_str()).collect();
    let conflict_set: BTreeSet<&str> = status.conflicted.iter().map(|e| e.path.as_str()).collect();

    // Also pick up `git lfs status --json` entries (catches newly staged LFS files not yet in HEAD).
    if env.installed
        && workdir.is_some()
        && let Ok((Some(0), stdout, _)) =
            run_git_lfs_raw(runner, repo_path, &["status", "--json"], LFS_LIST_TIMEOUT).await
        && let Ok(parsed) = serde_json::from_slice::<RawStatusJson>(&stdout)
    {
        for (path, info) in parsed.files.unwrap_or_default() {
            by_path
                .entry(path.clone())
                .or_insert_with(|| DiscoveredRecord {
                    path,
                    oid: None,
                    oid_type: Some("sha256".into()),
                    size: None,
                    pointer_size: None,
                    cli_downloaded: None,
                    cli_checkout: false,
                    invalid_pointer: info.status == "invalid",
                });
        }
    }

    // Batch check index pointers for newly staged entries missing OID/size
    let missing_oid_paths: Vec<String> = by_path
        .values()
        .filter(|r| r.oid.is_none() && staged_map.contains_key(r.path.as_str()))
        .map(|r| r.path.clone())
        .collect();
    if !missing_oid_paths.is_empty() && workdir.is_some() {
        let mut args = vec!["--literal-pathspecs", "ls-files", "--stage", "-z", "--"];
        for p in &missing_oid_paths {
            args.push(p.as_str());
        }
        if let Ok(out) = runner.run_read(repo_path, &args).await {
            let repo = handle.open_local();
            for rec in out.stdout.split(|b| *b == 0) {
                if let Some(tab) = rec.iter().position(|b| *b == b'\t') {
                    let (meta, raw_p) = (&rec[..tab], &rec[tab + 1..]);
                    let path = String::from_utf8_lossy(raw_p).into_owned();
                    let meta_s = String::from_utf8_lossy(meta);
                    let mut parts = meta_s.split_whitespace();
                    let (_mode, oid_hex, stage) = (parts.next(), parts.next(), parts.next());
                    if stage == Some("0")
                        && let Some(oid_hex) = oid_hex
                        && let Ok(oid) = gix::hash::ObjectId::from_hex(oid_hex.as_bytes())
                        && let Ok(hdr) = repo.find_header(oid)
                        && hdr.kind() == gix::objs::Kind::Blob
                        && hdr.size() <= MAX_LFS_POINTER_SNIFF_BYTES as u64
                        && let Ok(blob) = repo.find_blob(oid)
                        && let Some(entry) = by_path.get_mut(&path)
                    {
                        let parsed = parse_pointer_bytes(&blob.data);
                        entry.pointer_size = Some(hdr.size());
                        match parsed.status {
                            LfsPointerStatus::Valid => {
                                if let Some(ptr) = parsed.pointer {
                                    entry.oid = Some(ptr.oid);
                                    entry.oid_type = Some(ptr.oid_type);
                                    entry.size = Some(ptr.size);
                                }
                            }
                            LfsPointerStatus::CorruptOrNonStandard => {
                                entry.invalid_pointer = true;
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }

    // Batch check any conflicted entries to see if they use filter=lfs.
    if !status.conflicted.is_empty()
        && let Some(wd) = workdir
    {
        let c_paths: Vec<String> = status.conflicted.iter().map(|c| c.path.clone()).collect();
        if let Ok(attrs) = check_attrs_batch(runner, wd, &c_paths, &["filter"]).await {
            for c_path in c_paths {
                if attrs
                    .get(&c_path)
                    .and_then(|m| m.get("filter"))
                    .is_some_and(|v| v == "lfs")
                {
                    by_path.entry(c_path.clone()).or_insert(DiscoveredRecord {
                        path: c_path,
                        oid: None,
                        oid_type: Some("sha256".into()),
                        size: None,
                        pointer_size: None,
                        cli_downloaded: None,
                        cli_checkout: false,
                        invalid_pointer: false,
                    });
                }
            }
        }
    }

    // Include untracked files that match filter=lfs when repo uses LFS rules (single batch call).
    if env.has_track_rules
        && !status.untracked.is_empty()
        && status.untracked.len() <= 500
        && let Some(wd) = workdir
    {
        let u_paths: Vec<String> = status.untracked.iter().map(|u| u.path.clone()).collect();
        if let Ok(attrs) = check_attrs_batch(runner, wd, &u_paths, &["filter"]).await {
            for u_path in u_paths {
                if attrs
                    .get(&u_path)
                    .and_then(|m| m.get("filter"))
                    .is_some_and(|v| v == "lfs")
                {
                    by_path.entry(u_path.clone()).or_insert(DiscoveredRecord {
                        path: u_path,
                        oid: None,
                        oid_type: Some("sha256".into()),
                        size: None,
                        pointer_size: None,
                        cli_downloaded: None,
                        cli_checkout: false,
                        invalid_pointer: false,
                    });
                }
            }
        }
    }

    let mut files = Vec::with_capacity(by_path.len());
    let mut checked_out_count = 0usize;
    let mut pointer_only_count = 0usize;
    let mut missing_cache_count = 0usize;
    let mut modified_count = 0usize;
    let mut deleted_count = 0usize;
    let mut invalid_count = 0usize;

    for rec in by_path.into_values() {
        let is_conflicted = conflict_set.contains(rec.path.as_str());
        let is_untracked = untracked_set.contains(rec.path.as_str());
        let is_staged_new = staged_map
            .get(rec.path.as_str())
            .is_some_and(|k| matches!(k, FileChangeKind::Added));
        let wt_change = unstaged_map.get(rec.path.as_str()).copied();

        let (
            worktree_exists,
            worktree_size,
            worktree_is_pointer,
            worktree_invalid_ptr,
            worktree_ptr_oid,
        ) = if let Some(wd) = workdir {
            match validate_safe_repo_file(wd, &rec.path) {
                Ok(full_path) => match fs::symlink_metadata(&full_path) {
                    Ok(meta) if meta.file_type().is_file() => {
                        match inspect_pointer_file(&full_path) {
                            Ok((len, parsed)) => match parsed.status {
                                LfsPointerStatus::Valid => {
                                    let p_oid = parsed.pointer.map(|p| p.oid);
                                    (true, Some(len), true, false, p_oid)
                                }
                                LfsPointerStatus::CorruptOrNonStandard
                                | LfsPointerStatus::TooLargeToConfirm => {
                                    (true, Some(len), true, true, None)
                                }
                                LfsPointerStatus::NotAPointer => {
                                    (true, Some(len), false, false, None)
                                }
                            },
                            Err(_) => (true, Some(meta.len()), false, false, None),
                        }
                    }
                    Ok(_) => (true, None, false, false, None),
                    Err(_) => (false, None, false, false, None),
                },
                Err(_) => (false, None, false, false, None),
            }
        } else {
            (false, None, false, false, None)
        };

        let is_deleted = workdir.is_some()
            && !is_untracked
            && (!worktree_exists || wt_change == Some(FileChangeKind::Deleted));

        // Verify local cache existence directly via metadata — never hash or read objects.
        let downloaded = match (media_dir, rec.oid_type.as_deref(), rec.oid.as_deref()) {
            (Some(dir), Some(oid_type), Some(oid)) => {
                Some(local_object_cache_size(dir, oid_type, oid).is_some())
            }
            _ => rec.cli_downloaded,
        };

        let ptr_matches_expected = match (&worktree_ptr_oid, &rec.oid) {
            (Some(wt_oid), Some(exp_oid)) => wt_oid == exp_oid,
            _ => false,
        };

        let is_modified = !is_deleted
            && !is_untracked
            && !is_conflicted
            && (wt_change == Some(FileChangeKind::Modified)
                || (worktree_is_pointer
                    && !worktree_invalid_ptr
                    && rec.oid.is_some()
                    && !ptr_matches_expected)
                || (!worktree_is_pointer
                    && rec.size.is_some()
                    && worktree_size.is_some()
                    && !rec.cli_checkout
                    && worktree_size != rec.size));

        let has_invalid_pointer = rec.invalid_pointer || worktree_invalid_ptr;
        let checked_out = workdir.is_some()
            && worktree_exists
            && !worktree_is_pointer
            && !is_deleted
            && !has_invalid_pointer;

        let (file_status, status_reason) = if is_conflicted {
            (
                LfsFileStatus::Conflicted,
                Some("Unresolved merge conflict.".into()),
            )
        } else if has_invalid_pointer {
            invalid_count += 1;
            (
                LfsFileStatus::InvalidPointer,
                Some("Invalid or non-standard Git LFS pointer.".into()),
            )
        } else if is_untracked {
            (
                LfsFileStatus::UntrackedNew,
                Some("Untracked file matching an LFS rule; not yet staged.".into()),
            )
        } else if is_deleted {
            deleted_count += 1;
            (
                LfsFileStatus::Deleted,
                Some(
                    "Deleted in the working tree. Checkout will not restore it automatically."
                        .into(),
                ),
            )
        } else if is_modified {
            modified_count += 1;
            (
                LfsFileStatus::Modified,
                Some("Modified in the working tree; protected from automatic overwrite.".into()),
            )
        } else if is_staged_new {
            (
                LfsFileStatus::StagedNew,
                Some("Newly staged Git LFS file (not yet committed).".into()),
            )
        } else if workdir.is_none() {
            if downloaded == Some(true) {
                (
                    LfsFileStatus::PointerOnly,
                    Some("Bare repository (cached locally).".into()),
                )
            } else {
                missing_cache_count += 1;
                (
                    LfsFileStatus::MissingObject,
                    Some("Bare repository (object not cached locally).".into()),
                )
            }
        } else if worktree_is_pointer {
            if downloaded == Some(true) {
                pointer_only_count += 1;
                (
                    LfsFileStatus::PointerOnly,
                    Some("Working tree has pointer; object is available in local cache.".into()),
                )
            } else {
                missing_cache_count += 1;
                (
                    LfsFileStatus::MissingObject,
                    Some("Working tree has pointer and object is missing from local cache.".into()),
                )
            }
        } else if checked_out {
            checked_out_count += 1;
            if downloaded == Some(false) {
                missing_cache_count += 1;
                (
                    LfsFileStatus::CheckedOut,
                    Some("Working tree file is checked out, though the object is absent from the local cache.".into()),
                )
            } else {
                (LfsFileStatus::CheckedOut, None)
            }
        } else {
            (
                LfsFileStatus::Unknown,
                Some("Unable to reliably confirm LFS file status.".into()),
            )
        };

        let (can_fetch, fetch_disabled_reason) = if !env.installed {
            (false, Some("Git LFS is not installed.".into()))
        } else if is_untracked {
            (
                false,
                Some("Untracked file is not committed to a remote.".into()),
            )
        } else if rec.oid.is_none() {
            (false, Some("No valid LFS object OID available.".into()))
        } else {
            (true, None)
        };

        let (can_checkout, checkout_disabled_reason) = if workdir.is_none() {
            (false, Some("Bare repository has no working tree.".into()))
        } else if !env.installed {
            (false, Some("Git LFS is not installed.".into()))
        } else if is_conflicted {
            (false, Some("Resolve the merge conflict first.".into()))
        } else if is_deleted {
            (
                false,
                Some(
                    "File was deleted in the working tree; Tine will not silently restore it."
                        .into(),
                ),
            )
        } else if is_modified {
            (
                false,
                Some("File has local modifications; Tine will not overwrite it.".into()),
            )
        } else if has_invalid_pointer {
            (false, Some("Pointer is invalid or non-standard.".into()))
        } else if is_untracked {
            (
                false,
                Some("Untracked file has no recorded pointer.".into()),
            )
        } else if !worktree_is_pointer {
            (
                false,
                Some("Working tree already contains file content (not a pointer).".into()),
            )
        } else {
            (true, None)
        };

        files.push(LfsFileEntry {
            path: rec.path,
            oid: rec.oid,
            oid_type: rec.oid_type,
            size: rec.size,
            pointer_size: rec.pointer_size,
            downloaded,
            checked_out,
            worktree_is_pointer,
            worktree_exists,
            worktree_size,
            is_modified,
            is_deleted,
            is_staged_new,
            is_untracked,
            is_conflicted,
            has_invalid_pointer,
            status: file_status,
            status_reason,
            can_fetch,
            fetch_disabled_reason,
            can_checkout,
            checkout_disabled_reason,
        });
    }

    let total_count = files.len();
    Ok(LfsFilesSummary {
        files,
        total_count,
        checked_out_count,
        pointer_only_count,
        missing_cache_count,
        modified_count,
        deleted_count,
        invalid_count,
        used_json_output,
        used_fallback_scan,
        warnings,
    })
}

fn read_commit_layer(
    handle: &GixRepoHandle,
    head_oid: Option<&str>,
    path: &str,
) -> (LfsLayerState, Option<LfsPointer>) {
    let Some(oid_str) = head_oid else {
        return (
            LfsLayerState {
                kind: "missing".into(),
                oid: None,
                size: None,
                pointer_status: None,
                note: Some("Repository has no commits yet (unborn HEAD).".into()),
            },
            None,
        );
    };
    let Ok(oid) = gix::hash::ObjectId::from_hex(oid_str.as_bytes()) else {
        return (
            LfsLayerState {
                kind: "unknown".into(),
                oid: None,
                size: None,
                pointer_status: None,
                note: Some("HEAD commit could not be parsed.".into()),
            },
            None,
        );
    };
    let repo = handle.open_local();
    let Ok(commit) = repo.find_commit(oid) else {
        return (
            LfsLayerState {
                kind: "unknown".into(),
                oid: None,
                size: None,
                pointer_status: None,
                note: None,
            },
            None,
        );
    };
    let Ok(tree) = commit.tree() else {
        return (
            LfsLayerState {
                kind: "unknown".into(),
                oid: None,
                size: None,
                pointer_status: None,
                note: None,
            },
            None,
        );
    };
    let Ok(Some(entry)) = tree.lookup_entry_by_path(Path::new(path)) else {
        return (
            LfsLayerState {
                kind: "missing".into(),
                oid: None,
                size: None,
                pointer_status: None,
                note: Some("Not present in HEAD.".into()),
            },
            None,
        );
    };
    let blob_oid = entry.object_id();
    let Ok(hdr) = repo.find_header(blob_oid) else {
        return (
            LfsLayerState {
                kind: "unknown".into(),
                oid: Some(blob_oid.to_hex().to_string()),
                size: None,
                pointer_status: None,
                note: None,
            },
            None,
        );
    };
    if hdr.size() > MAX_LFS_POINTER_SNIFF_BYTES as u64 {
        return (
            LfsLayerState {
                kind: "file".into(),
                oid: Some(blob_oid.to_hex().to_string()),
                size: Some(hdr.size()),
                pointer_status: Some(LfsPointerStatus::NotAPointer),
                note: Some("Stored directly in Git (not an LFS pointer).".into()),
            },
            None,
        );
    }
    if let Ok(blob) = repo.find_blob(blob_oid) {
        let parsed = parse_pointer_bytes(&blob.data);
        return match parsed.status {
            LfsPointerStatus::Valid => {
                let ptr = parsed.pointer;
                (
                    LfsLayerState {
                        kind: "pointer".into(),
                        oid: ptr.as_ref().map(|p| p.oid.clone()),
                        size: ptr.as_ref().map(|p| p.size),
                        pointer_status: Some(LfsPointerStatus::Valid),
                        note: None,
                    },
                    ptr,
                )
            }
            LfsPointerStatus::CorruptOrNonStandard | LfsPointerStatus::TooLargeToConfirm => (
                LfsLayerState {
                    kind: "invalidPointer".into(),
                    oid: None,
                    size: Some(hdr.size()),
                    pointer_status: Some(parsed.status),
                    note: parsed.reason,
                },
                None,
            ),
            LfsPointerStatus::NotAPointer => (
                LfsLayerState {
                    kind: "file".into(),
                    oid: Some(blob_oid.to_hex().to_string()),
                    size: Some(hdr.size()),
                    pointer_status: Some(LfsPointerStatus::NotAPointer),
                    note: Some("Stored as a regular Git blob in HEAD.".into()),
                },
                None,
            ),
        };
    }
    (
        LfsLayerState {
            kind: "unknown".into(),
            oid: None,
            size: Some(hdr.size()),
            pointer_status: None,
            note: None,
        },
        None,
    )
}

async fn read_index_layer(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
    path: &str,
) -> (LfsLayerState, Option<LfsPointer>) {
    let Ok(out) = runner
        .run_read(
            repo_path,
            &[
                "--literal-pathspecs",
                "ls-files",
                "--stage",
                "-z",
                "--",
                path,
            ],
        )
        .await
    else {
        return (
            LfsLayerState {
                kind: "unknown".into(),
                oid: None,
                size: None,
                pointer_status: None,
                note: None,
            },
            None,
        );
    };
    let mut oid_hex = None;
    for rec in out.stdout.split(|b| *b == 0) {
        if let Some(tab) = rec.iter().position(|b| *b == b'\t')
            && &rec[tab + 1..] == path.as_bytes()
        {
            let meta = &rec[..tab];
            let ms = String::from_utf8_lossy(meta);
            let mut parts = ms.split_whitespace();
            let (_mode, oid, stage) = (parts.next(), parts.next(), parts.next());
            if stage == Some("0") {
                oid_hex = oid.map(str::to_string);
            } else if stage.is_some() {
                return (
                    LfsLayerState {
                        kind: "conflicted".into(),
                        oid: oid.map(str::to_string),
                        size: None,
                        pointer_status: None,
                        note: Some("Path has unmerged conflict stages in the index.".into()),
                    },
                    None,
                );
            }
        }
    }
    let Some(oid_str) = oid_hex else {
        return (
            LfsLayerState {
                kind: "missing".into(),
                oid: None,
                size: None,
                pointer_status: None,
                note: Some("Not present in the Git index.".into()),
            },
            None,
        );
    };
    let Ok(oid) = gix::hash::ObjectId::from_hex(oid_str.as_bytes()) else {
        return (
            LfsLayerState {
                kind: "unknown".into(),
                oid: Some(oid_str),
                size: None,
                pointer_status: None,
                note: None,
            },
            None,
        );
    };
    let repo = handle.open_local();
    let Ok(hdr) = repo.find_header(oid) else {
        return (
            LfsLayerState {
                kind: "unknown".into(),
                oid: Some(oid_str),
                size: None,
                pointer_status: None,
                note: None,
            },
            None,
        );
    };
    if hdr.size() > MAX_LFS_POINTER_SNIFF_BYTES as u64 {
        return (
            LfsLayerState {
                kind: "file".into(),
                oid: Some(oid_str),
                size: Some(hdr.size()),
                pointer_status: Some(LfsPointerStatus::NotAPointer),
                note: Some("Regular blob staged in the index.".into()),
            },
            None,
        );
    }
    if let Ok(blob) = repo.find_blob(oid) {
        let parsed = parse_pointer_bytes(&blob.data);
        return match parsed.status {
            LfsPointerStatus::Valid => {
                let ptr = parsed.pointer;
                (
                    LfsLayerState {
                        kind: "pointer".into(),
                        oid: ptr.as_ref().map(|p| p.oid.clone()),
                        size: ptr.as_ref().map(|p| p.size),
                        pointer_status: Some(LfsPointerStatus::Valid),
                        note: None,
                    },
                    ptr,
                )
            }
            LfsPointerStatus::CorruptOrNonStandard | LfsPointerStatus::TooLargeToConfirm => (
                LfsLayerState {
                    kind: "invalidPointer".into(),
                    oid: None,
                    size: Some(hdr.size()),
                    pointer_status: Some(parsed.status),
                    note: parsed.reason,
                },
                None,
            ),
            LfsPointerStatus::NotAPointer => (
                LfsLayerState {
                    kind: "file".into(),
                    oid: Some(oid_str),
                    size: Some(hdr.size()),
                    pointer_status: Some(LfsPointerStatus::NotAPointer),
                    note: Some("Regular Git blob staged in the index.".into()),
                },
                None,
            ),
        };
    }
    (
        LfsLayerState {
            kind: "unknown".into(),
            oid: Some(oid_str),
            size: Some(hdr.size()),
            pointer_status: None,
            note: None,
        },
        None,
    )
}

/// Loads full on-demand details for a single LFS file path without reading large binaries.
#[allow(clippy::too_many_arguments)]
pub async fn get_lfs_file_detail(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
    workdir: Option<&Path>,
    git_dir: &Path,
    common_dir: &Path,
    env: &LfsEnvironment,
    path: &str,
    remote: &str,
    proxy_resolution: &ProxyConfigResolution,
) -> Result<LfsFileDetail> {
    if let Some(wd) = workdir {
        validate_safe_repo_file(wd, path)?;
    } else {
        crate::cli::diff::validate_repo_relative_path(path)?;
    }
    let repo_info = handle.repo_info()?;
    let (head_state, head_ptr) = read_commit_layer(handle, repo_info.head_oid.as_deref(), path);
    let (index_state, index_ptr) = read_index_layer(runner, handle, repo_path, path).await;

    let (worktree_state, worktree_ptr, worktree_ptr_err) = if let Some(wd) = workdir {
        let full_path = validate_safe_repo_file(wd, path)?;
        match fs::symlink_metadata(&full_path) {
            Ok(meta) if meta.file_type().is_symlink() => (
                LfsLayerState {
                    kind: "symlink".into(),
                    oid: None,
                    size: Some(meta.len()),
                    pointer_status: None,
                    note: Some(
                        "Working tree entry is a symbolic link and will not be overwritten.".into(),
                    ),
                },
                None,
                None,
            ),
            Ok(meta) if meta.file_type().is_file() => match inspect_pointer_file(&full_path) {
                Ok((len, parsed)) => match parsed.status {
                    LfsPointerStatus::Valid => {
                        let ptr = parsed.pointer;
                        (
                            LfsLayerState {
                                kind: "pointer".into(),
                                oid: ptr.as_ref().map(|p| p.oid.clone()),
                                size: ptr.as_ref().map(|p| p.size),
                                pointer_status: Some(LfsPointerStatus::Valid),
                                note: None,
                            },
                            ptr,
                            None,
                        )
                    }
                    LfsPointerStatus::CorruptOrNonStandard
                    | LfsPointerStatus::TooLargeToConfirm => (
                        LfsLayerState {
                            kind: "invalidPointer".into(),
                            oid: None,
                            size: Some(len),
                            pointer_status: Some(parsed.status),
                            note: parsed.reason.clone(),
                        },
                        None,
                        parsed.reason,
                    ),
                    LfsPointerStatus::NotAPointer => (
                        LfsLayerState {
                            kind: "file".into(),
                            oid: None,
                            size: Some(len),
                            pointer_status: Some(LfsPointerStatus::NotAPointer),
                            note: None,
                        },
                        None,
                        None,
                    ),
                },
                Err(err) => (
                    LfsLayerState {
                        kind: "unknown".into(),
                        oid: None,
                        size: Some(meta.len()),
                        pointer_status: None,
                        note: Some(err.to_string()),
                    },
                    None,
                    None,
                ),
            },
            Ok(_) => (
                LfsLayerState {
                    kind: "directory".into(),
                    oid: None,
                    size: None,
                    pointer_status: None,
                    note: Some("Path refers to a directory.".into()),
                },
                None,
                None,
            ),
            Err(_) => (
                LfsLayerState {
                    kind: "missing".into(),
                    oid: None,
                    size: None,
                    pointer_status: None,
                    note: Some("Missing from the working tree.".into()),
                },
                None,
                None,
            ),
        }
    } else {
        (
            LfsLayerState {
                kind: "missing".into(),
                oid: None,
                size: None,
                pointer_status: None,
                note: Some("Bare repository has no working tree.".into()),
            },
            None,
            None,
        )
    };

    let active_ptr = index_ptr.or(head_ptr).or(worktree_ptr);
    let media_dir = env.local_media_dir.as_deref().map(Path::new);
    let (local_cache_present, local_cache_size) = match (media_dir, active_ptr.as_ref()) {
        (Some(dir), Some(ptr)) => match local_object_cache_size(dir, &ptr.oid_type, &ptr.oid) {
            Some(sz) => (true, Some(sz)),
            None => (false, None),
        },
        _ => (false, None),
    };

    let effective_attributes = if let Some(wd) = workdir {
        let map = check_attrs_batch(
            runner,
            wd,
            &[path.to_string()],
            &[
                "filter",
                "diff",
                "merge",
                "text",
                "lockable",
                "working-tree-encoding",
            ],
        )
        .await
        .unwrap_or_default();
        map.get(path)
            .map(|attrs| {
                attrs
                    .iter()
                    .map(|(k, v)| LfsEffectiveAttribute {
                        name: k.clone(),
                        value: v.clone(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let (endpoint_raw, transport, _) = resolve_lfs_endpoint(runner, repo_path, remote).await;
    let proxy_info = describe_lfs_proxy_info(proxy_resolution, endpoint_raw.as_deref(), transport);
    let endpoint_display = proxy_info.endpoint_display.clone();

    let summary = list_lfs_files(runner, handle, repo_path, workdir, common_dir, env).await?;
    let entry = summary
        .files
        .into_iter()
        .find(|e| e.path == path)
        .unwrap_or(LfsFileEntry {
            path: path.to_string(),
            oid: active_ptr.as_ref().map(|p| p.oid.clone()),
            oid_type: active_ptr.as_ref().map(|p| p.oid_type.clone()),
            size: active_ptr.as_ref().map(|p| p.size),
            pointer_size: active_ptr.as_ref().map(|p| p.raw.len() as u64),
            downloaded: Some(local_cache_present),
            checked_out: worktree_state.kind == "file",
            worktree_is_pointer: worktree_state.kind == "pointer",
            worktree_exists: worktree_state.kind != "missing",
            worktree_size: worktree_state.size,
            is_modified: false,
            is_deleted: worktree_state.kind == "missing",
            is_staged_new: false,
            is_untracked: false,
            is_conflicted: index_state.kind == "conflicted",
            has_invalid_pointer: worktree_ptr_err.is_some(),
            status: LfsFileStatus::Unknown,
            status_reason: None,
            can_fetch: env.installed && active_ptr.is_some(),
            fetch_disabled_reason: (!env.installed).then(|| "Git LFS is not installed.".into()),
            can_checkout: env.installed && worktree_state.kind == "pointer",
            checkout_disabled_reason: (!env.installed).then(|| "Git LFS is not installed.".into()),
        });

    let root_hash = if let Some(wd) = workdir {
        inspect_root_gitattributes(runner, wd)
            .await
            .ok()
            .and_then(|r| r.hash)
    } else {
        None
    };

    let mut hasher = Sha256::new();
    hasher.update(common_dir.to_string_lossy().as_bytes());
    hasher.update(b"\0");
    hasher.update(git_dir.to_string_lossy().as_bytes());
    hasher.update(b"\0");
    hasher.update(repo_info.head_oid.as_deref().unwrap_or("unborn").as_bytes());
    hasher.update(b"\0");
    hasher.update(
        repo_info
            .head_branch
            .as_deref()
            .unwrap_or("detached")
            .as_bytes(),
    );
    hasher.update(b"\0");
    hasher.update(root_hash.as_deref().unwrap_or("none").as_bytes());
    hasher.update(b"\0");
    hasher.update(path.as_bytes());
    hasher.update(b"\0");
    hasher.update(index_state.oid.as_deref().unwrap_or("none").as_bytes());
    hasher.update(b"\0");
    hasher.update(worktree_state.kind.as_bytes());
    hasher.update(b"\0");
    hasher.update(worktree_state.size.unwrap_or(0).to_string().as_bytes());
    hasher.update(b"\0");
    hasher.update(worktree_state.oid.as_deref().unwrap_or("none").as_bytes());
    hasher.update(if local_cache_present { b"1" } else { b"0" });
    let snapshot_id: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    let mut warnings = Vec::new();
    if let Some(lim) = &proxy_info.limitation {
        warnings.push(lim.clone());
    }
    if let Some(err) = &proxy_info.invalid_reason {
        warnings.push(err.clone());
    }

    Ok(LfsFileDetail {
        entry,
        raw_pointer: active_ptr.as_ref().map(|p| p.raw.clone()),
        pointer: active_ptr,
        pointer_error: worktree_ptr_err,
        head_state,
        index_state,
        worktree_state,
        effective_attributes,
        local_cache_present,
        local_cache_size,
        endpoint_display,
        proxy_info,
        warnings,
        snapshot_id,
    })
}

/// Extracts Git LFS pointer metadata changes directly from a parsed single-file `FileDiff`
/// without spawning extra Git subprocesses or reading large binary contents.
pub fn parse_lfs_diff_metadata(
    diff: &FileDiff,
    media_dir: Option<&Path>,
) -> Option<LfsDiffMetadata> {
    if diff.is_binary || diff.is_truncated {
        return None;
    }
    let mut old_lines = Vec::new();
    let mut new_lines = Vec::new();
    for hunk in &diff.hunks {
        for line in &hunk.lines {
            match line.kind {
                DiffLineKind::Context => {
                    old_lines.push(line.content.as_str());
                    new_lines.push(line.content.as_str());
                }
                DiffLineKind::Deletion => old_lines.push(line.content.as_str()),
                DiffLineKind::Addition => new_lines.push(line.content.as_str()),
                DiffLineKind::NoNewline => {}
            }
        }
    }
    if old_lines.is_empty() && new_lines.is_empty() {
        return None;
    }
    let old_text = if old_lines.is_empty() {
        None
    } else {
        Some(format!("{}\n", old_lines.join("\n")))
    };
    let new_text = if new_lines.is_empty() {
        None
    } else {
        Some(format!("{}\n", new_lines.join("\n")))
    };
    let old_parsed = old_text.as_deref().map(parse_pointer_text);
    let new_parsed = new_text.as_deref().map(parse_pointer_text);

    let old_is_lfs = old_parsed
        .as_ref()
        .is_some_and(|p| p.status != LfsPointerStatus::NotAPointer);
    let new_is_lfs = new_parsed
        .as_ref()
        .is_some_and(|p| p.status != LfsPointerStatus::NotAPointer);
    if !old_is_lfs && !new_is_lfs {
        return None;
    }

    let old_ptr = old_parsed.as_ref().and_then(|p| p.pointer.as_ref());
    let new_ptr = new_parsed.as_ref().and_then(|p| p.pointer.as_ref());
    let pointer_status = if old_parsed
        .as_ref()
        .is_some_and(|p| p.status == LfsPointerStatus::CorruptOrNonStandard)
        || new_parsed
            .as_ref()
            .is_some_and(|p| p.status == LfsPointerStatus::CorruptOrNonStandard)
    {
        LfsPointerStatus::CorruptOrNonStandard
    } else {
        LfsPointerStatus::Valid
    };

    let previous_size = old_ptr.map(|p| p.size);
    let current_size = new_ptr.map(|p| p.size);
    let size_delta = match (previous_size, current_size) {
        (Some(prev), Some(curr)) => Some(curr as i128 - prev as i128),
        (None, Some(curr)) => Some(curr as i128),
        (Some(prev), None) => Some(-(prev as i128)),
        (None, None) => None,
    };
    let previous_cached = match (media_dir, old_ptr) {
        (Some(dir), Some(p)) => Some(local_object_cache_size(dir, &p.oid_type, &p.oid).is_some()),
        _ => None,
    };
    let current_cached = match (media_dir, new_ptr) {
        (Some(dir), Some(p)) => Some(local_object_cache_size(dir, &p.oid_type, &p.oid).is_some()),
        _ => None,
    };
    let note = if pointer_status == LfsPointerStatus::CorruptOrNonStandard {
        Some("One or both revisions contain a malformed or non-standard Git LFS pointer.".into())
    } else if old_ptr.is_some() && new_ptr.is_none() && new_text.is_some() {
        Some("Converted from a Git LFS pointer to a regular file or non-pointer content.".into())
    } else if old_ptr.is_none() && old_text.is_some() && new_ptr.is_some() {
        Some("Converted to a Git LFS pointer.".into())
    } else {
        None
    };

    Some(LfsDiffMetadata {
        pointer_status,
        previous_oid: old_ptr.map(|p| p.oid.clone()),
        current_oid: new_ptr.map(|p| p.oid.clone()),
        previous_size,
        current_size,
        size_delta,
        previous_cached,
        current_cached,
        oid_type: new_ptr.or(old_ptr).map(|p| p.oid_type.clone()),
        is_binary_non_pointer: false,
        note,
    })
}

/// Inspects conflict stages (base/ours/theirs) for valid Git LFS pointers using bounded reads.
pub fn inspect_conflict_lfs_meta(
    handle: &GixRepoHandle,
    entry: &ConflictEntry,
    media_dir: Option<&Path>,
) -> Option<LfsConflictMeta> {
    let read_stage = |label: &str, oid_opt: &Option<String>| -> Option<LfsConflictStageMeta> {
        let oid_hex = oid_opt.as_deref()?;
        let oid = gix::hash::ObjectId::from_hex(oid_hex.as_bytes()).ok()?;
        let repo = handle.open_local();
        let hdr = repo.find_header(oid).ok()?;
        if hdr.kind() != gix::objs::Kind::Blob || hdr.size() > MAX_LFS_POINTER_SNIFF_BYTES as u64 {
            return None;
        }
        let blob = repo.find_blob(oid).ok()?;
        let ptr = parse_pointer_bytes(&blob.data).pointer?;
        let cached =
            media_dir.map(|dir| local_object_cache_size(dir, &ptr.oid_type, &ptr.oid).is_some());
        Some(LfsConflictStageMeta {
            label: label.to_string(),
            oid: ptr.oid,
            oid_type: ptr.oid_type,
            size: ptr.size,
            cached,
        })
    };
    let base = read_stage("Base", &entry.base_oid);
    let ours = read_stage("Ours", &entry.ours_oid);
    let theirs = read_stage("Theirs", &entry.theirs_oid);
    if base.is_none() && ours.is_none() && theirs.is_none() {
        return None;
    }
    Some(LfsConflictMeta { base, ours, theirs })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lfs::types::LFS_SPEC_V1;
    use crate::types::{DiffHunk, DiffLine};

    #[test]
    fn parses_ls_files_long_size_fallback() {
        let raw = format!(
            "{} * assets/model.bin (12.5 MiB)\n{} - docs/file (draft).psd (42 KB)\n",
            "a".repeat(64),
            "b".repeat(64)
        );
        let parsed = parse_ls_files_long_size(&raw);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].0, "assets/model.bin");
        assert!(parsed[0].2);
        assert_eq!(parsed[0].3, Some((12.5 * 1024.0 * 1024.0) as u64));
        assert_eq!(parsed[1].0, "docs/file (draft).psd");
        assert!(!parsed[1].2);
        assert_eq!(parsed[1].3, Some(42_000));
    }

    #[test]
    fn extracts_lfs_diff_metadata_and_size_delta() {
        let old_oid = "1".repeat(64);
        let new_oid = "2".repeat(64);
        let diff = FileDiff {
            patch_id: None,
            old_path: Some("a.bin".into()),
            new_path: Some("a.bin".into()),
            status: FileChangeKind::Modified,
            is_binary: false,
            is_truncated: false,
            total_bytes: 200,
            additions: 2,
            deletions: 2,
            raw_headers: Vec::new(),
            lfs_diff: None,
            ignore_whitespace: false,
            hunks: vec![DiffHunk {
                header: "@@ -1,3 +1,3 @@".into(),
                old_start: 1,
                old_lines: 3,
                new_start: 1,
                new_lines: 3,
                lines: vec![
                    DiffLine {
                        kind: DiffLineKind::Context,
                        old_line_no: Some(1),
                        new_line_no: Some(1),
                        content: format!("version {LFS_SPEC_V1}"),
                        eol: "\n".into(),
                    },
                    DiffLine {
                        kind: DiffLineKind::Deletion,
                        old_line_no: Some(2),
                        new_line_no: None,
                        content: format!("oid sha256:{old_oid}"),
                        eol: "\n".into(),
                    },
                    DiffLine {
                        kind: DiffLineKind::Deletion,
                        old_line_no: Some(3),
                        new_line_no: None,
                        content: "size 1000".into(),
                        eol: "\n".into(),
                    },
                    DiffLine {
                        kind: DiffLineKind::Addition,
                        old_line_no: None,
                        new_line_no: Some(2),
                        content: format!("oid sha256:{new_oid}"),
                        eol: "\n".into(),
                    },
                    DiffLine {
                        kind: DiffLineKind::Addition,
                        old_line_no: None,
                        new_line_no: Some(3),
                        content: "size 2500".into(),
                        eol: "\n".into(),
                    },
                ],
            }],
        };
        let meta = parse_lfs_diff_metadata(&diff, None).unwrap();
        assert_eq!(meta.pointer_status, LfsPointerStatus::Valid);
        assert_eq!(meta.previous_oid.as_deref(), Some(old_oid.as_str()));
        assert_eq!(meta.current_oid.as_deref(), Some(new_oid.as_str()));
        assert_eq!(meta.previous_size, Some(1000));
        assert_eq!(meta.current_size, Some(2500));
        assert_eq!(meta.size_delta, Some(1500));
    }
}
