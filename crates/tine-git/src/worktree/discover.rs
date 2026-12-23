use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use futures_util::{StreamExt, stream};
use sha2::{Digest, Sha256};

use crate::cli::GitCommandRunner;
use crate::cli::proxy::redact_text;
use crate::error::{GitError, Result};
use crate::submodule::discover::{
    canonical_common_dir as submodule_canonical_common_dir, check_detached_unique_commit,
    detect_operation_in_git_dir,
};
use crate::submodule::parse::parse_ls_files_stage_z;
use crate::submodule::path::{resolve_safe_submodule_dir, simplify_path_key};

use super::parse::{
    RawWorktreeRecord, is_unsupported_porcelain_z_error, is_zero_oid,
    parse_status_v2_counts_with_ignored, parse_worktree_list_porcelain,
    parse_worktree_list_porcelain_z, parse_worktree_prune_verbose, short_branch_name,
};
use super::path::{normalize_existing_or_parent, paths_equal_platform, validate_target_path};
use super::types::{
    MAX_CONCURRENT_WORKTREE_PROBES, WorktreeActionAvailability, WorktreeActionCapabilities,
    WorktreeDetail, WorktreeEntry, WorktreeIdentityInfo, WorktreePruneCandidate,
    WorktreePrunePreview, WorktreeSnapshot, WorktreeStateFlags,
};

/// Resolves the canonical Git common directory for any Git directory (main, bare, or linked worktree).
pub fn canonical_common_dir(git_dir: &Path) -> PathBuf {
    submodule_canonical_common_dir(git_dir)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn resolve_rev_parse_path(base: &Path, raw: &str) -> PathBuf {
    let candidate = Path::new(raw);
    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        base.join(candidate)
    };
    fs::canonicalize(&joined).unwrap_or(joined)
}

/// Discovers exact Git worktree identity metadata using Git itself.
/// Never infers repository identity by concatenating `.git/worktrees/...`.
pub async fn detect_worktree_identity(
    runner: &GitCommandRunner,
    repo_path: &Path,
) -> Result<WorktreeIdentityInfo> {
    let out = runner
        .run_read(
            repo_path,
            &[
                "rev-parse",
                "--git-dir",
                "--git-common-dir",
                "--is-bare-repository",
            ],
        )
        .await?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines();
    let git_dir_raw = lines.next().map(str::trim).unwrap_or_default();
    let common_dir_raw = lines.next().map(str::trim).unwrap_or_default();
    let is_bare_raw = lines.next().map(str::trim).unwrap_or_default();

    if git_dir_raw.is_empty() || common_dir_raw.is_empty() {
        return Err(GitError::NotARepo {
            path: repo_path.to_string_lossy().into_owned(),
        });
    }

    let git_dir = resolve_rev_parse_path(repo_path, git_dir_raw);
    let common_dir = resolve_rev_parse_path(repo_path, common_dir_raw);
    let is_bare = is_bare_raw == "true";

    let worktree_path = if is_bare {
        None
    } else {
        let top = runner
            .run_read(repo_path, &["rev-parse", "--show-toplevel"])
            .await?;
        let top_raw = String::from_utf8_lossy(&top.stdout).trim().to_string();
        if top_raw.is_empty() {
            None
        } else {
            let resolved = fs::canonicalize(&top_raw).unwrap_or_else(|_| PathBuf::from(&top_raw));
            Some(simplify_path_key(&resolved))
        }
    };

    let git_dir_str = simplify_path_key(&git_dir);
    let common_dir_str = simplify_path_key(&common_dir);
    let is_main = paths_equal_platform(&git_dir, &common_dir);
    let root_path = worktree_path.clone().unwrap_or_else(|| git_dir_str.clone());
    if !is_main && !registration_matches(&git_dir, Path::new(&root_path)) {
        return Err(GitError::StaleSnapshot {
            message: "The linked worktree registration no longer points to this directory.".into(),
        });
    }

    Ok(WorktreeIdentityInfo {
        worktree_path,
        root_path,
        git_dir: git_dir_str,
        common_dir: common_dir_str,
        is_main,
        is_bare,
        is_linked: !is_main,
    })
}

// Git can store gitdir as an absolute path or relative to the admin directory.
fn linked_gitfile(admin: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(admin.join("gitdir")).ok()?;
    let raw = raw.trim_end_matches(['\r', '\n']);
    if Path::new(raw).file_name()? != ".git" {
        return None;
    }
    let file = resolve_rev_parse_path(admin, raw);
    Some(normalize_existing_or_parent(&file).unwrap_or(file))
}

fn registration_matches(admin: &Path, root: &Path) -> bool {
    linked_gitfile(admin).is_some_and(|path| paths_equal_platform(&path, &root.join(".git")))
}

/// Lists raw porcelain records from `git worktree list --porcelain -z`, falling back
/// cleanly to `--porcelain` on Git 2.30–2.35 where `-z` is unsupported.
pub async fn list_worktree_records_raw(
    runner: &GitCommandRunner,
    repo_path: &Path,
) -> Result<Vec<RawWorktreeRecord>> {
    match runner
        .run_read(repo_path, &["worktree", "list", "--porcelain", "-z"])
        .await
    {
        Ok(out) => Ok(parse_worktree_list_porcelain_z(&out.stdout)),
        Err(GitError::CommandFailed { stderr, .. })
            if is_unsupported_porcelain_z_error(&stderr) =>
        {
            let out = runner
                .run_read(repo_path, &["worktree", "list", "--porcelain"])
                .await?;
            Ok(parse_worktree_list_porcelain(&out.stdout))
        }
        Err(err) => Err(err),
    }
}

/// Returns lightweight branch -> occupying worktree path mapping without probing worktree status.
pub async fn list_branch_occupancy(
    runner: &GitCommandRunner,
    repo_path: &Path,
) -> Result<BTreeMap<String, String>> {
    let records = list_worktree_records_raw(runner, repo_path).await?;
    let mut map = BTreeMap::new();
    for rec in records {
        if rec.is_corrupt || rec.path.is_empty() {
            continue;
        }
        if let Some(branch_ref) = rec.branch_ref.as_deref()
            && let Some(branch) = short_branch_name(branch_ref)
        {
            let resolved = fs::canonicalize(&rec.path).unwrap_or_else(|_| PathBuf::from(&rec.path));
            map.insert(branch, simplify_path_key(&resolved));
        }
    }
    Ok(map)
}

