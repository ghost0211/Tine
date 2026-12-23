use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tine_git::error::{GitError, SerializableError};
use tine_git::rebase::helper::{EditorHelperCommand, HELPER_MARKER_ARG};
use tine_git::rebase::{
    OperationAction, RebasePlanSubmission, RebaseResumeAction, RebaseSession, RebaseSessionConfig,
    RebaseSessionUpdate, RebaseStartResult, RebaseStateResponse, RebaseUpdateKind,
    RepoOperationKind, RepoOperationState, SubmitRebaseMessage, abort_rebase_operation,
    inspect_repo_operation,
    state::{apply_checked_operation_action, validate_operation_snapshot},
};
use tokio::sync::broadcast;

use crate::state::{AppState, RebaseRuntime, RepoContext};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseEventPayload {
    pub repo_id: String,
    pub update: RebaseSessionUpdate,
}

fn invalid(message: &str) -> SerializableError {
    GitError::InvalidInput {
        message: message.into(),
    }
    .to_serializable()
}

fn make_config(
    state: &AppState,
    ctx: &RepoContext,
) -> Result<RebaseSessionConfig, SerializableError> {
    let workdir = ctx.require_workdir().map_err(|err| err.to_serializable())?;
    let executable = std::env::current_exe().map_err(|err| GitError::Io(err).to_serializable())?;
    let helper = EditorHelperCommand::new(executable).arg(HELPER_MARKER_ARG);
    Ok(RebaseSessionConfig::new(
        state.runner(),
        ctx.handle.clone(),
        workdir,
        helper,
    ))
}

