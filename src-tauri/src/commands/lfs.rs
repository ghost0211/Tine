use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::State;
use tine_git::cli::proxy::ProxyConfigResolution;
use tine_git::error::{GitError, SerializableError};
use tine_git::lfs::{
    self, LFS_STALL_TIMEOUT, LfsCheckoutMode, LfsEnvironment, LfsFileDetail, LfsFilesSummary,
    LfsHookState, LfsInitPreview, LfsInitResult, LfsProgress, LfsPullPreview,
    LfsRenormalizePreview, LfsRenormalizeResult, LfsRulePreview, LfsRulesSnapshot,
    LfsTransferOutcome, LfsVersionProbe,
};
use tokio::sync::watch;

use crate::state::{AppState, RepoContext};

struct LfsTaskGuard {
    state: Arc<AppState>,
    task_id: String,
    rx: watch::Receiver<bool>,
}

impl LfsTaskGuard {
    fn new(
        state: Arc<AppState>,
        repo_id: &str,
        task_id: String,
    ) -> Result<Self, SerializableError> {
        if task_id.trim().is_empty() || task_id.len() > 128 {
            return Err(GitError::InvalidInput {
                message: "Invalid Git LFS task identifier.".into(),
            }
            .to_serializable());
        }
        let rx = state.register_task_for_repo(&task_id, Some(repo_id));
        Ok(Self { state, task_id, rx })
    }

    fn receiver(&self) -> watch::Receiver<bool> {
        self.rx.clone()
    }
}

impl Drop for LfsTaskGuard {
    fn drop(&mut self) {
        self.state.finish_task(&self.task_id);
    }
}

async fn resolve_version_probe(
    state: &Arc<AppState>,
    cwd: &Path,
    force_refresh: bool,
) -> LfsVersionProbe {
    let runner = state.runner();
    let exe = runner.executable().to_path_buf();
    if !force_refresh && let Some(cached) = state.cached_lfs_version(&exe) {
        return cached;
    }
    let probe = lfs::detect_lfs_version(&runner, cwd).await;
    state.store_lfs_version(exe, probe.clone());
    probe
}

async fn inspect_ctx_lfs_env(
    state: &Arc<AppState>,
    ctx: &Arc<RepoContext>,
    force_refresh: bool,
) -> Result<LfsEnvironment, SerializableError> {
    let repo_path = ctx.repo_path();
    let git_dir = ctx.canonical_git_dir.clone();
    let common_dir = ctx.common_git_dir.clone();
    let is_bare = ctx.handle.workdir().is_none();
    let is_unborn = !ctx.handle.has_head_commit();
    let is_linked_worktree = git_dir != common_dir;
    let version = resolve_version_probe(state, &repo_path, force_refresh).await;
    lfs::inspect_lfs_env(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        &git_dir,
        &common_dir,
        is_bare,
        is_unborn,
        is_linked_worktree,
        version,
    )
    .await
    .map_err(|e| e.to_serializable())
}

async fn load_repo_proxy_snapshot(
    state: &Arc<AppState>,
    ctx: &Arc<RepoContext>,
) -> ProxyConfigResolution {
    let key = ctx.config_key();
    match state.config_store() {
        Ok(store) => tokio::task::spawn_blocking(move || store.repo_proxy_resolution(&key))
            .await
            .unwrap_or_else(|_| ProxyConfigResolution::Invalid {
                reason: "Failed to read repository proxy settings.".into(),
            }),
        Err(_) => ProxyConfigResolution::Invalid {
            reason: "Repository network settings are unavailable.".into(),
        },
    }
}

fn storage_dir_from_env(ctx: &RepoContext, env: &LfsEnvironment) -> PathBuf {
    env.lfs_storage_dir
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| ctx.common_git_dir.join("lfs"))
}

#[tauri::command]
pub async fn detect_lfs_env(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    force_refresh: Option<bool>,
) -> Result<LfsEnvironment, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    inspect_ctx_lfs_env(&state, &ctx, force_refresh.unwrap_or(false)).await
}

