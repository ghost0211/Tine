use std::sync::Arc;

use tauri::State;
use tine_git::error::{GitError, SerializableError};

use crate::config::{ConfigLoadResult, RepoConfig, now_millis};
use crate::state::AppState;

#[tauri::command]
pub fn load_repo_config(
    state: State<'_, Arc<AppState>>,
    legacy_recent_paths: Option<Vec<String>>,
) -> Result<ConfigLoadResult, SerializableError> {
    let store = state.config_store().map_err(|err| err.to_serializable())?;
    let legacy = legacy_recent_paths.unwrap_or_default();
    store
        .load(&legacy, now_millis())
        .map_err(|err| GitError::Io(std::io::Error::other(err.to_string())).to_serializable())
}

#[tauri::command]
pub fn save_repo_config(
    state: State<'_, Arc<AppState>>,
    config: RepoConfig,
) -> Result<RepoConfig, SerializableError> {
    let store = state.config_store().map_err(|err| err.to_serializable())?;
    store
        .save(config)
        .map_err(|err| GitError::Io(std::io::Error::other(err.to_string())).to_serializable())
}