fn spawn_rebase_forwarder(
    app: AppHandle,
    state: Arc<AppState>,
    repo_id: String,
    runtime: Arc<RebaseRuntime>,
    mut receiver: broadcast::Receiver<RebaseSessionUpdate>,
) {
    tokio::spawn(async move {
        loop {
            match receiver.recv().await {
                Ok(update) => {
                    let ended = update.kind == RebaseUpdateKind::Ended;
                    if ended {
                        runtime.release_guard();
                        if let Ok(ctx) = state.get_repo(&repo_id) {
                            ctx.clear_rebase_runtime(&runtime.session_id);
                        }
                    } else if update.kind == RebaseUpdateKind::StateChanged {
                        let snapshot = &update.state;
                        if snapshot.pending_plan.is_none()
                            && snapshot.pending_message.is_none()
                            && !snapshot.busy
                            && snapshot.operation.is_some()
                        {
                            runtime.release_guard();
                        }
                    }
                    let _ = app.emit(
                        "repo://rebase",
                        RebaseEventPayload {
                            repo_id: repo_id.clone(),
                            update,
                        },
                    );
                    if ended {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

fn sync_runtime_after_action(ctx: &RepoContext, runtime: &Arc<RebaseRuntime>) {
    let snapshot = runtime.session.snapshot();
    if runtime.session.is_finished() || snapshot.outcome.is_some() || !snapshot.session_active {
        runtime.release_guard();
        ctx.clear_rebase_runtime(&runtime.session_id);
    } else if snapshot.pending_message.is_some() || snapshot.pending_plan.is_some() || snapshot.busy
    {
        // Keep the write lock while Git is actively executing or an editor is pending.
    } else if snapshot.operation.is_some() {
        // Paused on conflict/edit: release the lock so the user can stage/commit while paused.
        runtime.release_guard();
    }
}

async fn inspect_operation(
    state: &AppState,
    ctx: &RepoContext,
) -> Result<Option<tine_git::rebase::RepoOperationState>, SerializableError> {
    let Some(workdir) = ctx.handle.workdir() else {
        return Ok(None);
    };
    inspect_repo_operation(
        &state.runner(),
        workdir,
        &ctx.canonical_git_dir,
        Some(&ctx.handle),
    )
    .await
    .map_err(|err| err.to_serializable())
}

#[tauri::command]
pub async fn get_rebase_state(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<RebaseStateResponse, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    if let Some(runtime) = ctx.rebase_runtime() {
        let mut snapshot = runtime.session.snapshot();
        if runtime.session.is_finished() {
            runtime.release_guard();
            ctx.clear_rebase_runtime(&runtime.session_id);
        } else if !snapshot.busy
            && snapshot.pending_plan.is_none()
            && snapshot.pending_message.is_none()
        {
            let operation = inspect_operation(&state, &ctx).await?;
            // Continue or Skip may have advanced the session during the disk read.
            let current = runtime.session.snapshot();
            if current != snapshot || runtime.has_guard() {
                return Ok(current);
            }
            if operation.is_none() && snapshot.session_active {
                // The rebase disappeared outside Tine (e.g. aborted in a terminal).
                runtime.session.request_shutdown();
                runtime.release_guard();
                ctx.clear_rebase_runtime(&runtime.session_id);
                snapshot.session_active = false;
            }
            snapshot.operation = operation;
        }
        return Ok(snapshot);
    }
    let operation = inspect_operation(&state, &ctx).await?;
    Ok(RebaseStateResponse {
        operation,
        ..Default::default()
    })
}

#[tauri::command]
pub async fn start_interactive_rebase(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    base_commit: String,
) -> Result<RebaseStartResult, SerializableError> {
    let state_arc = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    if ctx.rebase_runtime().is_some() {
        return Err(invalid(
            "An interactive rebase is already being planned or is in progress.",
        ));
    }
    ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let guard = ctx.try_write_owned()?;
    let config = make_config(&state, &ctx)?;
    let (session, started) = RebaseSession::start(config, &base_commit)
        .await
        .map_err(|err| err.to_serializable())?;
    let result = RebaseStartResult {
        plan: started.plan,
        state: session.snapshot(),
    };
    let receiver = session.subscribe();
    let runtime = Arc::new(RebaseRuntime::new(session, guard));
    if let Err(err) = ctx.install_rebase_runtime(Arc::clone(&runtime)) {
        runtime.release_guard();
        runtime.session.request_shutdown();
        return Err(err);
    }
    spawn_rebase_forwarder(app, state_arc, repo_id, runtime, receiver);
    Ok(result)
}

#[tauri::command]
pub async fn submit_rebase_plan(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    submission: RebasePlanSubmission,
) -> Result<RebaseStateResponse, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let Some(runtime) = ctx.rebase_runtime() else {
        return Err(invalid("No interactive rebase plan is active."));
    };
    match runtime.session.submit_plan(submission).await {
        Ok(snapshot) => Ok(snapshot),
        Err(err) => {
            sync_runtime_after_action(&ctx, &runtime);
            Err(err.to_serializable())
        }
    }
}

#[tauri::command]
pub async fn submit_rebase_message(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    submission: SubmitRebaseMessage,
) -> Result<RebaseStateResponse, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let Some(runtime) = ctx.rebase_runtime() else {
        return Err(invalid("No rebase commit message editor is active."));
    };
    match runtime.session.submit_message(submission).await {
        Ok(snapshot) => Ok(snapshot),
        Err(err) => {
            sync_runtime_after_action(&ctx, &runtime);
            Err(err.to_serializable())
        }
    }
}

#[tauri::command]
pub async fn cancel_rebase(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<RebaseStateResponse, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let Some(runtime) = ctx.rebase_runtime() else {
        return Err(invalid("No rebase plan or commit message is being edited."));
    };
    match runtime.session.cancel_pending().await {
        Ok(snapshot) => {
            runtime.release_guard();
            ctx.clear_rebase_runtime(&runtime.session_id);
            Ok(snapshot)
        }
        Err(err) => Err(err.to_serializable()),
    }
}

// Check the banner under the same write lock for live and restored sessions.
async fn lock_checked_rebase(
    state: &AppState,
    ctx: &RepoContext,
    expected: &RepoOperationState,
    action: OperationAction,
) -> Result<tokio::sync::OwnedMutexGuard<()>, SerializableError> {
    let guard = ctx.try_write_owned()?;
    let Some(current) = inspect_operation(state, ctx).await? else {
        return Err(invalid("No rebase is in progress."));
    };
    if current.kind != RepoOperationKind::Rebase {
        return Err(invalid("No rebase is in progress."));
    }
    validate_operation_snapshot(expected, &current, action).map_err(|err| err.to_serializable())?;
    Ok(guard)
}

async fn resume_rebase(
    state: Arc<AppState>,
    app: AppHandle,
    repo_id: &str,
    action: RebaseResumeAction,
    expected: &RepoOperationState,
) -> Result<RebaseStateResponse, SerializableError> {
    let ctx = state.get_repo(repo_id).map_err(|e| e.to_serializable())?;
    let guard = lock_checked_rebase(
        &state,
        &ctx,
        expected,
        match action {
            RebaseResumeAction::Continue => OperationAction::Continue,
            RebaseResumeAction::Skip => OperationAction::Skip,
        },
    )
    .await?;
    if let Some(runtime) = ctx.rebase_runtime() {
        runtime.set_guard(guard);
        let result = match action {
            RebaseResumeAction::Continue => runtime.session.continue_rebase().await,
            RebaseResumeAction::Skip => runtime.session.skip_rebase().await,
        };
        match result {
            Ok(snapshot) => {
                sync_runtime_after_action(&ctx, &runtime);
                Ok(snapshot)
            }
            Err(err) => {
                sync_runtime_after_action(&ctx, &runtime);
                Err(err.to_serializable())
            }
        }
    } else {
        let config = make_config(&state, &ctx)?;
        let (session, response) = RebaseSession::resume(config, action)
            .await
            .map_err(|err| err.to_serializable())?;
        let active = !session.is_finished();
        let receiver = session.subscribe();
        let runtime = Arc::new(RebaseRuntime::new(session, guard));
        if let Err(err) = ctx.install_rebase_runtime(Arc::clone(&runtime)) {
            runtime.release_guard();
            runtime.session.request_shutdown();
            return Err(err);
        }
        if active {
            spawn_rebase_forwarder(
                app,
                state.clone(),
                repo_id.to_string(),
                runtime.clone(),
                receiver,
            );
        }
        sync_runtime_after_action(&ctx, &runtime);
        Ok(response)
    }
}

#[tauri::command]
pub async fn continue_rebase(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    expected: RepoOperationState,
) -> Result<RebaseStateResponse, SerializableError> {
    resume_rebase(
        Arc::clone(&state),
        app,
        &repo_id,
        RebaseResumeAction::Continue,
        &expected,
    )
    .await
}

#[tauri::command]
pub async fn skip_rebase(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    expected: RepoOperationState,
) -> Result<RebaseStateResponse, SerializableError> {
    resume_rebase(
        Arc::clone(&state),
        app,
        &repo_id,
        RebaseResumeAction::Skip,
        &expected,
    )
    .await
}

#[tauri::command]
pub async fn abort_rebase(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    expected: RepoOperationState,
) -> Result<RebaseStateResponse, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let guard = lock_checked_rebase(&state, &ctx, &expected, OperationAction::Abort).await?;
    if let Some(runtime) = ctx.rebase_runtime() {
        let snapshot = runtime.session.snapshot();
        if snapshot.pending_plan.is_some() || snapshot.pending_message.is_some() {
            return Err(invalid(
                "Cancel the pending rebase plan or commit message editor instead of aborting.",
            ));
        }
        runtime.set_guard(guard);
        match runtime.session.abort_rebase().await {
            Ok(snapshot) => {
                runtime.release_guard();
                ctx.clear_rebase_runtime(&runtime.session_id);
                Ok(snapshot)
            }
            Err(err) => {
                sync_runtime_after_action(&ctx, &runtime);
                Err(err.to_serializable())
            }
        }
    } else {
        let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
        abort_rebase_operation(&state.runner(), &workdir)
            .await
            .map_err(|err| err.to_serializable())?;
        drop(guard);
        let after = inspect_operation(&state, &ctx).await?;
        Ok(RebaseStateResponse {
            operation: after,
            ..Default::default()
        })
    }
}

async fn apply_other_operation(
    state: &AppState,
    repo_id: &str,
    action: OperationAction,
    expected: RepoOperationState,
) -> Result<RebaseStateResponse, SerializableError> {
    let ctx = state.get_repo(repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write_owned()?;
    let after = apply_checked_operation_action(
        &state.runner(),
        &workdir,
        &ctx.canonical_git_dir,
        Some(&ctx.handle),
        action,
        Some(&expected),
    )
    .await
    .map_err(|err| err.to_serializable())?;
    Ok(RebaseStateResponse {
        operation: after,
        ..Default::default()
    })
}

#[tauri::command]
pub async fn continue_repo_operation(
    expected: RepoOperationState,
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<RebaseStateResponse, SerializableError> {
    apply_other_operation(&state, &repo_id, OperationAction::Continue, expected).await
}

#[tauri::command]
pub async fn skip_repo_operation(
    expected: RepoOperationState,
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<RebaseStateResponse, SerializableError> {
    apply_other_operation(&state, &repo_id, OperationAction::Skip, expected).await
}

#[tauri::command]
pub async fn abort_repo_operation(
    expected: RepoOperationState,
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<RebaseStateResponse, SerializableError> {
    apply_other_operation(&state, &repo_id, OperationAction::Abort, expected).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use tine_git::error::ErrorCode;

    #[tokio::test]
    async fn restored_rebase_rechecks_the_banner_after_external_staging() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let git = |args: &[&str]| {
            let output = Command::new("git")
                .current_dir(root)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            output.stdout
        };
        git(&["init", "-b", "main"]);
        git(&["config", "user.name", "Tester"]);
        git(&["config", "user.email", "test@example.com"]);
        for value in ["base", "first", "second"] {
            std::fs::write(root.join("file"), value).unwrap();
            git(&["add", "file"]);
            git(&["commit", "-m", value]);
        }
        let output = Command::new("git")
            .current_dir(root)
            .args(["rebase", "--merge", "--onto", "HEAD~2", "HEAD~1"])
            .output()
            .unwrap();
        assert!(!output.status.success());
        let state = AppState::new();
        let repo = state.open_repo(root).unwrap();
        let ctx = state.get_repo(&repo.repo_id).unwrap();
        let before = inspect_operation(&state, &ctx).await.unwrap().unwrap();
        assert_eq!(before.conflict_count, 1);

        std::fs::write(root.join("file"), "manual resolution").unwrap();
        git(&["add", "file"]);
        for action in [OperationAction::Abort, OperationAction::Skip] {
            let err = lock_checked_rebase(&state, &ctx, &before, action)
                .await
                .unwrap_err();
            assert_eq!(err.code, ErrorCode::StaleSnapshot);
        }
        let mut wrong_step = before.clone();
        wrong_step.progress_current = Some(99);
        let err = lock_checked_rebase(&state, &ctx, &wrong_step, OperationAction::Continue)
            .await
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::StaleSnapshot);
        let guard = lock_checked_rebase(&state, &ctx, &before, OperationAction::Continue)
            .await
            .unwrap();
        assert!(ctx.try_write().is_err());
        drop(guard);
        let after = inspect_operation(&state, &ctx).await.unwrap().unwrap();
        assert_eq!(after.conflict_count, 0);
        assert_eq!(git(&["show", ":file"]), b"manual resolution");
        assert!(
            lock_checked_rebase(&state, &ctx, &after, OperationAction::Abort)
                .await
                .is_ok()
        );
    }
}
