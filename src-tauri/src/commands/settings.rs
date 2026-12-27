use std::sync::Arc;

use serde::Serialize;
use tauri::State;
use tine_git::error::{GitError, SerializableError};

use crate::settings::{
    AppSettingsState, AppearanceUpdateInput, DiffUpdateInput, GeneralUpdateInput, GitUpdateInput,
    LanguageUpdateInput, SettingsError, ShortcutsUpdateInput, ThemeMode, UpdatesUpdateInput,
};
use crate::state::AppState;

fn map_settings_error(err: SettingsError) -> SerializableError {
    match err {
        SettingsError::InvalidInput(message) => {
            GitError::InvalidInput { message }.to_serializable()
        }
        SettingsError::Io(message) => {
            GitError::Io(std::io::Error::other(message)).to_serializable()
        }
    }
}

pub fn format_tauri_theme(theme: tauri::Theme) -> String {
    match theme {
        tauri::Theme::Dark => "dark".to_string(),
        _ => "light".to_string(),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowThemeSyncResult {
    pub system_theme: Option<String>,
}

#[tauri::command]
pub async fn get_app_settings(
    state: State<'_, Arc<AppState>>,
    reload: Option<bool>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    let initial_os_theme = state.initial_os_theme();
    let force_reload = reload.unwrap_or(false);
    let mut snapshot = tokio::task::spawn_blocking(move || {
        if force_reload {
            store.load()
        } else {
            store.get_or_load()
        }
    })
    .await
    .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?;
    snapshot.system_theme = initial_os_theme;
    Ok(snapshot)
}

#[tauri::command]
pub async fn update_appearance_settings(
    state: State<'_, Arc<AppState>>,
    appearance: AppearanceUpdateInput,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.update_appearance(&appearance, client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn reset_appearance_settings(
    state: State<'_, Arc<AppState>>,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.reset_appearance(client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn update_shortcut_settings(
    state: State<'_, Arc<AppState>>,
    shortcuts: ShortcutsUpdateInput,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.update_shortcuts(&shortcuts, client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn reset_shortcut_settings(
    state: State<'_, Arc<AppState>>,
    command_ids: Option<Vec<String>>,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.reset_shortcuts(command_ids.as_deref(), client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn update_language_settings(
    state: State<'_, Arc<AppState>>,
    language: LanguageUpdateInput,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.update_language(&language, client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn reset_language_settings(
    state: State<'_, Arc<AppState>>,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.reset_language(client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn update_general_settings(
    state: State<'_, Arc<AppState>>,
    general: GeneralUpdateInput,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.update_general(&general, client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn reset_general_settings(
    state: State<'_, Arc<AppState>>,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.reset_general(client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn update_git_settings(
    state: State<'_, Arc<AppState>>,
    git: GitUpdateInput,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    let saved = tokio::task::spawn_blocking(move || store.update_git(&git, client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)?;
    // Apply custom Git executable path live so subsequent commands immediately pick it up.
    let _ = state
        .apply_configured_git_path(saved.settings.git.custom_git_path.as_deref())
        .await;
    Ok(saved)
}

#[tauri::command]
pub async fn reset_git_settings(
    state: State<'_, Arc<AppState>>,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    let reset = tokio::task::spawn_blocking(move || store.reset_git(client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)?;
    let _ = state
        .apply_configured_git_path(reset.settings.git.custom_git_path.as_deref())
        .await;
    Ok(reset)
}

#[tauri::command]
pub async fn update_diff_settings(
    state: State<'_, Arc<AppState>>,
    diff: DiffUpdateInput,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.update_diff(&diff, client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn reset_diff_settings(
    state: State<'_, Arc<AppState>>,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.reset_diff(client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn update_updates_settings(
    state: State<'_, Arc<AppState>>,
    updates: UpdatesUpdateInput,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.update_updates(&updates, client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn reset_updates_settings(
    state: State<'_, Arc<AppState>>,
    client_seq: Option<u64>,
) -> Result<AppSettingsState, SerializableError> {
    let store = state
        .settings_store()
        .map_err(|err| err.to_serializable())?;
    tokio::task::spawn_blocking(move || store.reset_updates(client_seq))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(map_settings_error)
}

#[tauri::command]
pub async fn sync_window_theme(
    state: State<'_, Arc<AppState>>,
    window: tauri::WebviewWindow,
    theme: String,
) -> Result<WindowThemeSyncResult, SerializableError> {
    let mode = ThemeMode::from_str_strict(&theme).ok_or_else(|| {
        GitError::InvalidInput {
            message: format!("Invalid theme '{theme}'. Expected 'system', 'light', or 'dark'."),
        }
        .to_serializable()
    })?;
    if let Err(err) = window.set_theme(mode.to_tauri_theme()) {
        tracing::debug!("Native window theme sync skipped: {err}");
    }
    let system_theme = if mode == ThemeMode::System {
        window
            .theme()
            .ok()
            .map(format_tauri_theme)
            .or_else(|| state.initial_os_theme())
    } else {
        None
    };
    Ok(WindowThemeSyncResult { system_theme })
}
