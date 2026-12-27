use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, State};
use tine_git::cli::detect_git;
use tine_git::error::{GitError, SerializableError};

use crate::diagnostics::{
    DiagnosticBundleInput, DiagnosticsInfo, ExportDiagnosticBundleResult, LfsDiagnosticStatus,
    export_diagnostic_bundle_to_path,
};
use crate::logging::list_log_files;
use crate::state::AppState;

#[cfg(target_os = "linux")]
fn open_dir_command(path: &Path) -> (String, Vec<std::ffi::OsString>) {
    (
        "xdg-open".to_string(),
        vec![path.as_os_str().to_os_string()],
    )
}

#[cfg(target_os = "macos")]
fn open_dir_command(path: &Path) -> (String, Vec<std::ffi::OsString>) {
    ("open".to_string(), vec![path.as_os_str().to_os_string()])
}

#[cfg(target_os = "windows")]
fn open_dir_command(path: &Path) -> (String, Vec<std::ffi::OsString>) {
    (
        "explorer.exe".to_string(),
        vec![path.as_os_str().to_os_string()],
    )
}

async fn probe_git_and_lfs(
    state: &Arc<AppState>,
) -> (
    Option<tine_git::types::GitEnvironment>,
    Option<String>,
    LfsDiagnosticStatus,
) {
    let custom_path = state
        .settings_store()
        .ok()
        .and_then(|store| store.get_or_load().settings.git.custom_git_path)
        .map(PathBuf::from);
    let (git_env, git_error) = match detect_git(custom_path.as_deref()).await {
        Ok(env) => (Some(env), None),
        Err(err) => (None, Some(err.to_string())),
    };

    let runner = state.runner();
    let exe = runner.executable().to_path_buf();
    let lfs_probe = if let Some(cached) = state.cached_lfs_version(&exe) {
        cached
    } else {
        let probe = tine_git::lfs::detect_lfs_version(&runner, &std::env::temp_dir()).await;
        state.store_lfs_version(exe, probe.clone());
        probe
    };

    let lfs_status = LfsDiagnosticStatus {
        installed: lfs_probe.installed,
        supported: lfs_probe.supported,
        version_raw: lfs_probe.version_raw,
        diagnostic: lfs_probe.diagnostic,
    };
    (git_env, git_error, lfs_status)
}

#[tauri::command]
pub async fn get_diagnostics_info(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<DiagnosticsInfo, SerializableError> {
    let state_arc = Arc::clone(&state);
    let (git_env, git_error, lfs_status) = probe_git_and_lfs(&state_arc).await;
    let config_dir = state.config_dir().map(|p| p.to_string_lossy().into_owned());
    let log_dir_pb = state.log_dir();
    let log_dir = log_dir_pb
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned());
    let log_files = match log_dir_pb {
        Some(dir) => tokio::task::spawn_blocking(move || list_log_files(&dir))
            .await
            .unwrap_or_default(),
        None => Vec::new(),
    };

    Ok(DiagnosticsInfo {
        app_version: app.package_info().version.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        os_family: std::env::consts::FAMILY.to_string(),
        git_env,
        git_error,
        lfs_status,
        config_dir,
        log_dir,
        logging_active: state.is_file_logging_active(),
        log_files,
        open_repo_count: state.open_repo_count(),
        command_log_count: state.log_store().len(),
    })
}

#[tauri::command]
pub async fn open_log_directory(state: State<'_, Arc<AppState>>) -> Result<(), SerializableError> {
    let log_dir = state.log_dir().ok_or_else(|| {
        GitError::InvalidInput {
            message: "Application log directory is unavailable.".into(),
        }
        .to_serializable()
    })?;

    let dir_for_create = log_dir.clone();
    tokio::task::spawn_blocking(move || fs::create_dir_all(&dir_for_create))
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
        .map_err(|err| GitError::Io(err).to_serializable())?;

    let (program, args) = open_dir_command(&log_dir);
    std::process::Command::new(&program)
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|err| {
            GitError::Io(std::io::Error::new(
                err.kind(),
                format!("failed to open log directory with {program}: {err}"),
            ))
            .to_serializable()
        })?;
    Ok(())
}

#[tauri::command]
pub async fn export_diagnostic_bundle(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    destination_path: String,
) -> Result<ExportDiagnosticBundleResult, SerializableError> {
    let state_arc = Arc::clone(&state);
    let (git_env, git_error, lfs_status) = probe_git_and_lfs(&state_arc).await;
    let app_version = app.package_info().version.to_string();
    let log_dir = state.log_dir();
    let logging_active = state.is_file_logging_active();
    let open_repo_count = state.open_repo_count();
    let command_log_entries = state.log_store().list();
    let settings_store = state.settings_store().ok();
    let config_store = state.config_store().ok();

    tokio::task::spawn_blocking(move || {
        let settings_state = settings_store.map(|store| store.get_or_load());
        let repo_config = config_store.map(|store| store.current());
        let input = DiagnosticBundleInput {
            app_version,
            git_env,
            git_error,
            lfs_status,
            log_dir,
            logging_active,
            open_repo_count,
            command_log_entries,
            settings_state,
            repo_config,
        };
        export_diagnostic_bundle_to_path(&destination_path, input)
    })
    .await
    .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?
    .map_err(|err| err.to_serializable())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_dir_command_uses_expected_os_opener() {
        let path = Path::new("/tmp/tine-logs");
        let (program, args) = open_dir_command(path);
        #[cfg(target_os = "linux")]
        assert_eq!(program, "xdg-open");
        #[cfg(target_os = "macos")]
        assert_eq!(program, "open");
        #[cfg(target_os = "windows")]
        assert_eq!(program, "explorer.exe");
        assert_eq!(args.len(), 1);
        assert!(args[0].to_string_lossy().contains("tine-logs"));
    }
}