/// Checks whether a local branch is checked out in any worktree (or any worktree other than `exclude_path`).
pub async fn find_branch_worktree(
    runner: &GitCommandRunner,
    repo_path: &Path,
    branch_name: &str,
    exclude_path: Option<&Path>,
) -> Result<Option<String>> {
    let records = list_worktree_records_raw(runner, repo_path).await?;
    let target_ref = format!("refs/heads/{branch_name}");
    let exclude_canonical =
        exclude_path.map(|p| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()));

    for rec in records {
        if rec.is_corrupt || rec.path.is_empty() {
            continue;
        }
        if rec.branch_ref.as_deref() != Some(target_ref.as_str()) {
            continue;
        }
        let wt_canonical = fs::canonicalize(&rec.path).unwrap_or_else(|_| PathBuf::from(&rec.path));
        if let Some(excl) = &exclude_canonical
            && paths_equal_platform(&wt_canonical, excl)
        {
            continue;
        }
        return Ok(Some(simplify_path_key(&wt_canonical)));
    }
    Ok(None)
}

#[derive(Debug, Default)]
struct ProbeOutcome {
    canonical_path: Option<String>,
    git_dir: Option<PathBuf>,
    is_main_confirmed: Option<bool>,
    is_missing: bool,
    is_inaccessible: bool,
    is_corrupt: bool,
    head_oid: Option<String>,
    head_branch: Option<String>,
    is_detached: bool,
    is_unborn: bool,
    staged_count: usize,
    unstaged_count: usize,
    untracked_count: usize,
    conflict_count: usize,
    operation: Option<crate::rebase::types::RepoOperationKind>,
    unavailable_reason: Option<String>,
}

async fn probe_worktree_entry(
    runner: &GitCommandRunner,
    rec: &RawWorktreeRecord,
    expected_common_dir: &Path,
    is_first: bool,
) -> ProbeOutcome {
    let mut outcome = ProbeOutcome::default();

    if rec.path.is_empty() || rec.has_invalid_utf8 {
        outcome.is_corrupt = rec.is_corrupt;
        outcome.unavailable_reason = Some(if rec.has_invalid_utf8 {
            "Worktree record contains invalid UTF-8 bytes and is read-only.".into()
        } else {
            "Worktree record is missing a path.".into()
        });
        return outcome;
    }

    let wt_path = Path::new(&rec.path);
    if rec.is_bare {
        match fs::symlink_metadata(wt_path) {
            Ok(meta) if meta.is_dir() => {
                let canon = fs::canonicalize(wt_path).unwrap_or_else(|_| wt_path.to_path_buf());
                outcome.canonical_path = Some(simplify_path_key(&canon));
                outcome.git_dir = Some(canon.clone());
                outcome.is_main_confirmed = Some(paths_equal_platform(&canon, expected_common_dir));
            }
            Ok(_) => {
                outcome.is_corrupt = true;
                outcome.unavailable_reason =
                    Some("Bare repository path is not a directory.".into());
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                outcome.is_missing = true;
                outcome.unavailable_reason = Some("Bare repository directory is missing.".into());
            }
            Err(err) => {
                outcome.is_inaccessible = true;
                outcome.unavailable_reason = Some(format!("Cannot access bare repository: {err}"));
            }
        }
        return outcome;
    }

    let meta = match fs::symlink_metadata(wt_path) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            outcome.is_missing = true;
            outcome.canonical_path = normalize_existing_or_parent(wt_path)
                .ok()
                .map(|p| simplify_path_key(&p));
            outcome.unavailable_reason =
                Some("Worktree directory is missing or temporarily offline.".into());
            return outcome;
        }
        Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
            outcome.is_inaccessible = true;
            outcome.unavailable_reason =
                Some(format!("Permission denied accessing worktree: {err}"));
            return outcome;
        }
        Err(err) => {
            outcome.is_inaccessible = true;
            outcome.unavailable_reason = Some(format!("Cannot inspect worktree directory: {err}"));
            return outcome;
        }
    };

    if !meta.is_dir() {
        outcome.is_corrupt = true;
        outcome.unavailable_reason = Some("Worktree path exists but is not a directory.".into());
        return outcome;
    }

    let canonical_wt = match fs::canonicalize(wt_path) {
        Ok(c) => c,
        Err(err) => {
            outcome.is_inaccessible = true;
            outcome.unavailable_reason = Some(format!("Cannot canonicalize worktree path: {err}"));
            return outcome;
        }
    };
    outcome.canonical_path = Some(simplify_path_key(&canonical_wt));

    // Confirm `.git` exists directly inside the worktree so rev-parse cannot walk up
    // into an unrelated parent repository if the worktree metadata was deleted or corrupted.
    let dot_git = canonical_wt.join(".git");
    match fs::symlink_metadata(&dot_git) {
        Ok(m) if m.is_dir() || m.is_file() => {}
        Ok(_) => {
            outcome.is_corrupt = true;
            outcome.unavailable_reason = Some("Worktree .git entry has an unexpected type.".into());
            return outcome;
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            outcome.is_corrupt = true;
            outcome.unavailable_reason =
                Some("Worktree is missing its .git metadata entry.".into());
            return outcome;
        }
        Err(err) => {
            outcome.is_inaccessible = true;
            outcome.unavailable_reason = Some(format!("Cannot inspect worktree .git entry: {err}"));
            return outcome;
        }
    }

    // Verify worktree identity via Git (`git-dir`, `git-common-dir`, `show-toplevel`).
    let rev_out = match runner
        .run_read(
            &canonical_wt,
            &[
                "rev-parse",
                "--git-dir",
                "--git-common-dir",
                "--show-toplevel",
            ],
        )
        .await
    {
        Ok(out) => out,
        Err(err) => {
            outcome.is_corrupt = true;
            outcome.unavailable_reason = Some(format!(
                "Unable to verify worktree identity: {}",
                redact_text(&err.to_serializable().message)
            ));
            return outcome;
        }
    };
    let rev_text = String::from_utf8_lossy(&rev_out.stdout);
    let mut lines = rev_text.lines();
    let wt_git_raw = lines.next().map(str::trim).unwrap_or_default();
    let wt_common_raw = lines.next().map(str::trim).unwrap_or_default();
    let wt_top_raw = lines.next().map(str::trim).unwrap_or_default();

    if wt_git_raw.is_empty() || wt_common_raw.is_empty() || wt_top_raw.is_empty() {
        outcome.is_corrupt = true;
        outcome.unavailable_reason =
            Some("Worktree rev-parse returned incomplete metadata.".into());
        return outcome;
    }

    let wt_git_dir = resolve_rev_parse_path(&canonical_wt, wt_git_raw);
    let wt_common_dir = resolve_rev_parse_path(&canonical_wt, wt_common_raw);
    let wt_top = fs::canonicalize(wt_top_raw).unwrap_or_else(|_| PathBuf::from(wt_top_raw));

    if !paths_equal_platform(&wt_top, &canonical_wt) {
        outcome.is_corrupt = true;
        outcome.unavailable_reason =
            Some("Worktree path does not match the Git repository top-level directory.".into());
        return outcome;
    }
    if !paths_equal_platform(&wt_common_dir, expected_common_dir) {
        outcome.is_corrupt = true;
        outcome.unavailable_reason = Some(
            "Worktree belongs to a different Git common directory than this repository.".into(),
        );
        return outcome;
    }

    // Two siblings can point at the same common directory even if their
    // .git files were accidentally swapped. Check Git's reverse link too.
    let is_main = paths_equal_platform(&wt_git_dir, &wt_common_dir);
    if is_main != is_first || (!is_main && !registration_matches(&wt_git_dir, &canonical_wt)) {
        outcome.is_corrupt = true;
        outcome.unavailable_reason = Some("Worktree registration does not point back to this directory. Check the worktree before continuing.".into());
        return outcome;
    }
    outcome.is_main_confirmed = Some(is_main);
    outcome.operation = detect_operation_in_git_dir(&wt_git_dir);
    outcome.git_dir = Some(wt_git_dir);

    // Lightweight working-tree status probe (does NOT scan ignored files here).
    match runner
        .run_read(
            &canonical_wt,
            &["status", "--porcelain=v2", "-z", "-uall", "--branch"],
        )
        .await
    {
        Ok(out) => {
            let counts = parse_status_v2_counts_with_ignored(&out.stdout);
            outcome.head_oid = counts.head_oid;
            outcome.head_branch = counts.head_branch;
            outcome.is_detached = counts.is_detached;
            outcome.is_unborn = counts.is_unborn;
            outcome.staged_count = counts.staged_count;
            outcome.unstaged_count = counts.unstaged_count;
            outcome.untracked_count = counts.untracked_count;
            outcome.conflict_count = counts.conflict_count;
        }
        Err(err) => {
            outcome.unavailable_reason = Some(format!(
                "Failed to read worktree status: {}",
                redact_text(&err.to_serializable().message)
            ));
        }
    }

    outcome
}

