use std::sync::Arc;

use tauri::State;
use tine_git::cli::network::{self, ProxyTestRequest, ProxyTestResult};
use tine_git::cli::proxy::ProxyConfig;
use tine_git::error::{GitError, SerializableError};
use tokio::sync::watch;

use crate::config::{ConfigLoadResult, RepoConfig, RepoProxyState, now_millis};
use crate::state::AppState;

struct ProxyTaskCancel {
    state: Arc<AppState>,
    id: Option<String>,
    rx: Option<watch::Receiver<bool>>,
}

impl ProxyTaskCancel {
    fn new(
        state: Arc<AppState>,
        id: Option<String>,
        repo_id: &str,
    ) -> Result<Self, SerializableError> {
        let id = id.filter(|value| !value.is_empty());
        if id.as_deref().is_some_and(|value| value.len() > 128) {
            return Err(GitError::InvalidInput {
                message: "Cancellation task id is too long.".into(),
            }
            .to_serializable());
        }
        let rx = id
            .as_deref()
            .map(|value| state.register_task_for_repo(value, Some(repo_id)));
        Ok(Self { state, id, rx })
    }

    fn receiver(&self) -> Option<watch::Receiver<bool>> {
        self.rx.clone()
    }
}

impl Drop for ProxyTaskCancel {
    fn drop(&mut self) {
        if let Some(id) = &self.id {
            self.state.finish_task(id);
        }
    }
}

#[tauri::command]
pub async fn load_repo_config(
    state: State<'_, Arc<AppState>>,
    legacy_recent_paths: Option<Vec<String>>,
) -> Result<ConfigLoadResult, SerializableError> {
    let store = state.config_store().map_err(|err| err.to_serializable())?;
    let legacy = legacy_recent_paths.unwrap_or_default();
    tokio::task::spawn_blocking(move || store.load(&legacy, now_millis()))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(|err| GitError::Io(std::io::Error::other(err.to_string())).to_serializable())
}

#[tauri::command]
pub async fn get_repo_config(
    state: State<'_, Arc<AppState>>,
) -> Result<RepoConfig, SerializableError> {
    let store = state.config_store().map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.current())
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())
}

#[tauri::command]
pub async fn save_repo_config(
    state: State<'_, Arc<AppState>>,
    config: RepoConfig,
) -> Result<RepoConfig, SerializableError> {
    let store = state.config_store().map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.save_preserving_repo_settings(config))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(|err| GitError::Io(std::io::Error::other(err.to_string())).to_serializable())
}

#[tauri::command]
pub async fn get_repo_proxy_config(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<RepoProxyState, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let store = state.config_store().map_err(|e| e.to_serializable())?;
    tokio::task::spawn_blocking(move || {
        let key = ctx.config_key();
        let name = ctx
            .repo_path()
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_else(|| key.clone());
        store.repo_proxy_state(&key, &name)
    })
    .await
    .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
    .map_err(|err| GitError::Io(std::io::Error::other(err.to_string())).to_serializable())
}

#[tauri::command]
pub async fn set_repo_proxy_config(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    proxy: ProxyConfig,
) -> Result<RepoProxyState, SerializableError> {
    let validated = proxy.validated().map_err(|err| err.to_serializable())?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let store = state.config_store().map_err(|e| e.to_serializable())?;
    tokio::task::spawn_blocking(move || {
        let key = ctx.config_key();
        let name = ctx
            .repo_path()
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_else(|| key.clone());
        store.update_repo_proxy(&key, &validated)?;
        store.repo_proxy_state(&key, &name)
    })
    .await
    .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
    .map_err(|err| GitError::Io(std::io::Error::other(err.to_string())).to_serializable())
}

#[tauri::command]
pub async fn test_repo_proxy(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: ProxyTestRequest,
    task_id: Option<String>,
) -> Result<ProxyTestResult, SerializableError> {
    let state_arc = Arc::clone(&state);
    let task = ProxyTaskCancel::new(state_arc, task_id, &repo_id)?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    network::test_proxy_connection(&runner, &repo_path, &request, task.receiver())
        .await
        .map_err(|err| err.to_serializable())
}
