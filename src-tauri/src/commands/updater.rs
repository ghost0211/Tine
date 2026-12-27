use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, State, ipc::Channel};
use tauri_plugin_updater::UpdaterExt;
use tine_git::cli::redact_text;
use tine_git::error::{GitError, SerializableError};

use crate::settings::UpdateChannel;
use crate::state::AppState;
use crate::updater::{
    AvailableUpdateInfo, UpdateCheckResult, UpdateCheckStatus, UpdateInstallResult,
    UpdateProgressEvent, UpdaterConfigStatus, inspect_updater_plugin_config, is_version_skipped,
    now_millis, parse_semver, should_offer_update,
};

const UPDATE_CHECK_TIMEOUT: Duration = Duration::from_secs(20);

fn build_config_status(app: &AppHandle, state: &Arc<AppState>) -> UpdaterConfigStatus {
    let settings = state
        .settings_store()
        .ok()
        .map(|store| store.get_or_load().settings.updates)
        .unwrap_or_default();
    let plugin_cfg = app.config().plugins.0.get("updater");
    inspect_updater_plugin_config(
        plugin_cfg,
        app.package_info().version.to_string(),
        settings.channel,
        settings.auto_check,
        settings.skipped_version,
    )
}

#[tauri::command]
pub async fn get_updater_config_status(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<UpdaterConfigStatus, SerializableError> {
    let state_arc = Arc::clone(&state);
    Ok(build_config_status(&app, &state_arc))
}

#[tauri::command]
pub async fn check_for_updates(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    channel: Option<String>,
) -> Result<UpdateCheckResult, SerializableError> {
    let state_arc = Arc::clone(&state);
    let status = build_config_status(&app, &state_arc);
    let effective_channel = match channel {
        Some(raw) => UpdateChannel::from_str_strict(&raw).ok_or_else(|| {
            GitError::InvalidInput {
                message: format!(
                    "Invalid update channel '{raw}'. Expected 'stable' or 'prerelease'."
                ),
            }
            .to_serializable()
        })?,
        None => status.channel,
    };

    let checked_at_ms = now_millis();
    if !status.configured {
        state.clear_pending_update();
        return Ok(UpdateCheckResult {
            status: UpdateCheckStatus::Unconfigured,
            current_version: status.current_version,
            channel: effective_channel,
            available: None,
            message: status.unconfigured_reason,
            checked_at_ms,
        });
    }

    let builder = app
        .updater_builder()
        .timeout(UPDATE_CHECK_TIMEOUT)
        .version_comparator(move |current, remote| {
            should_offer_update(&current, &remote.version, effective_channel)
        });

    let updater = match builder.build() {
        Ok(u) => u,
        Err(err) => {
            state.clear_pending_update();
            return Ok(UpdateCheckResult {
                status: UpdateCheckStatus::Error,
                current_version: status.current_version,
                channel: effective_channel,
                available: None,
                message: Some(redact_text(&err.to_string())),
                checked_at_ms,
            });
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let current_version = update.current_version.clone();
            let date = update.date.map(|d| d.to_string());
            let notes = update.body.clone();
            let parsed = parse_semver(&version).ok();
            let is_prerelease = parsed.as_ref().is_some_and(|v| !v.pre.is_empty());
            let skipped = parsed
                .as_ref()
                .is_some_and(|v| is_version_skipped(v, status.skipped_version.as_deref()));

            state.set_pending_update(update);

            Ok(UpdateCheckResult {
                status: UpdateCheckStatus::Available,
                current_version: current_version.clone(),
                channel: effective_channel,
                available: Some(AvailableUpdateInfo {
                    version,
                    current_version,
                    date,
                    notes,
                    channel: effective_channel,
                    is_prerelease,
                    skipped,
                }),
                message: None,
                checked_at_ms,
            })
        }
        Ok(None) => {
            state.clear_pending_update();
            Ok(UpdateCheckResult {
                status: UpdateCheckStatus::UpToDate,
                current_version: status.current_version,
                channel: effective_channel,
                available: None,
                message: None,
                checked_at_ms,
            })
        }
        Err(err) => {
            state.clear_pending_update();
            Ok(UpdateCheckResult {
                status: UpdateCheckStatus::Error,
                current_version: status.current_version,
                channel: effective_channel,
                available: None,
                message: Some(redact_text(&err.to_string())),
                checked_at_ms,
            })
        }
    }
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    on_progress: Channel<UpdateProgressEvent>,
) -> Result<UpdateInstallResult, SerializableError> {
    state.check_exit()?;

    let state_arc = Arc::clone(&state);
    let status = build_config_status(&app, &state_arc);
    if !status.configured {
        return Err(GitError::InvalidInput {
            message: status
                .unconfigured_reason
                .unwrap_or_else(|| "Auto-updater is not configured in this build.".into()),
        }
        .to_serializable());
    }

    let update = state.take_pending_update().ok_or_else(|| {
        GitError::InvalidInput {
            message: "No checked update is ready to install. Run 'Check for Updates' first.".into(),
        }
        .to_serializable()
    })?;

    let version = update.version.clone();
    let started = Arc::new(AtomicBool::new(false));
    let downloaded = Arc::new(AtomicU64::new(0));

    let started_cb = Arc::clone(&started);
    let downloaded_cb = Arc::clone(&downloaded);
    let version_chunk = version.clone();
    let progress_chunk = on_progress.clone();

    let downloaded_finish = Arc::clone(&downloaded);
    let version_finish = version.clone();
    let progress_finish = on_progress.clone();

    update
        .download_and_install(
            move |chunk_length, content_length| {
                if !started_cb.swap(true, Ordering::SeqCst) {
                    let _ = progress_chunk.send(UpdateProgressEvent::Started {
                        version: version_chunk.clone(),
                        content_length,
                    });
                }
                let total = downloaded_cb
                    .fetch_add(chunk_length as u64, Ordering::SeqCst)
                    .saturating_add(chunk_length as u64);
                let _ = progress_chunk.send(UpdateProgressEvent::Progress {
                    chunk_length,
                    downloaded_bytes: total,
                    content_length,
                });
            },
            move || {
                let total = downloaded_finish.load(Ordering::SeqCst);
                let _ = progress_finish.send(UpdateProgressEvent::Finished {
                    version: version_finish.clone(),
                    downloaded_bytes: total,
                });
                let _ = progress_finish.send(UpdateProgressEvent::Installing {
                    version: version_finish.clone(),
                });
            },
        )
        .await
        .map_err(|err| {
            GitError::Internal(format!(
                "Update download/install failed: {}",
                redact_text(&err.to_string())
            ))
            .to_serializable()
        })?;

    Ok(UpdateInstallResult {
        version: version.clone(),
        installed: true,
        restart_required: true,
        message: format!("Tine {version} has been installed. Restart Tine to apply the update."),
    })
}