#[allow(clippy::too_many_arguments)]
fn compute_base_actions(
    is_main: bool,
    is_current: bool,
    is_bare: bool,
    is_locked: bool,
    is_prunable: bool,
    is_missing: bool,
    is_inaccessible: bool,
    is_corrupt: bool,
    has_invalid_utf8: bool,
    unavailable_reason: Option<&str>,
    is_dirty: bool,
    has_conflicts: bool,
    operation: Option<crate::rebase::types::RepoOperationKind>,
) -> WorktreeActionCapabilities {
    let open_in_tab = if has_invalid_utf8 {
        WorktreeActionAvailability::deny("Worktree path contains invalid UTF-8 bytes.")
    } else if is_missing {
        WorktreeActionAvailability::deny("Worktree directory does not exist.")
    } else if is_inaccessible {
        WorktreeActionAvailability::deny(
            unavailable_reason.unwrap_or("Worktree directory is inaccessible."),
        )
    } else if is_corrupt {
        WorktreeActionAvailability::deny(
            unavailable_reason.unwrap_or("Worktree metadata is corrupt or mismatched."),
        )
    } else if is_current {
        WorktreeActionAvailability::deny("This worktree is currently active.")
    } else {
        WorktreeActionAvailability::allow()
    };

    let lock = if is_bare {
        WorktreeActionAvailability::deny("Cannot lock a bare repository.")
    } else if is_main {
        WorktreeActionAvailability::deny("Git does not allow locking the main worktree.")
    } else if has_invalid_utf8 {
        WorktreeActionAvailability::deny("Worktree path contains invalid UTF-8 bytes.")
    } else if is_locked {
        WorktreeActionAvailability::deny("Worktree is already locked.")
    } else if is_corrupt {
        WorktreeActionAvailability::deny(
            unavailable_reason.unwrap_or("Worktree metadata cannot be verified."),
        )
    } else {
        WorktreeActionAvailability::allow()
    };

    let unlock = if is_bare {
        WorktreeActionAvailability::deny("Bare repositories cannot be unlocked.")
    } else if is_main {
        WorktreeActionAvailability::deny("The main worktree cannot be locked or unlocked.")
    } else if has_invalid_utf8 {
        WorktreeActionAvailability::deny("Worktree path contains invalid UTF-8 bytes.")
    } else if !is_locked {
        WorktreeActionAvailability::deny("Worktree is not locked.")
    } else if is_corrupt {
        WorktreeActionAvailability::deny(
            unavailable_reason.unwrap_or("Worktree metadata cannot be verified."),
        )
    } else {
        WorktreeActionAvailability::allow()
    };

    let move_worktree = if is_bare {
        WorktreeActionAvailability::deny("Cannot move a bare repository.")
    } else if is_main {
        WorktreeActionAvailability::deny("Git does not allow moving the main worktree.")
    } else if is_current {
        WorktreeActionAvailability::deny(
            "Switch to another repository tab before moving this worktree.",
        )
    } else if is_locked {
        WorktreeActionAvailability::deny("Unlock this worktree before moving it.")
    } else if has_invalid_utf8 {
        WorktreeActionAvailability::deny("Worktree path contains invalid UTF-8 bytes.")
    } else if is_missing {
        WorktreeActionAvailability::deny("Worktree directory is missing.")
    } else if is_inaccessible {
        WorktreeActionAvailability::deny(
            unavailable_reason.unwrap_or("Worktree directory is inaccessible."),
        )
    } else if is_corrupt || unavailable_reason.is_some() {
        WorktreeActionAvailability::deny(
            unavailable_reason.unwrap_or("Worktree identity or status cannot be verified."),
        )
    } else if has_conflicts {
        WorktreeActionAvailability::deny("Resolve merge conflicts before moving this worktree.")
    } else if operation.is_some() {
        WorktreeActionAvailability::deny("Finish or abort the active Git operation before moving.")
    } else {
        WorktreeActionAvailability::allow()
    };

    let remove = if is_bare {
        WorktreeActionAvailability::deny("Cannot remove a bare repository.")
    } else if is_main {
        WorktreeActionAvailability::deny("The main worktree cannot be removed.")
    } else if is_current {
        WorktreeActionAvailability::deny(
            "Switch to another repository tab before removing this worktree.",
        )
    } else if is_locked {
        WorktreeActionAvailability::deny("Unlock this worktree before removing it.")
    } else if has_invalid_utf8 {
        WorktreeActionAvailability::deny("Worktree path contains invalid UTF-8 bytes.")
    } else if is_missing {
        WorktreeActionAvailability::deny(
            "Worktree directory is missing. Use Prune Worktrees to clean stale metadata.",
        )
    } else if is_inaccessible {
        WorktreeActionAvailability::deny(
            unavailable_reason.unwrap_or("Worktree directory is inaccessible."),
        )
    } else if is_corrupt || unavailable_reason.is_some() {
        WorktreeActionAvailability::deny(
            unavailable_reason.unwrap_or("Worktree identity or status cannot be verified."),
        )
    } else if has_conflicts {
        WorktreeActionAvailability::deny("Resolve merge conflicts before removing this worktree.")
    } else if operation.is_some() {
        WorktreeActionAvailability::deny(
            "Finish or abort the active Git operation before removing.",
        )
    } else if is_dirty {
        WorktreeActionAvailability::deny(
            "Worktree has staged, unstaged, or untracked changes. Clean or stash them first.",
        )
    } else {
        WorktreeActionAvailability::allow()
    };

    let prune = if is_prunable && !is_locked {
        WorktreeActionAvailability::allow()
    } else if is_locked {
        WorktreeActionAvailability::deny("Locked worktrees are protected from pruning.")
    } else {
        WorktreeActionAvailability::deny("This worktree record is not marked prunable.")
    };

    WorktreeActionCapabilities {
        open_in_tab,
        lock,
        unlock,
        move_worktree,
        remove,
        prune,
    }
}

