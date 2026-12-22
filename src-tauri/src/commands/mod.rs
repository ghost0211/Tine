pub mod conflict;
pub mod rebase;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::State;
use tine_git::cli::detect_git;
use tine_git::cli::diff::{
    get_commit_detail as cli_get_commit_detail, get_file_diff as cli_get_file_diff,
};
use tine_git::cli::refs::{self, RefAction, RemoteInfo};
use tine_git::cli::status::get_status as cli_get_status;
use tine_git::cli::write::{
    create_commit as cli_create_commit, discard_files as cli_discard_files,
    stage_all as cli_stage_all, stage_files as cli_stage_files, unstage_all as cli_unstage_all,
    unstage_files as cli_unstage_files,
};
use tine_git::error::SerializableError;
use tine_git::types::{
    CommandLogEntry, CommitDetail, CommitResult, DiffTarget, FileDiff, GitEnvironment, GraphPage,
    GraphQuery, StatusSummary,
};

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
pub async fn get_file_diff(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    target: DiffTarget,
    force_large: Option<bool>,
) -> Result<FileDiff, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let workdir = ctx.handle.workdir().map(PathBuf::from);
    let runner = state.runner();
    cli_get_file_diff(
        &runner,
        &repo_path,
        workdir.as_deref(),
        &target,
        force_large.unwrap_or(false),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_commit_detail(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    oid: String,
) -> Result<CommitDetail, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    cli_get_commit_detail(&ctx.handle, &runner, &repo_path, &oid)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_last_commit_message(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<Option<String>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    tokio::task::spawn_blocking(move || ctx.handle.last_commit_message())
        .await
        .map_err(|e| tine_git::error::GitError::Internal(e.to_string()).to_serializable())?
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn stage_files(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    paths: Vec<String>,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    for path in &paths {
        tine_git::conflict::ensure_no_unresolved_marker_blocks(&runner, &workdir, path)
            .await
            .map_err(|e| e.to_serializable())?;
    }
    cli_stage_files(&runner, &workdir, &paths)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn stage_all(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    let status = cli_get_status(&runner, &workdir)
        .await
        .map_err(|e| e.to_serializable())?;
    for entry in &status.conflicted {
        tine_git::conflict::ensure_no_unresolved_marker_blocks(&runner, &workdir, &entry.path)
            .await
            .map_err(|e| e.to_serializable())?;
    }
    cli_stage_all(&runner, &workdir)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn unstage_files(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    paths: Vec<String>,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let has_head = ctx.handle.has_head_commit();
    let runner = state.runner();
    cli_unstage_files(&runner, &workdir, &paths, has_head)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn unstage_all(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let has_head = ctx.handle.has_head_commit();
    let runner = state.runner();
    cli_unstage_all(&runner, &workdir, has_head)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn discard_files(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    tracked_paths: Vec<String>,
    untracked_paths: Vec<String>,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    cli_discard_files(&runner, &workdir, &tracked_paths, &untracked_paths)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn create_commit(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    message: String,
    amend: bool,
) -> Result<CommitResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    cli_create_commit(&runner, &workdir, &message, amend)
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

#[tauri::command]
pub async fn list_remotes(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<Vec<RemoteInfo>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    refs::list_remotes(&state.runner(), &ctx.repo_path())
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn apply_ref_action(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    action: RefAction,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    refs::apply_ref_action(&state.runner(), &ctx.repo_path(), &action)
        .await
        .map_err(|e| e.to_serializable())
}

use tine_git::cli::{
    network::{self, Progress, SyncAction},
    stash::{self, StashAction, StashEntry},
};
use tine_git::error::GitError;

#[tauri::command]
pub async fn sync_remote(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
    action: SyncAction,
    progress: tauri::ipc::Channel<Progress>,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    *ctx.sync_task.lock().unwrap() = Some((task_id, tx));
    let result = network::sync(&state.runner(), &ctx.repo_path(), &action, rx, |event| {
        let _ = progress.send(event);
    })
    .await;
    ctx.sync_task.lock().unwrap().take();
    result.map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn cancel_sync(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let mut task = ctx.sync_task.lock().unwrap();
    if let Some((_, tx)) = task.take_if(|(id, _)| *id == task_id) {
        let _ = tx.send(());
        Ok(())
    } else {
        Err(GitError::InvalidInput {
            message: "This operation is no longer running.".into(),
        }
        .to_serializable())
    }
}

#[tauri::command]
pub async fn list_stashes(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<Vec<StashEntry>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    stash::list(&state.runner(), &ctx.repo_path())
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn apply_stash_action(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    action: StashAction,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let path = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    stash::apply(&state.runner(), &path, &action)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn get_log_stderr(state: State<'_, Arc<AppState>>, id: u64) -> Option<String> {
    state.log_store().stderr(id)
}

#[tauri::command]
pub async fn apply_selection(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: tine_git::patch::PatchRequest,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let path = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    tine_git::patch::apply_selection(&state.runner(), &path, &request)
        .await
        .map_err(|e| e.to_serializable())
}
