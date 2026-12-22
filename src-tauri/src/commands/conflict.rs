use std::sync::Arc;

use tauri::State;
use tine_git::conflict::{
    ConflictFile, ConflictSide, MergeDocument, ResolveConflictResult, SaveConflictRequest,
    SaveConflictResult,
};
use tine_git::error::SerializableError;

use crate::state::AppState;

#[tauri::command]
pub async fn get_conflict_file(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
) -> Result<ConflictFile, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let runner = state.runner();
    tine_git::conflict::get_conflict_file(
        &runner,
        &ctx.handle,
        &workdir,
        &ctx.canonical_git_dir,
        &path,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_conflict_merge_document(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    use_worktree: Option<bool>,
) -> Result<MergeDocument, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let runner = state.runner();
    tine_git::conflict::get_conflict_merge_document(
        &runner,
        &ctx.handle,
        &workdir,
        &ctx.canonical_git_dir,
        &path,
        use_worktree.unwrap_or(true),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn save_conflict_result(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: SaveConflictRequest,
) -> Result<SaveConflictResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    tine_git::conflict::save_conflict_result(
        &runner,
        &ctx.handle,
        &workdir,
        &ctx.canonical_git_dir,
        &request,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn resolve_conflict(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    snapshot_id: String,
    confirm_unresolved: Option<bool>,
) -> Result<ResolveConflictResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    tine_git::conflict::resolve_conflict_current(
        &runner,
        &ctx.handle,
        &workdir,
        &ctx.canonical_git_dir,
        &path,
        &snapshot_id,
        confirm_unresolved.unwrap_or(false),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn resolve_conflict_with_side(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    snapshot_id: String,
    side: ConflictSide,
) -> Result<ResolveConflictResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    tine_git::conflict::resolve_conflict_with_side(
        &runner,
        &ctx.handle,
        &workdir,
        &ctx.canonical_git_dir,
        &path,
        &snapshot_id,
        side,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn resolve_conflict_as_deleted(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    snapshot_id: String,
) -> Result<ResolveConflictResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    tine_git::conflict::resolve_conflict_as_deleted(
        &runner,
        &ctx.handle,
        &workdir,
        &ctx.canonical_git_dir,
        &path,
        &snapshot_id,
    )
    .await
    .map_err(|e| e.to_serializable())
}