fn assemble_entry(
    rec: RawWorktreeRecord,
    outcome: ProbeOutcome,
    is_first: bool,
    common_dir: &Path,
    current_identity: &WorktreeIdentityInfo,
) -> WorktreeEntry {
    let common_dir_str = simplify_path_key(common_dir);
    let display_path = outcome
        .canonical_path
        .clone()
        .unwrap_or_else(|| simplify_path_key(Path::new(&rec.path)));

    let is_main = outcome.is_main_confirmed.unwrap_or(is_first);
    let is_linked = !is_main;
    let is_current = match (&outcome.canonical_path, &outcome.git_dir) {
        (Some(canon), _) => {
            paths_equal_platform(Path::new(canon), Path::new(&current_identity.root_path))
        }
        (_, Some(gd)) => paths_equal_platform(gd, Path::new(&current_identity.git_dir)),
        _ => paths_equal_platform(
            Path::new(&display_path),
            Path::new(&current_identity.root_path),
        ),
    };

    let raw_head_oid = outcome.head_oid.or(rec.head_oid);
    let is_unborn =
        outcome.is_unborn || (!rec.is_bare && raw_head_oid.as_deref().is_some_and(is_zero_oid));
    let head_oid = if is_unborn {
        None
    } else {
        raw_head_oid.filter(|o| !is_zero_oid(o))
    };
    let short_oid = head_oid.as_deref().map(|o| o[..o.len().min(7)].to_string());

    let branch_ref = rec.branch_ref.clone();
    let head_branch = outcome
        .head_branch
        .or_else(|| branch_ref.as_deref().and_then(short_branch_name));
    let is_detached = !rec.is_bare
        && !is_unborn
        && (rec.is_detached
            || outcome.is_detached
            || (head_oid.is_some() && head_branch.is_none()));

    let has_staged = outcome.staged_count > 0;
    let has_unstaged = outcome.unstaged_count > 0;
    let has_untracked = outcome.untracked_count > 0;
    let has_conflicts = outcome.conflict_count > 0;
    let is_dirty = has_staged || has_unstaged || has_untracked || has_conflicts;
    let is_corrupt = rec.is_corrupt || outcome.is_corrupt;

    let flags = WorktreeStateFlags {
        main: is_main,
        current: is_current,
        bare: rec.is_bare,
        linked: is_linked,
        detached: is_detached,
        unborn: is_unborn,
        locked: rec.is_locked,
        prunable: rec.is_prunable,
        missing: outcome.is_missing,
        inaccessible: outcome.is_inaccessible,
        corrupt: is_corrupt,
        dirty: is_dirty,
        staged: has_staged,
        unstaged: has_unstaged,
        untracked: has_untracked,
        conflicted: has_conflicts,
        operation_in_progress: outcome.operation.is_some(),
        unavailable: outcome.unavailable_reason.is_some(),
    };

    let actions = compute_base_actions(
        is_main,
        is_current,
        rec.is_bare,
        rec.is_locked,
        rec.is_prunable,
        outcome.is_missing,
        outcome.is_inaccessible,
        is_corrupt,
        rec.has_invalid_utf8,
        outcome.unavailable_reason.as_deref(),
        is_dirty,
        has_conflicts,
        outcome.operation,
    );

    WorktreeEntry {
        path: display_path,
        raw_path: rec.path,
        canonical_path: outcome.canonical_path,
        git_dir: outcome.git_dir.map(|p| simplify_path_key(&p)),
        common_dir: common_dir_str,
        is_main,
        is_current,
        is_bare: rec.is_bare,
        is_linked,
        is_open_in_tine: is_current,
        head_oid,
        short_oid,
        head_branch,
        branch_ref,
        is_detached,
        is_unborn,
        is_locked: rec.is_locked,
        lock_reason: rec.lock_reason,
        is_prunable: rec.is_prunable,
        prune_reason: rec.prune_reason,
        is_missing: outcome.is_missing,
        is_inaccessible: outcome.is_inaccessible,
        is_corrupt,
        has_staged,
        has_unstaged,
        has_untracked,
        has_conflicts,
        is_dirty,
        staged_count: outcome.staged_count,
        unstaged_count: outcome.unstaged_count,
        untracked_count: outcome.untracked_count,
        conflict_count: outcome.conflict_count,
        operation_in_progress: outcome.operation,
        unavailable_reason: outcome.unavailable_reason,
        has_invalid_utf8: rec.has_invalid_utf8,
        unknown_fields: rec.unknown_fields,
        flags,
        actions,
    }
}

