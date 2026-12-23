use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::State;
use tine_git::error::{GitError, SerializableError};
use tine_git::worktree::{
    self, WORKTREE_CREATE_TIMEOUT, WorktreeActionAvailability, WorktreeActionResult,
    WorktreeCreatePreview, WorktreeCreateRequest, WorktreeDetail, WorktreeEntry,
    WorktreePrunePreview, WorktreePruneResult, WorktreeSnapshot,
};
use tokio::sync::watch;

use crate::state::AppState;

struct WorktreeTaskGuard {
    state: Arc<AppState>,
    task_id: String,
    rx: watch::Receiver<bool>,
}

impl WorktreeTaskGuard {
    fn new(
        state: Arc<AppState>,
        repo_id: &str,
        task_id: String,
    ) -> Result<Self, SerializableError> {
        if task_id.trim().is_empty() || task_id.len() > 128 {
            return Err(GitError::InvalidInput {
                message: "Invalid worktree task identifier.".into(),
            }
            .to_serializable());
        }
        let rx = state.register_task_for_repo(&task_id, Some(repo_id));
        Ok(Self { state, task_id, rx })
    }

    fn receiver(&self) -> watch::Receiver<bool> {
        self.rx.clone()
    }
}

impl Drop for WorktreeTaskGuard {
    fn drop(&mut self) {
        self.state.finish_task(&self.task_id);
    }
}

fn enrich_entry_open_state(
    entry: &mut WorktreeEntry,
    open_paths: &[PathBuf],
) -> (Option<String>, Option<String>) {
    let entry_path = Path::new(entry.canonical_path.as_deref().unwrap_or(&entry.path));
    let exact_open = open_paths
        .iter()
        .any(|p| worktree::paths_equal_platform(p, entry_path));
    let nested_open = open_paths.iter().find(|p| {
        !worktree::paths_equal_platform(p, entry_path)
            && worktree::paths_overlap_platform(p, entry_path)
    });

    entry.is_open_in_tine = exact_open || entry.is_current;

    let mut extra_move_blocker = None;
    let mut extra_remove_blocker = None;

    if !entry.is_current && exact_open {
        let msg = "This worktree is open in another Tine tab. Close that tab first.";
        if entry.actions.move_worktree.enabled {
            entry.actions.move_worktree = WorktreeActionAvailability::deny(msg);
        }
        if entry.actions.remove.enabled {
            entry.actions.remove = WorktreeActionAvailability::deny(msg);
        }
        extra_move_blocker = Some(msg.to_string());
        extra_remove_blocker = Some(msg.to_string());
    } else if !entry.is_current
        && let Some(nested) = nested_open
    {
        let msg = format!(
            "An open Tine tab overlaps this worktree ('{}'). Close that tab first.",
            nested.display()
        );
        if entry.actions.move_worktree.enabled {
            entry.actions.move_worktree = WorktreeActionAvailability::deny(&msg);
        }
        if entry.actions.remove.enabled {
            entry.actions.remove = WorktreeActionAvailability::deny(&msg);
        }
        extra_move_blocker = Some(msg.clone());
        extra_remove_blocker = Some(msg);
    }
    (extra_move_blocker, extra_remove_blocker)
}

#[tauri::command]
pub async fn list_worktrees(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<Vec<WorktreeEntry>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    let mut entries = worktree::list_worktrees(&runner, &repo_path)
        .await
        .map_err(|e| e.to_serializable())?;
    let open_paths = state.open_repo_paths();
    for entry in &mut entries {
        enrich_entry_open_state(entry, &open_paths);
    }
    Ok(entries)
}

#[tauri::command]
pub async fn get_worktree_detail(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
) -> Result<WorktreeDetail, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    let mut detail = worktree::get_worktree_detail(&runner, &repo_path, &path)
        .await
        .map_err(|e| e.to_serializable())?;
    let open_paths = state.open_repo_paths();
    let (extra_move, extra_remove) = enrich_entry_open_state(&mut detail.entry, &open_paths);
    if let Some(msg) = extra_move
        && !detail.move_blockers.contains(&msg)
    {
        detail.move_blockers.push(msg);
    }
    if let Some(msg) = extra_remove
        && !detail.removal_blockers.contains(&msg)
    {
        detail.removal_blockers.push(msg);
    }
    Ok(detail)
}

