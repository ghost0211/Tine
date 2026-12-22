use std::path::PathBuf;
use std::sync::Arc;

use tauri::State;
use tine_git::commit_operation::{
    CommitOperationPreview, CommitOperationPreviewRequest, CommitOperationRequest,
    CommitOperationResult, execute_commit_operation as run_commit_operation,
    preview_commit_operation as run_preview_commit_operation,
};
use tine_git::error::{GitError, SerializableError};

use crate::state::AppState;

#[tauri::command]
pub async fn preview_commit_operation(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: CommitOperationPreviewRequest,
) -> Result<CommitOperationPreview, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.handle.workdir().map(PathBuf::from);
    let runner = state.runner();
    let session_active = ctx.rebase_runtime().is_some();
    run_preview_commit_operation(
        &runner,
        &ctx.handle,
        workdir.as_deref(),
        &ctx.canonical_git_dir,
        &request,
        session_active,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn execute_commit_operation(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: CommitOperationRequest,
) -> Result<CommitOperationResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    if ctx.rebase_runtime().is_some() {
        return Err(GitError::InvalidInput {
            message: "An interactive rebase editor session is active. Finish or cancel it first."
                .into(),
        }
        .to_serializable());
    }
    let _guard = ctx.try_write_owned()?;
    if ctx.rebase_runtime().is_some() {
        return Err(GitError::StaleSnapshot {
            message: "An interactive rebase editor session started before this operation ran."
                .into(),
        }
        .to_serializable());
    }
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let runner = state.runner();
    run_commit_operation(
        &runner,
        &ctx.handle,
        &workdir,
        &ctx.canonical_git_dir,
        &request,
        false,
    )
    .await
    .map_err(|e| e.to_serializable())
}