/// Lists all worktrees belonging to the same shared Git common directory as `repo_path`.
/// Uses bounded concurrency (`4`) and degrades individual probe errors gracefully.
pub async fn list_worktrees(
    runner: &GitCommandRunner,
    repo_path: &Path,
) -> Result<Vec<WorktreeEntry>> {
    let identity = detect_worktree_identity(runner, repo_path).await?;
    let common_dir = PathBuf::from(&identity.common_dir);
    let records = list_worktree_records_raw(runner, repo_path).await?;

    let mut entries = stream::iter(records.into_iter().enumerate().map(|(index, rec)| {
        let common_ref = common_dir.clone();
        let identity_ref = identity.clone();
        async move {
            let outcome = probe_worktree_entry(runner, &rec, &common_ref, index == 0).await;
            assemble_entry(rec, outcome, index == 0, &common_ref, &identity_ref)
        }
    }))
    .buffered(MAX_CONCURRENT_WORKTREE_PROBES)
    .collect::<Vec<_>>()
    .await;

    // Sort main first, then linked worktrees stably by path.
    entries.sort_by(|a, b| b.is_main.cmp(&a.is_main).then_with(|| a.path.cmp(&b.path)));
    Ok(entries)
}

/// Returns paths of any initialized (non-empty directory) submodules inside `wt_path`.
pub(crate) async fn find_initialized_submodules(
    runner: &GitCommandRunner,
    wt_path: &Path,
) -> Result<Vec<String>> {
    let out = runner
        .run_read(wt_path, &["ls-files", "--stage", "-z"])
        .await?;
    let (gitlinks, _) = parse_ls_files_stage_z(&out.stdout);
    let mut initialized = Vec::new();
    for path in gitlinks.keys() {
        let dir = match resolve_safe_submodule_dir(wt_path, path) {
            Ok(d) => d,
            Err(_) => {
                // Fail safe: treat unreadable/unsafe submodule path as protected.
                initialized.push(path.clone());
                continue;
            }
        };
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() => {
                if let Ok(mut it) = fs::read_dir(&dir)
                    && it.next().is_some()
                {
                    initialized.push(path.clone());
                } else if fs::read_dir(&dir).is_err() {
                    initialized.push(path.clone());
                }
            }
            Ok(_) => initialized.push(path.clone()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => initialized.push(path.clone()),
        }
    }
    Ok(initialized)
}

fn build_snapshot(
    entry: &WorktreeEntry,
    ignored_count: usize,
    has_detached_unique_commit: bool,
    initialized_submodules: &[String],
    status_digest: &str,
) -> WorktreeSnapshot {
    let mut sorted_subs = initialized_submodules.to_vec();
    sorted_subs.sort();
    let payload = serde_json::json!([
        entry.common_dir,
        entry.path,
        entry.canonical_path,
        entry.git_dir,
        entry.is_main,
        entry.is_bare,
        entry.head_oid,
        entry.head_branch,
        entry.is_detached,
        entry.is_unborn,
        entry.is_locked,
        entry.lock_reason,
        entry.is_prunable,
        entry.prune_reason,
        entry.is_missing,
        entry.is_inaccessible,
        entry.is_corrupt,
        entry.staged_count,
        entry.unstaged_count,
        entry.untracked_count,
        ignored_count,
        entry.conflict_count,
        entry.operation_in_progress,
        has_detached_unique_commit,
        sorted_subs,
        status_digest,
    ]);
    let snapshot_id = sha256_hex(payload.to_string().as_bytes());
    WorktreeSnapshot {
        repo_identity: entry.common_dir.clone(),
        worktree_path: entry.path.clone(),
        canonical_path: entry.canonical_path.clone(),
        git_dir: entry.git_dir.clone(),
        common_dir: entry.common_dir.clone(),
        is_main: entry.is_main,
        is_bare: entry.is_bare,
        head_oid: entry.head_oid.clone(),
        head_branch: entry.head_branch.clone(),
        is_detached: entry.is_detached,
        is_unborn: entry.is_unborn,
        is_locked: entry.is_locked,
        lock_reason: entry.lock_reason.clone(),
        is_prunable: entry.is_prunable,
        prune_reason: entry.prune_reason.clone(),
        is_missing: entry.is_missing,
        is_inaccessible: entry.is_inaccessible,
        is_corrupt: entry.is_corrupt,
        staged_count: entry.staged_count,
        unstaged_count: entry.unstaged_count,
        untracked_count: entry.untracked_count,
        ignored_count,
        conflict_count: entry.conflict_count,
        operation_kind: entry.operation_in_progress,
        has_detached_unique_commit,
        initialized_submodules: sorted_subs,
        snapshot_id,
    }
}

