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
    UpdateProgressEvent, UpdateSelection, UpdateSlot, UpdaterConfigStatus,
    inspect_updater_plugin_config, is_version_skipped, now_millis, parse_semver, preview_manifest,
    should_offer_update,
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
    automatic: Option<bool>,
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

    let automatic = automatic.unwrap_or(false);
    let check_id = (!automatic).then(|| uuid::Uuid::new_v4().to_string());
    if let Some(id) = &check_id {
        slot(&state)?.begin(id);
    }
    let checked_at_ms = now_millis();
    if !status.configured {
        return Ok(UpdateCheckResult {
            status: UpdateCheckStatus::Unconfigured,
            current_version: status.current_version,
            channel: effective_channel,
            available: None,
            message: status.unconfigured_reason,
            checked_at_ms,
        });
    }

    if automatic && (!status.auto_check || effective_channel != status.channel) {
        return Err(stale());
    }
    let preview =
        if effective_channel == UpdateChannel::Prerelease {
            if !status.endpoints.iter().any(|s| {
                s == "https://github.com/ghost0211/Tine/releases/latest/download/latest.json"
            }) {
                return Err(GitError::InvalidInput {
                    message: "Preview updates require the Tine GitHub Releases endpoint.".into(),
                }
                .to_serializable());
            }
            Some(
                preview_manifest()
                    .await
                    .map_err(|e| GitError::Internal(redact_text(&e)).to_serializable())?,
            )
        } else {
            None
        };
    let mut builder = app
        .updater_builder()
        .timeout(UPDATE_CHECK_TIMEOUT)
        .version_comparator(move |current, remote| {
            should_offer_update(&current, &remote.version, effective_channel)
        });

    if let Some((_, url)) = &preview {
        builder = builder
            .endpoints(vec![url.parse().map_err(|_| stale())?])
            .map_err(|_| stale())?;
    }
    let updater = match builder.build() {
        Ok(u) => u,
        Err(err) => {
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

            if preview
                .as_ref()
                .is_some_and(|(v, _)| parsed.as_ref() != Some(v))
            {
                return Err(stale());
            }
            if let Some(id) = &check_id {
                let mut slot = slot(&state)?;
                if slot.generation.as_ref() != Some(id) {
                    return Err(stale());
                }
                slot.pending = Some((
                    UpdateSelection {
                        check_id: id.clone(),
                        version: version.clone(),
                        channel: effective_channel,
                    },
                    update,
                ));
            }

            Ok(UpdateCheckResult {
                status: UpdateCheckStatus::Available,
                current_version: current_version.clone(),
                channel: effective_channel,
                available: Some(AvailableUpdateInfo {
                    check_id,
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
        Ok(None) => Ok(UpdateCheckResult {
            status: UpdateCheckStatus::UpToDate,
            current_version: status.current_version,
            channel: effective_channel,
            available: None,
            message: None,
            checked_at_ms,
        }),
        Err(err) => Ok(UpdateCheckResult {
            status: UpdateCheckStatus::Error,
            current_version: status.current_version,
            channel: effective_channel,
            available: None,
            message: Some(redact_text(&err.to_string())),
            checked_at_ms,
        }),
    }
}

fn stale() -> SerializableError {
    GitError::StaleSnapshot {
        message: "Update selection expired. Check for updates again.".into(),
    }
    .to_serializable()
}

fn slot(state: &AppState) -> Result<std::sync::MutexGuard<'_, UpdateSlot>, SerializableError> {
    state.updates.lock().map_err(|_| stale())
}

fn current_channel(state: &AppState) -> Result<UpdateChannel, SerializableError> {
    Ok(state
        .settings_store()
        .map_err(|e| e.to_serializable())?
        .get_or_load()
        .settings
        .updates
        .channel)
}

#[tauri::command]
pub fn cancel_update(
    state: State<'_, Arc<AppState>>,
    check_id: String,
) -> Result<(), SerializableError> {
    let mut slot = slot(&state)?;
    if slot.generation.as_ref() == Some(&check_id) {
        *slot = UpdateSlot::default();
    }
    Ok(())
}

#[tauri::command]
pub async fn download_update(
    state: State<'_, Arc<AppState>>,
    selection: UpdateSelection,
    on_progress: Channel<UpdateProgressEvent>,
) -> Result<(), SerializableError> {
    state.check_exit()?;
    let update = {
        let slot = slot(&state)?;
        if !slot.matches(&selection, current_channel(&state)?) {
            return Err(stale());
        }
        slot.pending.as_ref().ok_or_else(stale)?.1.clone()
    };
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

    let bytes = update
        .download(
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

    let mut slot = slot(&state)?;
    if !slot.matches(&selection, current_channel(&state)?) {
        return Err(stale());
    }
    slot.verified = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn install_update(
    state: State<'_, Arc<AppState>>,
    selection: UpdateSelection,
) -> Result<UpdateInstallResult, SerializableError> {
    let mut slot = slot(&state)?;
    if !slot.matches(&selection, current_channel(&state)?) {
        return Err(stale());
    }
    let bytes = slot.verified.take().ok_or_else(stale)?;
    let (_, update) = slot.pending.take().ok_or_else(stale)?;
    let version = update.version.clone();
    state
        .install_while_idle(|| update.install(bytes))?
        .map_err(|e| GitError::Internal(redact_text(&e.to_string())).to_serializable())?;
    Ok(UpdateInstallResult {
        version: version.clone(),
        installed: true,
        restart_required: true,
        message: format!("Tine {version} has been installed. Restart Tine to apply the update."),
    })
}

#[tauri::command]
pub fn restart_app(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), SerializableError> {
    state.check_exit()?;
    state.shutdown_rebases();
    state.shutdown_history_sessions();
    app.restart()
}
