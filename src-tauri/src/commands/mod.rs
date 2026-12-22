use std::path::PathBuf;
use std::sync::Arc;

use tauri::State;
use tine_git::cli::detect_git;
use tine_git::cli::status::get_status as cli_get_status;
use tine_git::error::SerializableError;
use tine_git::types::{CommandLogEntry, GitEnvironment, GraphPage, GraphQuery, StatusSummary};

use crate::state::{AppState, OpenedRepo};

const DEFAULT_PAGE_SIZE: usize = 200;

#[tauri::command]
pub async fn detect_git_env(
    state: State<'_, Arc<AppState>>,
    custom_path: Option<String>,
) -> Result<GitEnvironment, SerializableError> {
    let custom_pb = custom_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let env = detect_git(custom_pb.as_deref())
        .await
        .map_err(|e| e.to_serializable())?;
    if env.supported {
        state.set_git_executable(PathBuf::from(&env.executable));
    }
    Ok(env)
}

#[tauri::command]
pub async fn open_repo(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<OpenedRepo, SerializableError> {
    let state = Arc::clone(&state);
    let path_buf = PathBuf::from(path.trim());
    tokio::task::spawn_blocking(move || state.open_repo(&path_buf))
        .await
        .map_err(|e| tine_git::error::GitError::Internal(e.to_string()).to_serializable())?
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn close_repo(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<(), SerializableError> {
    state.close_repo(&repo_id);
    Ok(())
}

#[tauri::command]
pub async fn get_repo_overview(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<OpenedRepo, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    tokio::task::spawn_blocking(move || {
        let info = ctx.handle.repo_info()?;
        let refs = ctx.handle.list_refs()?;
        Ok::<OpenedRepo, tine_git::error::GitError>(OpenedRepo {
            repo_id: ctx.repo_id.clone(),
            info,
            refs,
        })
    })
    .await
    .map_err(|e| tine_git::error::GitError::Internal(e.to_string()).to_serializable())?
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_status(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<StatusSummary, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let Some(workdir) = ctx.handle.workdir().map(PathBuf::from) else {
        return Ok(StatusSummary::default());
    };
    let runner = state.runner();
    cli_get_status(&runner, &workdir)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn start_graph_session(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    query: Option<GraphQuery>,
    page_size: Option<usize>,
) -> Result<GraphPage, SerializableError> {
    let session = state
        .create_graph_session(&repo_id, query.unwrap_or_default())
        .map_err(|e| e.to_serializable())?;
    session
        .next_page(page_size.unwrap_or(DEFAULT_PAGE_SIZE))
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_graph_next_page(
    state: State<'_, Arc<AppState>>,
    session_id: String,
    page_size: Option<usize>,
) -> Result<GraphPage, SerializableError> {
    let session = state
        .get_graph_session(&session_id)
        .map_err(|e| e.to_serializable())?;
    session
        .next_page(page_size.unwrap_or(DEFAULT_PAGE_SIZE))
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn get_command_log(state: State<'_, Arc<AppState>>) -> Vec<CommandLogEntry> {
    state.log_store().list()
}

#[tauri::command]
pub fn clear_command_log(state: State<'_, Arc<AppState>>) {
    state.log_store().clear();
}