/// Returns complete worktree inspection details, ignored-file count, submodule checks,
/// detached-commit reachability, removal/move blockers, and snapshot.
pub async fn get_worktree_detail(
    runner: &GitCommandRunner,
    repo_path: &Path,
    target_path: &str,
) -> Result<WorktreeDetail> {
    let entries = list_worktrees(runner, repo_path).await?;
    let target_trimmed = target_path.trim();
    if target_trimmed.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Worktree path cannot be empty.".into(),
        });
    }
    let target_canon =
        fs::canonicalize(target_trimmed).unwrap_or_else(|_| PathBuf::from(target_trimmed));
    let mut entry = entries
        .iter()
        .find(|e| {
            paths_equal_platform(Path::new(&e.path), &target_canon)
                || paths_equal_platform(Path::new(&e.raw_path), Path::new(target_trimmed))
                || e.canonical_path
                    .as_deref()
                    .is_some_and(|c| paths_equal_platform(Path::new(c), &target_canon))
        })
        .cloned()
        .ok_or_else(|| GitError::StaleSnapshot {
            message: format!(
                "Worktree '{target_trimmed}' was not found. Refresh the worktree list."
            ),
        })?;

    let mut head_subject = None;
    if let Some(oid) = entry.head_oid.as_deref()
        && let Ok(out) = runner
            .run_read(repo_path, &["show", "-s", "--format=%s", oid])
            .await
    {
        let subject = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !subject.is_empty() {
            head_subject = Some(subject);
        }
    }

    let mut ignored_count = 0usize;
    let mut has_detached_unique_commit = false;
    let mut initialized_submodule_paths = Vec::new();
    let mut safety_warnings = Vec::new();
    let mut removal_blockers = Vec::new();
    let mut move_blockers = Vec::new();

    if let Some(reason) = &entry.unavailable_reason {
        safety_warnings.push(reason.clone());
    }
    if !entry.unknown_fields.is_empty() {
        safety_warnings.push(format!(
            "Ignored unrecognized porcelain field(s): {}",
            entry.unknown_fields.join(", ")
        ));
    }

    // Moving an outer worktree would leave nested worktrees registered at
    // their old locations, even when ignored by the outer checkout.
    if entries.iter().any(|other| {
        let root = Path::new(&entry.path);
        let path = Path::new(&other.path);
        !paths_equal_platform(root, path)
            && path
                .ancestors()
                .skip(1)
                .any(|parent| paths_equal_platform(root, parent))
    }) {
        let message = "Another registered worktree is nested inside this directory. Move it first.";
        move_blockers.push(message.into());
        removal_blockers.push(message.into());
    }

    let accessible_valid = !entry.is_bare
        && !entry.is_missing
        && !entry.is_inaccessible
        && !entry.is_corrupt
        && entry.unavailable_reason.is_none()
        && !entry.has_invalid_utf8;

    let mut status_digest = String::new();
    let mut deep_status_failed = entry.unavailable_reason.is_some();
    if accessible_valid {
        let wt_dir = Path::new(entry.canonical_path.as_deref().unwrap_or(&entry.path));
        // Independently detect ignored files (normal `git status` omits them, yet `git worktree remove`
        // may delete ignored files in some cases).
        match runner
            .run_read(
                wt_dir,
                &[
                    "status",
                    "--porcelain=v2",
                    "-z",
                    "-uall",
                    "--ignored=matching",
                    "--ignore-submodules=none",
                    "--branch",
                ],
            )
            .await
        {
            Ok(out) => {
                status_digest = sha256_hex(&out.stdout);
                let counts = parse_status_v2_counts_with_ignored(&out.stdout);
                entry.staged_count = counts.staged_count;
                entry.unstaged_count = counts.unstaged_count;
                entry.untracked_count = counts.untracked_count;
                entry.conflict_count = counts.conflict_count;
                entry.has_staged = counts.staged_count > 0;
                entry.has_unstaged = counts.unstaged_count > 0;
                entry.has_untracked = counts.untracked_count > 0;
                entry.has_conflicts = counts.conflict_count > 0;
                entry.is_dirty = entry.has_staged
                    || entry.has_unstaged
                    || entry.has_untracked
                    || entry.has_conflicts;
                ignored_count = counts.ignored_count;
            }
            Err(err) => {
                deep_status_failed = true;
                let msg = format!(
                    "Unable to verify ignored files and working tree status: {}",
                    redact_text(&err.to_serializable().message)
                );
                safety_warnings.push(msg.clone());
                entry.unavailable_reason = Some(msg);
                entry.flags.unavailable = true;
            }
        }

        // Git can delete local edits hidden by these index flags even without
        // --force. Absent skip-worktree files are normal in sparse checkouts.
        match runner.run_read(wt_dir, &["ls-files", "-v", "-z"]).await {
            Ok(out) => {
                let hidden = out.stdout.split(|b| *b == 0).any(|record| {
                    let Some(&tag) = record.first() else { return false; };
                    if tag != b'S' && !tag.is_ascii_lowercase() { return false; }
                    let Some(path) = record.get(2..).and_then(|p| std::str::from_utf8(p).ok()) else {
                        return true;
                    };
                    !matches!(fs::symlink_metadata(wt_dir.join(path)), Err(err) if err.kind() == std::io::ErrorKind::NotFound)
                });
                if hidden {
                    removal_blockers.push("Files marked assume-unchanged or skip-worktree may contain hidden edits. Review the files and clear these index flags before removal.".into());
                }
            }
            Err(_) => {
                removal_blockers.push("Unable to check for files hidden by Git index flags.".into())
            }
        }

        match find_initialized_submodules(runner, wt_dir).await {
            Ok(subs) => {
                initialized_submodule_paths = subs;
            }
            Err(err) => {
                deep_status_failed = true;
                safety_warnings.push(format!(
                    "Unable to check submodules inside worktree: {}",
                    redact_text(&err.to_serializable().message)
                ));
            }
        }

        has_detached_unique_commit = check_detached_unique_commit(
            runner,
            wt_dir,
            entry.head_oid.as_deref(),
            entry.is_detached,
        )
        .await;
    }

    let has_ignored_files = ignored_count > 0;
    let has_initialized_submodules = !initialized_submodule_paths.is_empty();

    // Populate structured blocker lists for clear UI display AND backend enforcement.
    if entry.is_bare {
        removal_blockers.push("Bare repositories cannot be removed as a worktree.".into());
        move_blockers.push("Bare repositories cannot be moved as a worktree.".into());
    }
    if entry.is_main {
        removal_blockers.push("The main worktree cannot be removed.".into());
        move_blockers.push("Git does not allow moving the main worktree.".into());
    }
    if entry.is_current {
        removal_blockers.push("This worktree is currently active in Tine.".into());
        move_blockers.push("This worktree is currently active in Tine.".into());
    }
    if entry.is_locked {
        let detail = entry
            .lock_reason
            .as_deref()
            .map(|r| format!("Worktree is locked: {r}"))
            .unwrap_or_else(|| "Worktree is locked.".into());
        removal_blockers.push(detail.clone());
        move_blockers.push(detail);
    }
    if entry.has_invalid_utf8 {
        removal_blockers.push("Worktree path contains invalid UTF-8 bytes.".into());
        move_blockers.push("Worktree path contains invalid UTF-8 bytes.".into());
    }
    if entry.is_missing {
        removal_blockers.push(
            "Worktree directory is missing. Use Prune Worktrees to remove stale metadata.".into(),
        );
        move_blockers.push("Worktree directory is missing.".into());
    }
    if entry.is_inaccessible {
        let msg = entry
            .unavailable_reason
            .clone()
            .unwrap_or_else(|| "Worktree directory is inaccessible.".into());
        removal_blockers.push(msg.clone());
        move_blockers.push(msg);
    }
    if entry.is_corrupt {
        let msg = entry.unavailable_reason.clone().unwrap_or_else(|| {
            "Worktree metadata is corrupt or does not match this repository.".into()
        });
        removal_blockers.push(msg.clone());
        move_blockers.push(msg);
    }
    if deep_status_failed {
        let msg = "Worktree safety state could not be fully verified.".to_string();
        removal_blockers.push(msg.clone());
        move_blockers.push(msg);
    }
    if entry.has_conflicts {
        removal_blockers.push(format!(
            "Worktree has {} unresolved conflict(s).",
            entry.conflict_count
        ));
        move_blockers.push(format!(
            "Worktree has {} unresolved conflict(s).",
            entry.conflict_count
        ));
    }
    if let Some(op) = entry.operation_in_progress {
        let msg = format!("Git operation in progress ({op:?}). Finish or abort it first.");
        removal_blockers.push(msg.clone());
        move_blockers.push(msg);
    }
    if entry.has_staged {
        removal_blockers.push(format!(
            "Worktree has {} staged change(s).",
            entry.staged_count
        ));
    }
    if entry.has_unstaged {
        removal_blockers.push(format!(
            "Worktree has {} unstaged modification(s).",
            entry.unstaged_count
        ));
    }
    if entry.has_untracked {
        removal_blockers.push(format!(
            "Worktree has {} untracked file(s).",
            entry.untracked_count
        ));
    }
    if has_ignored_files {
        removal_blockers.push(format!(
            "Worktree contains {} Git-ignored file(s) or directory entry/entries that could be deleted by Git. Back them up or remove them first.",
            ignored_count
        ));
    }
    if has_detached_unique_commit {
        let msg = "Detached HEAD commit is not reachable from any branch, tag, or remote ref. Create a branch to preserve it before removing.".to_string();
        removal_blockers.push(msg.clone());
        safety_warnings.push(msg);
    }
    if has_initialized_submodules {
        let list = initialized_submodule_paths.join(", ");
        removal_blockers.push(format!(
            "Worktree contains initialized submodule(s): {list}. Back up and deinitialize them first."
        ));
        move_blockers.push(format!(
            "Git cannot move a worktree containing initialized submodule(s): {list}."
        ));
    }
    if entry.is_dirty && move_blockers.is_empty() {
        safety_warnings.push(
            "Worktree has uncommitted changes. Review them carefully before moving the directory."
                .into(),
        );
    }

    // Recompute actions from the deep inspection.
    entry.actions = compute_base_actions(
        entry.is_main,
        entry.is_current,
        entry.is_bare,
        entry.is_locked,
        entry.is_prunable,
        entry.is_missing,
        entry.is_inaccessible,
        entry.is_corrupt,
        entry.has_invalid_utf8,
        entry.unavailable_reason.as_deref(),
        entry.is_dirty,
        entry.has_conflicts,
        entry.operation_in_progress,
    );
    if !removal_blockers.is_empty() {
        entry.actions.remove = WorktreeActionAvailability::deny(&removal_blockers[0]);
    }
    if !move_blockers.is_empty() {
        entry.actions.move_worktree = WorktreeActionAvailability::deny(&move_blockers[0]);
    }

    let snapshot = build_snapshot(
        &entry,
        ignored_count,
        has_detached_unique_commit,
        &initialized_submodule_paths,
        &status_digest,
    );

    let identity = detect_worktree_identity(runner, repo_path).await?;
    let common_dir_matches_repo = paths_equal_platform(
        Path::new(&entry.common_dir),
        Path::new(&identity.common_dir),
    );

    Ok(WorktreeDetail {
        entry,
        head_subject,
        ignored_count,
        has_ignored_files,
        has_detached_unique_commit,
        has_initialized_submodules,
        initialized_submodule_paths,
        removal_blockers,
        move_blockers,
        safety_warnings,
        snapshot,
        common_dir_matches_repo,
    })
}