#[tauri::command]
pub async fn suggest_worktree_path(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    branch_or_ref: String,
) -> Result<String, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    let identity = worktree::detect_worktree_identity(&runner, &repo_path)
        .await
        .map_err(|e| e.to_serializable())?;
    Ok(worktree::suggest_worktree_path(
        Path::new(&identity.root_path),
        Path::new(&identity.common_dir),
        identity.is_bare,
        &branch_or_ref,
    ))
}

#[tauri::command]
pub async fn preview_create_worktree(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: WorktreeCreateRequest,
) -> Result<WorktreeCreatePreview, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    worktree::preview_create_worktree(&runner, &repo_path, &request)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn create_worktree(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: WorktreeCreateRequest,
    expected_preview: WorktreeCreatePreview,
    task_id: String,
) -> Result<WorktreeActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    let (resolved_target, _) =
        worktree::validate_worktree_destination(&runner, &repo_path, &request.target_path, true)
            .await
            .map_err(|e| e.to_serializable())?;

    let _lease = Arc::clone(&state).try_acquire_worktree_lease(
        &repo_id,
        std::slice::from_ref(&resolved_target),
        &[],
    )?;
    let task = WorktreeTaskGuard::new(Arc::clone(&state), &repo_id, task_id)?;
    worktree::ops::create_worktree_checked(
        &runner,
        &repo_path,
        &request,
        Some(&expected_preview),
        WORKTREE_CREATE_TIMEOUT,
        Some(task.receiver()),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn lock_worktree(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    reason: Option<String>,
    expected_snapshot: WorktreeSnapshot,
) -> Result<WorktreeActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let target_path = PathBuf::from(path.trim());
    if expected_snapshot.worktree_path.trim().is_empty()
        || !worktree::paths_equal_platform(
            Path::new(&expected_snapshot.worktree_path),
            &target_path,
        )
    {
        return Err(GitError::StaleSnapshot {
            message: "Worktree snapshot does not match the requested worktree path.".into(),
        }
        .to_serializable());
    }
    let _lease = Arc::clone(&state).try_acquire_worktree_lease(&repo_id, &[], &[])?;
    let runner = state.runner();
    worktree::lock_worktree(&runner, &repo_path, &expected_snapshot, reason.as_deref())
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn unlock_worktree(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    expected_snapshot: WorktreeSnapshot,
) -> Result<WorktreeActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let target_path = PathBuf::from(path.trim());
    if expected_snapshot.worktree_path.trim().is_empty()
        || !worktree::paths_equal_platform(
            Path::new(&expected_snapshot.worktree_path),
            &target_path,
        )
    {
        return Err(GitError::StaleSnapshot {
            message: "Worktree snapshot does not match the requested worktree path.".into(),
        }
        .to_serializable());
    }
    let _lease = Arc::clone(&state).try_acquire_worktree_lease(&repo_id, &[], &[])?;
    let runner = state.runner();
    worktree::unlock_worktree(&runner, &repo_path, &expected_snapshot)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn move_worktree(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    target_path: String,
    expected_snapshot: WorktreeSnapshot,
) -> Result<WorktreeActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let source_pb = PathBuf::from(path.trim());
    if expected_snapshot.worktree_path.trim().is_empty()
        || !worktree::paths_equal_platform(Path::new(&expected_snapshot.worktree_path), &source_pb)
    {
        return Err(GitError::StaleSnapshot {
            message: "Worktree snapshot does not match the source worktree path.".into(),
        }
        .to_serializable());
    }
    let runner = state.runner();
    let (resolved_target, _) =
        worktree::validate_worktree_destination(&runner, &repo_path, &target_path, false)
            .await
            .map_err(|e| e.to_serializable())?;

    let reserved = [source_pb.clone(), resolved_target.clone()];
    let reject_open = [source_pb, resolved_target.clone()];
    let _lease =
        Arc::clone(&state).try_acquire_worktree_lease(&repo_id, &reserved, &reject_open)?;

    let reserved_target = tine_git::submodule::path::simplify_path_key(&resolved_target);
    let mut result =
        worktree::move_worktree(&runner, &repo_path, &expected_snapshot, &reserved_target)
            .await
            .map_err(|e| e.to_serializable())?;

    // Migrate repos.json entries after Git succeeds. Never report the Git move
    // as failed if only the configuration migration fails.
    if let Some(new_path) = result.new_path.clone() {
        let old_path = result.path.clone();
        match state.config_store() {
            Ok(store) => {
                let migration = tokio::task::spawn_blocking(move || {
                    store.migrate_repo_path(&old_path, &new_path)
                })
                .await;
                match migration {
                    Ok(Ok(outcome)) => {
                        if !outcome.skipped_conflicts.is_empty() {
                            result.warnings.push(format!(
                                "Existing target settings were kept without overwriting for: {}.",
                                outcome.skipped_conflicts.join(", ")
                            ));
                        }
                    }
                    Ok(Err(err)) => {
                        result.config_migration_failed = true;
                        result.config_migration_error = Some(err.to_string());
                        result.warnings.push(format!(
                            "Git moved the worktree successfully, but Tine could not update saved settings ({err}). Re-open the moved path and verify proxy/favorite settings."
                        ));
                        result.message = format!(
                            "Moved worktree to '{}', but failed to update saved configuration.",
                            result.new_path.as_deref().unwrap_or("")
                        );
                    }
                    Err(err) => {
                        result.config_migration_failed = true;
                        result.config_migration_error = Some(err.to_string());
                        result.warnings.push(format!(
                            "Git moved the worktree successfully, but configuration migration did not complete ({err})."
                        ));
                    }
                }
            }
            Err(err) => {
                result.config_migration_failed = true;
                result.config_migration_error = Some(err.to_string());
                result.warnings.push(
                    "Git moved the worktree successfully, but repository settings store is unavailable."
                        .into(),
                );
            }
        }
    }

    Ok(result)
}