#[tauri::command]
pub async fn preview_lfs_init(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    skip_hooks: bool,
) -> Result<LfsInitPreview, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, true).await?;
    Ok(lfs::preview_init_local(
        &ctx.common_git_dir,
        &env,
        skip_hooks,
    ))
}

#[tauri::command]
pub async fn init_lfs_local(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    skip_hooks: bool,
    expected_hook_state: LfsHookState,
) -> Result<LfsInitResult, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    // Shared config/hooks lock protects sibling linked worktrees and refs actions.
    let _lease = Arc::clone(&state).try_acquire_lfs_write_lease(&repo_id, None, true, true)?;
    let repo_path = ctx.repo_path();
    let git_dir = ctx.canonical_git_dir.clone();
    let common_dir = ctx.common_git_dir.clone();
    let is_bare = ctx.handle.workdir().is_none();
    let is_unborn = !ctx.handle.has_head_commit();
    let is_linked_worktree = git_dir != common_dir;
    let version = resolve_version_probe(&state, &repo_path, true).await;
    lfs::init_lfs_local(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        &git_dir,
        &common_dir,
        is_bare,
        is_unborn,
        is_linked_worktree,
        version,
        skip_hooks,
        expected_hook_state,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn list_lfs_rules(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<LfsRulesSnapshot, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.handle.workdir().map(Path::to_path_buf);
    lfs::list_lfs_rules(
        &state.runner(),
        workdir.as_deref(),
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn preview_lfs_track(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    pattern: String,
    literal: bool,
    lockable: bool,
) -> Result<LfsRulePreview, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    lfs::preview_track_rule(
        &state.runner(),
        &workdir,
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
        &pattern,
        literal,
        lockable,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn track_lfs_pattern(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    pattern: String,
    literal: bool,
    lockable: bool,
    expected_root_attributes_hash: Option<String>,
) -> Result<LfsRulesSnapshot, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _lease = Arc::clone(&state).try_acquire_lfs_write_lease(&repo_id, None, false, true)?;
    let version = resolve_version_probe(&state, &workdir, false).await;
    if !version.installed || !version.supported {
        return Err(GitError::CommandFailed {
            code: if !version.installed {
                tine_git::error::ErrorCode::GitLfsNotInstalled
            } else {
                tine_git::error::ErrorCode::GitLfsUnsupportedVersion
            },
            message: version
                .diagnostic
                .unwrap_or_else(|| "Git LFS is not installed or unsupported.".into()),
            command: "git lfs track".into(),
            exit_code: None,
            stderr: String::new(),
            retryable: false,
        }
        .to_serializable());
    }
    lfs::apply_track_rule(
        &state.runner(),
        &workdir,
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
        &pattern,
        literal,
        lockable,
        expected_root_attributes_hash.as_deref(),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn preview_lfs_untrack(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    pattern: String,
) -> Result<LfsRulePreview, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    lfs::preview_untrack_rule(
        &state.runner(),
        &workdir,
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
        &pattern,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn untrack_lfs_pattern(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    pattern: String,
    expected_root_attributes_hash: Option<String>,
) -> Result<LfsRulesSnapshot, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _lease = Arc::clone(&state).try_acquire_lfs_write_lease(&repo_id, None, false, true)?;
    let version = resolve_version_probe(&state, &workdir, false).await;
    if !version.installed || !version.supported {
        return Err(GitError::CommandFailed {
            code: if !version.installed {
                tine_git::error::ErrorCode::GitLfsNotInstalled
            } else {
                tine_git::error::ErrorCode::GitLfsUnsupportedVersion
            },
            message: version
                .diagnostic
                .unwrap_or_else(|| "Git LFS is not installed or unsupported.".into()),
            command: "git lfs untrack".into(),
            exit_code: None,
            stderr: String::new(),
            retryable: false,
        }
        .to_serializable());
    }
    lfs::apply_untrack_rule(
        &state.runner(),
        &workdir,
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
        &pattern,
        expected_root_attributes_hash.as_deref(),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn preview_lfs_renormalize(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    paths: Vec<String>,
) -> Result<LfsRenormalizePreview, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    lfs::preview_renormalize(&state.runner(), &ctx.handle, &workdir, &paths)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn renormalize_lfs_files(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    paths: Vec<String>,
    expected_snapshot_id: String,
) -> Result<LfsRenormalizeResult, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, false).await?;
    if !env.installed || !env.supported || !env.filter_configured {
        return Err(GitError::CommandFailed {
            code: if !env.installed {
                tine_git::error::ErrorCode::GitLfsNotInstalled
            } else if !env.supported {
                tine_git::error::ErrorCode::GitLfsUnsupportedVersion
            } else {
                tine_git::error::ErrorCode::GitLfsNotConfigured
            },
            message: if !env.installed {
                "Git LFS is not installed.".into()
            } else if !env.supported {
                "Installed Git LFS version is unsupported.".into()
            } else {
                "Git LFS clean/smudge filters are not configured for this repository. Initialize Git LFS first.".into()
            },
            command: "git add --renormalize".into(),
            exit_code: None,
            stderr: String::new(),
            retryable: false,
        }
        .to_serializable());
    }
    let storage = storage_dir_from_env(&ctx, &env);
    let _lease =
        Arc::clone(&state).try_acquire_lfs_write_lease(&repo_id, Some(&storage), false, true)?;
    lfs::execute_renormalize(
        &state.runner(),
        &ctx.handle,
        &workdir,
        &paths,
        &expected_snapshot_id,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn list_lfs_files(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<LfsFilesSummary, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, false).await?;
    let repo_path = ctx.repo_path();
    let workdir = ctx.handle.workdir().map(Path::to_path_buf);
    lfs::list_lfs_files(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        workdir.as_deref(),
        &ctx.common_git_dir,
        &env,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_lfs_file_detail(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    remote: Option<String>,
) -> Result<LfsFileDetail, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, false).await?;
    let proxy_res = load_repo_proxy_snapshot(&state, &ctx).await;
    let repo_path = ctx.repo_path();
    let workdir = ctx.handle.workdir().map(Path::to_path_buf);
    let remote_name = remote.as_deref().unwrap_or("origin");
    lfs::get_lfs_file_detail(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        workdir.as_deref(),
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
        &env,
        &path,
        remote_name,
        &proxy_res,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn lfs_fetch(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
    remote: String,
    reference: Option<String>,
    include_paths: Option<Vec<String>>,
    progress: tauri::ipc::Channel<LfsProgress>,
) -> Result<LfsTransferOutcome, SerializableError> {
    let state = Arc::clone(&state);
    let task = LfsTaskGuard::new(Arc::clone(&state), &repo_id, task_id.clone())?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, false).await?;
    let storage = storage_dir_from_env(&ctx, &env);
    let _lease =
        Arc::clone(&state).try_acquire_lfs_write_lease(&repo_id, Some(&storage), false, true)?;
    let proxy_res = load_repo_proxy_snapshot(&state, &ctx).await;
    let repo_path = ctx.repo_path();
    let paths = include_paths.unwrap_or_default();
    lfs::lfs_fetch(
        &state.runner(),
        &repo_path,
        &env,
        &proxy_res,
        &remote,
        reference.as_deref(),
        &paths,
        &task_id,
        LFS_STALL_TIMEOUT,
        Some(task.receiver()),
        |ev| {
            let _ = progress.send(ev);
        },
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn fetch_historical_lfs_object(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
    remote: String,
    commit_oid: String,
    path: String,
    expected_oid: String,
    progress: tauri::ipc::Channel<LfsProgress>,
) -> Result<LfsTransferOutcome, SerializableError> {
    let state = Arc::clone(&state);
    let task = LfsTaskGuard::new(Arc::clone(&state), &repo_id, task_id.clone())?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, false).await?;
    let storage = storage_dir_from_env(&ctx, &env);
    let _lease =
        Arc::clone(&state).try_acquire_lfs_write_lease(&repo_id, Some(&storage), false, true)?;
    let proxy_res = load_repo_proxy_snapshot(&state, &ctx).await;
    let repo_path = ctx.repo_path();
    lfs::fetch_historical_lfs_object(
        &state.runner(),
        &repo_path,
        &env,
        &proxy_res,
        &remote,
        &commit_oid,
        &path,
        &expected_oid,
        &task_id,
        LFS_STALL_TIMEOUT,
        Some(task.receiver()),
        |ev| {
            let _ = progress.send(ev);
        },
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn preview_lfs_pull(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    remote: String,
    reference: Option<String>,
    paths: Option<Vec<String>>,
    mode: Option<LfsCheckoutMode>,
) -> Result<LfsPullPreview, SerializableError> {
    let state = Arc::clone(&state);
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, false).await?;
    let proxy_res = load_repo_proxy_snapshot(&state, &ctx).await;
    let repo_path = ctx.repo_path();
    let workdir = ctx.handle.workdir().map(Path::to_path_buf);
    let mode_label = match mode.unwrap_or(LfsCheckoutMode::FetchAndCheckout) {
        LfsCheckoutMode::LocalOnly => "localOnly",
        LfsCheckoutMode::FetchAndCheckout => "fetchAndCheckout",
    };
    lfs::preview_lfs_pull_or_checkout(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        workdir.as_deref(),
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
        &env,
        &proxy_res,
        &remote,
        reference.as_deref(),
        paths.as_deref(),
        mode_label,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn lfs_pull(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
    remote: String,
    reference: Option<String>,
    paths: Option<Vec<String>>,
    expected_snapshot_id: String,
    progress: tauri::ipc::Channel<LfsProgress>,
) -> Result<LfsTransferOutcome, SerializableError> {
    let state = Arc::clone(&state);
    let task = LfsTaskGuard::new(Arc::clone(&state), &repo_id, task_id.clone())?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, false).await?;
    let storage = storage_dir_from_env(&ctx, &env);
    let _lease =
        Arc::clone(&state).try_acquire_lfs_write_lease(&repo_id, Some(&storage), false, true)?;
    let proxy_res = load_repo_proxy_snapshot(&state, &ctx).await;
    let repo_path = ctx.repo_path();
    lfs::execute_lfs_checkout_or_pull(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        &workdir,
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
        &env,
        &proxy_res,
        LfsCheckoutMode::FetchAndCheckout,
        Some(&remote),
        reference.as_deref(),
        paths.as_deref(),
        &expected_snapshot_id,
        &task_id,
        LFS_STALL_TIMEOUT,
        Some(task.receiver()),
        |ev| {
            let _ = progress.send(ev);
        },
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn lfs_checkout(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
    paths: Vec<String>,
    mode: LfsCheckoutMode,
    remote: Option<String>,
    reference: Option<String>,
    expected_snapshot_id: String,
    progress: tauri::ipc::Channel<LfsProgress>,
) -> Result<LfsTransferOutcome, SerializableError> {
    let state = Arc::clone(&state);
    let task = LfsTaskGuard::new(Arc::clone(&state), &repo_id, task_id.clone())?;
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let env = inspect_ctx_lfs_env(&state, &ctx, false).await?;
    let storage =
        (mode == LfsCheckoutMode::FetchAndCheckout).then(|| storage_dir_from_env(&ctx, &env));
    let _lease = Arc::clone(&state).try_acquire_lfs_write_lease(
        &repo_id,
        storage.as_deref(),
        false,
        true,
    )?;
    let proxy_res = load_repo_proxy_snapshot(&state, &ctx).await;
    let repo_path = ctx.repo_path();
    lfs::execute_lfs_checkout_or_pull(
        &state.runner(),
        &ctx.handle,
        &repo_path,
        &workdir,
        &ctx.canonical_git_dir,
        &ctx.common_git_dir,
        &env,
        &proxy_res,
        mode,
        remote.as_deref(),
        reference.as_deref(),
        Some(&paths),
        &expected_snapshot_id,
        &task_id,
        LFS_STALL_TIMEOUT,
        Some(task.receiver()),
        |ev| {
            let _ = progress.send(ev);
        },
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn cancel_lfs_task(state: State<'_, Arc<AppState>>, repo_id: String, task_id: String) -> bool {
    state.cancel_task_for_repo(&repo_id, &task_id)
}