/// Validates the optional `--expire` policy for `git worktree prune`.
/// Only `None` (Git's default `gc.worktreePruneExpire`) or `"now"` is accepted.
pub fn validate_prune_expire(expire: Option<&str>) -> Result<Option<&'static str>> {
    match expire.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some("now") => Ok(Some("now")),
        Some(other) => Err(GitError::InvalidInput {
            message: format!(
                "Unsupported prune expiry policy '{other}'. Choose default policy or 'now'."
            ),
        }),
    }
}

/// Previews stale worktree metadata entries that `git worktree prune` would remove,
/// alongside protected entries (locked, inaccessible, missing-not-yet-expired).
pub async fn preview_prune(
    runner: &GitCommandRunner,
    repo_path: &Path,
    expire: Option<&str>,
) -> Result<WorktreePrunePreview> {
    let expire_arg = validate_prune_expire(expire)?;
    let identity = detect_worktree_identity(runner, repo_path).await?;
    let worktrees = list_worktrees(runner, repo_path).await?;

    // Standalone worktree prune does not apply gc.worktreePruneExpire.
    // Always pass an explicit expiry, including in dry-run mode.
    let configured_expire = runner
        .run_read(repo_path, &["config", "--get", "gc.worktreePruneExpire"])
        .await
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());

    let policy = expire_arg
        .or(configured_expire.as_deref())
        .unwrap_or("3.months.ago");
    let effective_expire_label = match expire_arg {
        Some("now") => "now (expire immediately)".to_string(),
        _ => format!("gc.worktreePruneExpire = {policy}"),
    };
    let expiry = format!("--expire={policy}");
    let args = ["worktree", "prune", "--dry-run", "--verbose", &expiry];
    let out = runner.run_read(repo_path, &args).await?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = out.stderr.as_str();
    let combined = if stdout.trim().is_empty() {
        stderr.to_string()
    } else if stderr.trim().is_empty() {
        stdout.into_owned()
    } else {
        format!("{stdout}\n{stderr}")
    };

    // Map known admin dir names -> worktree entries so we can display real paths.
    let mut path_by_admin: BTreeMap<String, &WorktreeEntry> = BTreeMap::new();
    for wt in &worktrees {
        if let Some(gd) = &wt.git_dir
            && let Some(name) = Path::new(gd).file_name()
        {
            path_by_admin.insert(format!("worktrees/{}", name.to_string_lossy()), wt);
        }
    }

    let parsed_lines = parse_worktree_prune_verbose(&combined);
    if parsed_lines.len() != combined.lines().filter(|s| !s.trim().is_empty()).count() {
        return Err(GitError::InvalidInput {
            message: "Git returned unexpected prune output. Check the command log before retrying."
                .into(),
        });
    }
    let mut candidates = Vec::new();
    let mut candidate_paths = HashSet::new();
    for line in parsed_lines {
        let matched = line
            .admin_dir
            .as_deref()
            .and_then(|key| path_by_admin.get(key))
            .copied();
        let wt_path = matched.map(|w| w.path.clone()).or_else(|| {
            // Missing worktrees have no live git_dir probe.
            let admin = Path::new(&identity.common_dir).join(line.admin_dir.as_deref()?);
            let file = linked_gitfile(&admin)?;
            Some(simplify_path_key(file.parent()?))
        });
        let matched = matched.or_else(|| {
            let target = Path::new(wt_path.as_deref()?);
            worktrees
                .iter()
                .find(|wt| paths_equal_platform(Path::new(&wt.path), target))
        });
        if let Some(p) = matched.map(|wt| &wt.path).or(wt_path.as_ref()) {
            candidate_paths.insert(p.clone());
        }
        candidates.push(WorktreePruneCandidate {
            worktree_path: wt_path,
            admin_dir: line.admin_dir,
            reason: line.reason,
            is_locked: matched.is_some_and(|w| w.is_locked),
            lock_reason: matched.and_then(|w| w.lock_reason.clone()),
            is_missing: matched.is_some_and(|w| w.is_missing),
            is_inaccessible: matched.is_some_and(|w| w.is_inaccessible),
            is_corrupt: matched.is_some_and(|w| w.is_corrupt),
            is_prunable: true,
            raw_line: line.raw_line,
        });
    }

    let mut protected_entries = Vec::new();
    for wt in &worktrees {
        if candidate_paths.contains(&wt.path) {
            continue;
        }
        if wt.is_locked && (wt.is_missing || wt.is_prunable || wt.is_inaccessible || wt.is_corrupt)
        {
            protected_entries.push(WorktreePruneCandidate {
                worktree_path: Some(wt.path.clone()),
                admin_dir: wt
                    .git_dir
                    .as_deref()
                    .and_then(|gd| Path::new(gd).file_name())
                    .map(|n| format!("worktrees/{}", n.to_string_lossy())),
                reason: wt
                    .lock_reason
                    .as_deref()
                    .map(|r| format!("Protected by lock: {r}"))
                    .unwrap_or_else(|| "Protected by lock".into()),
                is_locked: true,
                lock_reason: wt.lock_reason.clone(),
                is_missing: wt.is_missing,
                is_inaccessible: wt.is_inaccessible,
                is_corrupt: wt.is_corrupt,
                is_prunable: wt.is_prunable,
                raw_line: wt.path.clone(),
            });
        } else if wt.is_missing || wt.is_inaccessible || wt.is_corrupt || wt.is_prunable {
            protected_entries.push(WorktreePruneCandidate {
                worktree_path: Some(wt.path.clone()),
                admin_dir: wt
                    .git_dir
                    .as_deref()
                    .and_then(|gd| Path::new(gd).file_name())
                    .map(|n| format!("worktrees/{}", n.to_string_lossy())),
                reason: wt
                    .prune_reason
                    .clone()
                    .or_else(|| wt.unavailable_reason.clone())
                    .unwrap_or_else(|| {
                        "Not selected for pruning under current expire policy.".into()
                    }),
                is_locked: false,
                lock_reason: None,
                is_missing: wt.is_missing,
                is_inaccessible: wt.is_inaccessible,
                is_corrupt: wt.is_corrupt,
                is_prunable: wt.is_prunable,
                raw_line: wt.path.clone(),
            });
        }
    }

    let mut warnings = Vec::new();
    if !candidates.is_empty() {
        warnings.push(
            "Pruning removes Git administrative records under the shared .git/worktrees directory, NOT files on disk. If a worktree lives on a disconnected removable drive or offline network share, lock it or cancel pruning instead."
                .into(),
        );
        warnings.push(
            "`git worktree prune` operates across the entire shared repository (all stale records matching the expiry policy)."
                .into(),
        );
    }

    let snapshot_payload = serde_json::json!([
        identity.common_dir,
        expire_arg,
        policy,
        candidates
            .iter()
            .map(|c| (
                &c.admin_dir,
                &c.worktree_path,
                &c.reason,
                c.is_locked,
                c.is_missing,
                c.is_corrupt,
                c.is_inaccessible
            ))
            .collect::<Vec<_>>(),
        protected_entries
            .iter()
            .map(|p| (&p.worktree_path, p.is_locked, p.is_missing, p.is_prunable))
            .collect::<Vec<_>>(),
    ]);
    let snapshot_id = sha256_hex(snapshot_payload.to_string().as_bytes());

    Ok(WorktreePrunePreview {
        common_dir: identity.common_dir,
        expire: Some(policy.to_string()),
        effective_expire_label,
        candidates,
        protected_entries,
        snapshot_id,
        warnings,
    })
}

/// Validates target path against the repository's existing worktrees and Git metadata dirs.
pub async fn validate_worktree_destination(
    runner: &GitCommandRunner,
    repo_path: &Path,
    raw_target: &str,
    allow_empty_existing_dir: bool,
) -> Result<(PathBuf, WorktreeIdentityInfo)> {
    let identity = detect_worktree_identity(runner, repo_path).await?;
    let records = list_worktree_records_raw(runner, repo_path).await?;
    let existing: Vec<PathBuf> = records
        .into_iter()
        .filter(|r| !r.path.is_empty())
        .map(|r| PathBuf::from(r.path))
        .collect();
    let resolved = validate_target_path(
        raw_target,
        &existing,
        Path::new(&identity.git_dir),
        Path::new(&identity.common_dir),
        allow_empty_existing_dir,
    )?;
    Ok((resolved, identity))
}