#[tauri::command]
pub async fn remove_worktree(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    expected_snapshot: WorktreeSnapshot,
) -> Result<WorktreeActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let target_pb = PathBuf::from(path.trim());
    if expected_snapshot.worktree_path.trim().is_empty()
        || !worktree::paths_equal_platform(Path::new(&expected_snapshot.worktree_path), &target_pb)
    {
        return Err(GitError::StaleSnapshot {
            message: "Worktree snapshot does not match the requested worktree path.".into(),
        }
        .to_serializable());
    }
    let _lease = Arc::clone(&state).try_acquire_worktree_lease(
        &repo_id,
        std::slice::from_ref(&target_pb),
        std::slice::from_ref(&target_pb),
    )?;
    let runner = state.runner();
    let mut result = worktree::remove_worktree(&runner, &repo_path, &expected_snapshot)
        .await
        .map_err(|e| e.to_serializable())?;

    let removed_path = result.path.clone();
    if let Ok(store) = state.config_store() {
        let cleanup =
            tokio::task::spawn_blocking(move || store.remove_stale_repo_path(&removed_path)).await;
        match cleanup {
            Ok(Ok(outcome)) => {
                if !outcome.skipped_conflicts.is_empty() {
                    result.warnings.push(format!(
                        "Preserved unknown extension fields for the removed path: {}.",
                        outcome.skipped_conflicts.join(", ")
                    ));
                }
            }
            Ok(Err(err)) => {
                result.warnings.push(format!(
                    "Worktree was removed cleanly, but saved config entries could not be cleaned up ({err})."
                ));
            }
            Err(err) => {
                result.warnings.push(format!(
                    "Worktree was removed cleanly, but saved config cleanup failed ({err})."
                ));
            }
        }
    }

    Ok(result)
}

#[tauri::command]
pub async fn preview_prune_worktrees(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    expire: Option<String>,
) -> Result<WorktreePrunePreview, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    worktree::preview_prune(&runner, &repo_path, expire.as_deref())
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn prune_worktrees(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    expire: Option<String>,
    expected_snapshot_id: String,
) -> Result<WorktreePruneResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    let preview = worktree::preview_prune(&runner, &repo_path, expire.as_deref())
        .await
        .map_err(|e| e.to_serializable())?;
    if preview.snapshot_id != expected_snapshot_id {
        return Err(GitError::StaleSnapshot {
            message: "Prune candidates changed. Review a fresh preview.".into(),
        }
        .to_serializable());
    }
    let paths: Vec<PathBuf> = preview
        .candidates
        .iter()
        .filter_map(|candidate| candidate.worktree_path.as_ref().map(PathBuf::from))
        .collect();
    let _lease = Arc::clone(&state).try_acquire_worktree_lease(&repo_id, &paths, &paths)?;
    worktree::prune_worktrees(
        &runner,
        &repo_path,
        &expected_snapshot_id,
        expire.as_deref(),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn verify_worktree_open_path(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
) -> Result<String, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    worktree::verify_worktree_open_path(&runner, &repo_path, &path)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn cancel_worktree_task(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
) -> bool {
    state.cancel_task_for_repo(&repo_id, &task_id)
}
