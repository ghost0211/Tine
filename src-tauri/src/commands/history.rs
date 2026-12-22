use std::sync::Arc;

use tauri::State;
use tine_git::error::{GitError, SerializableError};
use tine_git::history::{
    BlameRequest, BlameResult, DEFAULT_HISTORY_PAGE_SIZE, FileHistoryPage, FileHistoryRequest,
    FileHistorySession, HistoricalFileContent, HistoricalFileDiffRequest, HistoricalFileDiffResult,
    HistoricalFileRequest, PreviousBlameRequest, PreviousBlameTarget,
    get_file_blame as history_get_file_blame, get_historical_file as history_get_historical_file,
    get_historical_file_diff as history_get_historical_file_diff,
    get_previous_blame_target as history_get_previous_blame_target,
};
use tokio::sync::watch;

use crate::state::AppState;

struct TaskCancel {
    state: Arc<AppState>,
    id: Option<String>,
    rx: Option<watch::Receiver<bool>>,
}

impl TaskCancel {
    fn new(state: Arc<AppState>, id: Option<String>) -> Result<Self, SerializableError> {
        let id = id.filter(|value| !value.is_empty());
        if id.as_deref().is_some_and(|value| value.len() > 128) {
            return Err(GitError::InvalidInput {
                message: "Cancellation task id is too long.".into(),
            }
            .to_serializable());
        }
        let rx = id.as_deref().map(|value| state.register_task(value));
        Ok(Self { state, id, rx })
    }

    fn receiver(&self) -> Option<watch::Receiver<bool>> {
        self.rx.clone()
    }

    fn is_cancelled(&self) -> bool {
        self.rx.as_ref().is_some_and(|rx| *rx.borrow())
    }

    async fn wait_cancelled(&mut self) {
        match self.rx.as_mut() {
            Some(rx) => loop {
                if *rx.borrow() {
                    return;
                }
                if rx.changed().await.is_err() {
                    return;
                }
            },
            None => std::future::pending::<()>().await,
        }
    }
}

impl Drop for TaskCancel {
    fn drop(&mut self) {
        if let Some(id) = &self.id {
            self.state.finish_task(id);
        }
    }
}

#[tauri::command]
pub async fn start_file_history(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: FileHistoryRequest,
    page_size: Option<usize>,
    task_id: Option<String>,
) -> Result<FileHistoryPage, SerializableError> {
    let state_arc = Arc::clone(&state);
    let task = TaskCancel::new(Arc::clone(&state_arc), task_id)?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let session = Arc::new(
        FileHistorySession::start(state.runner(), &ctx.handle, &repo_path, &request)
            .await
            .map_err(|e| e.to_serializable())?,
    );
    let page = session
        .next_page(page_size.unwrap_or(DEFAULT_HISTORY_PAGE_SIZE), None)
        .await
        .map_err(|e| e.to_serializable())?;
    if task.is_cancelled() {
        session.shutdown();
        return Err(GitError::Cancelled.to_serializable());
    }
    state.register_history_session(&repo_id, session);
    Ok(page)
}

#[tauri::command]
pub async fn get_file_history_next_page(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    session_id: String,
    cursor: Option<String>,
    page_size: Option<usize>,
    task_id: Option<String>,
) -> Result<FileHistoryPage, SerializableError> {
    let state_arc = Arc::clone(&state);
    let mut task = TaskCancel::new(Arc::clone(&state_arc), task_id)?;
    let session = state
        .get_history_session(&repo_id, &session_id)
        .map_err(|e| e.to_serializable())?;
    tokio::select! {
        result = session.next_page(page_size.unwrap_or(DEFAULT_HISTORY_PAGE_SIZE), cursor) => {
            result.map_err(|e| e.to_serializable())
        }
        _ = task.wait_cancelled() => {
            session.shutdown();
            let _ = state.close_history_session(&repo_id, &session_id);
            Err(GitError::Cancelled.to_serializable())
        }
    }
}

#[tauri::command]
pub async fn close_file_history(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    session_id: String,
) -> Result<(), SerializableError> {
    state
        .close_history_session(&repo_id, &session_id)
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_file_blame(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: BlameRequest,
    task_id: Option<String>,
) -> Result<BlameResult, SerializableError> {
    let state_arc = Arc::clone(&state);
    let task = TaskCancel::new(Arc::clone(&state_arc), task_id)?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let workdir = ctx.handle.workdir().map(|p| p.to_path_buf());
    history_get_file_blame(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        workdir.as_deref(),
        &request,
        task.receiver(),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_blame_previous_target(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: PreviousBlameRequest,
) -> Result<PreviousBlameTarget, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let handle = ctx.handle.clone();
    tokio::task::spawn_blocking(move || history_get_previous_blame_target(&handle, &request))
        .await
        .map_err(|e| GitError::Internal(e.to_string()).to_serializable())?
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_historical_file(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: HistoricalFileRequest,
    task_id: Option<String>,
) -> Result<HistoricalFileContent, SerializableError> {
    let state_arc = Arc::clone(&state);
    let _task = TaskCancel::new(Arc::clone(&state_arc), task_id)?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let handle = ctx.handle.clone();
    tokio::task::spawn_blocking(move || history_get_historical_file(&handle, &request))
        .await
        .map_err(|e| GitError::Internal(e.to_string()).to_serializable())?
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_historical_file_diff(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: HistoricalFileDiffRequest,
    task_id: Option<String>,
) -> Result<HistoricalFileDiffResult, SerializableError> {
    let state_arc = Arc::clone(&state);
    let task = TaskCancel::new(Arc::clone(&state_arc), task_id)?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    history_get_historical_file_diff(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        &request,
        task.receiver(),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn cancel_git_task(state: State<'_, Arc<AppState>>, task_id: String) -> bool {
    state.cancel_task(&task_id)
}
