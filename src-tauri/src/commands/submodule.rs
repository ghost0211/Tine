use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::State;
use tine_git::cli::proxy::ProxyConfigResolution;
use tine_git::error::{GitError, SerializableError};
use tine_git::submodule::discover::resolve_nested_workdir;
use tine_git::submodule::{
    self, ExplicitProxyEntry, SUBMODULE_NETWORK_TIMEOUT, SubmoduleActionResult,
    SubmoduleAddOutcome, SubmoduleAddRequest, SubmoduleBatchResult, SubmoduleDetail,
    SubmoduleEntry, SubmoduleProgress, SubmoduleSnapshot, SubmoduleSyncPreviewItem,
    SubmoduleUpdateMode,
};
use tokio::sync::watch;

use crate::config::normalize_path_string;
use crate::state::AppState;

struct SubmoduleTaskGuard {
    state: Arc<AppState>,
    task_id: String,
    rx: watch::Receiver<bool>,
}

impl SubmoduleTaskGuard {
    fn new(
        state: Arc<AppState>,
        repo_id: &str,
        task_id: String,
    ) -> Result<Self, SerializableError> {
        if task_id.trim().is_empty() || task_id.len() > 128 {
            return Err(GitError::InvalidInput {
                message: "Invalid submodule task identifier.".into(),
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

impl Drop for SubmoduleTaskGuard {
    fn drop(&mut self) {
        self.state.finish_task(&self.task_id);
    }
}

async fn load_proxy_snapshot(
    state: &Arc<AppState>,
    parent_repo_path: &Path,
) -> (ProxyConfigResolution, BTreeMap<String, ExplicitProxyEntry>) {
    let Ok(store) = state.config_store() else {
        return (
            ProxyConfigResolution::Invalid {
                reason: "Repository network settings are unavailable.".into(),
            },
            BTreeMap::new(),
        );
    };
    let parent_str = parent_repo_path.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || store.submodule_proxy_snapshot(&parent_str))
        .await
        .unwrap_or_else(|_| {
            (
                ProxyConfigResolution::Invalid {
                    reason: "Failed to read repository network settings.".into(),
                },
                BTreeMap::new(),
            )
        })
}

fn lookup_from_map(
    overrides: &BTreeMap<String, ExplicitProxyEntry>,
    config_loaded_ok: bool,
    path: &Path,
) -> ExplicitProxyEntry {
    if !config_loaded_ok {
        return ExplicitProxyEntry::Invalid {
            reason: "Repository network settings could not be loaded.".into(),
        };
    }
    let key = normalize_path_string(&path.to_string_lossy());
    overrides
        .get(&key)
        .cloned()
        .unwrap_or(ExplicitProxyEntry::NotConfigured)
}

async fn resolve_effective_parent_proxy(
    root_workdir: &Path,
    parent_chain: &[String],
    root_parent_proxy: &ProxyConfigResolution,
    overrides: &BTreeMap<String, ExplicitProxyEntry>,
    config_ok: bool,
) -> ProxyConfigResolution {
    let mut current = root_parent_proxy.clone();
    for depth in 0..parent_chain.len() {
        let sub_key =
            submodule::submodule_config_key(root_workdir, &parent_chain[..=depth].join("/"));
        let entry = lookup_from_map(overrides, config_ok, &sub_key);
        let resolved = submodule::resolve_submodule_proxy(&entry, &current);
        current = match resolved.effective {
            Ok(cfg) => ProxyConfigResolution::Valid(cfg),
            Err(reason) => ProxyConfigResolution::Invalid { reason },
        };
    }
    current
}

#[tauri::command]
pub async fn list_submodules(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    parent_chain: Option<Vec<String>>,
) -> Result<Vec<SubmoduleEntry>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let chain = parent_chain.unwrap_or_default();
    let repo_path = ctx.repo_path();
    let (parent_proxy, overrides) = load_proxy_snapshot(&state, &repo_path).await;
    let config_ok = !matches!(parent_proxy, ProxyConfigResolution::Invalid { .. })
        || !overrides.is_empty()
        || state.config_store().is_ok();
    let runner = state.runner();
    let lookup = |p: &Path| lookup_from_map(&overrides, config_ok, p);
    if chain.is_empty() {
        submodule::list_submodules(&runner, &ctx.handle, &parent_proxy, &lookup)
            .await
            .map_err(|e| e.to_serializable())
    } else {
        submodule::list_nested_submodules(&runner, &ctx.handle, &chain, &parent_proxy, &lookup)
            .await
            .map_err(|e| e.to_serializable())
    }
}

#[tauri::command]
pub async fn get_submodule_detail(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    parent_chain: Option<Vec<String>>,
    path: String,
) -> Result<SubmoduleDetail, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let chain = parent_chain.unwrap_or_default();
    let repo_path = ctx.repo_path();
    let (parent_proxy, overrides) = load_proxy_snapshot(&state, &repo_path).await;
    let runner = state.runner();
    let lookup = |p: &Path| lookup_from_map(&overrides, true, p);
    submodule::get_submodule_detail(&runner, &ctx.handle, &chain, &path, &parent_proxy, &lookup)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn preview_submodule_sync(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: Option<String>,
    parent_chain: Option<Vec<String>>,
    recursive: Option<bool>,
) -> Result<Vec<SubmoduleSyncPreviewItem>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let runner = state.runner();
    let root = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let (workdir, git_dir) = resolve_nested_workdir(
        &runner,
        &root,
        &ctx.canonical_git_dir,
        &parent_chain.unwrap_or_default(),
    )
    .await
    .map_err(|e| e.to_serializable())?;
    submodule::discover::preview_sync_in_dir(
        &runner,
        &workdir,
        &git_dir,
        path.as_deref(),
        recursive.unwrap_or(false),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn init_submodule(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    parent_chain: Option<Vec<String>>,
    path: String,
    expected_snapshot: SubmoduleSnapshot,
) -> Result<SubmoduleActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let root_workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let chain = parent_chain.unwrap_or_default();
    let runner = state.runner();
    let (workdir, git_dir) = if chain.is_empty() {
        (root_workdir.clone(), ctx.canonical_git_dir.clone())
    } else {
        resolve_nested_workdir(&runner, &root_workdir, &ctx.canonical_git_dir, &chain)
            .await
            .map_err(|e| e.to_serializable())?
    };
    let target_dir =
        submodule::resolve_safe_submodule_dir(&workdir, &path).map_err(|e| e.to_serializable())?;
    let _lease =
        Arc::clone(&state).try_acquire_submodule_write_lease(&repo_id, &[target_dir], false)?;
    let (root_proxy, overrides) = load_proxy_snapshot(&state, &root_workdir).await;
    let parent_proxy =
        resolve_effective_parent_proxy(&root_workdir, &chain, &root_proxy, &overrides, true).await;
    let lookup = |p: &Path| lookup_from_map(&overrides, true, p);
    submodule::init_submodule(
        &runner,
        &workdir,
        &git_dir,
        &path,
        &expected_snapshot,
        &parent_proxy,
        &lookup,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn update_submodule(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    parent_chain: Option<Vec<String>>,
    path: String,
    mode: SubmoduleUpdateMode,
    init: bool,
    expected_snapshot: SubmoduleSnapshot,
    task_id: String,
    progress: tauri::ipc::Channel<SubmoduleProgress>,
) -> Result<SubmoduleActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let root_workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let chain = parent_chain.unwrap_or_default();
    let runner = state.runner();
    let (workdir, git_dir) = if chain.is_empty() {
        (root_workdir.clone(), ctx.canonical_git_dir.clone())
    } else {
        resolve_nested_workdir(&runner, &root_workdir, &ctx.canonical_git_dir, &chain)
            .await
            .map_err(|e| e.to_serializable())?
    };
    let target_dir =
        submodule::resolve_safe_submodule_dir(&workdir, &path).map_err(|e| e.to_serializable())?;
    let _lease =
        Arc::clone(&state).try_acquire_submodule_write_lease(&repo_id, &[target_dir], false)?;
    let task = SubmoduleTaskGuard::new(Arc::clone(&state), &repo_id, task_id)?;
    let (root_proxy, overrides) = load_proxy_snapshot(&state, &root_workdir).await;
    let parent_proxy =
        resolve_effective_parent_proxy(&root_workdir, &chain, &root_proxy, &overrides, true).await;
    let lookup = |p: &Path| lookup_from_map(&overrides, true, p);
    submodule::update_submodule(
        &runner,
        &repo_id,
        &workdir,
        &git_dir,
        &path,
        mode,
        init,
        &expected_snapshot,
        &parent_proxy,
        &lookup,
        SUBMODULE_NETWORK_TIMEOUT,
        Some(task.receiver()),
        |evt| {
            let _ = progress.send(evt);
        },
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn batch_update_submodules(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    mode: SubmoduleUpdateMode,
    init: bool,
    recursive: bool,
    task_id: String,
    progress: tauri::ipc::Channel<SubmoduleProgress>,
) -> Result<SubmoduleBatchResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let root_workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    // Reserve the whole parent workdir so every open submodule tab under it is locked deterministically.
    let _lease = Arc::clone(&state).try_acquire_submodule_write_lease(
        &repo_id,
        std::slice::from_ref(&root_workdir),
        false,
    )?;
    let task = SubmoduleTaskGuard::new(Arc::clone(&state), &repo_id, task_id)?;
    let (parent_proxy, overrides) = load_proxy_snapshot(&state, &root_workdir).await;
    let runner = state.runner();
    let lookup = |p: &Path| lookup_from_map(&overrides, true, p);
    submodule::batch_update_submodules(
        &runner,
        &repo_id,
        &root_workdir,
        &ctx.canonical_git_dir,
        mode,
        init,
        recursive,
        &parent_proxy,
        &lookup,
        SUBMODULE_NETWORK_TIMEOUT,
        Some(task.receiver()),
        |evt| {
            let _ = progress.send(evt);
        },
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn sync_submodules(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: Option<String>,
    parent_chain: Option<Vec<String>>,
    expected_snapshots: Vec<String>,
    recursive: Option<bool>,
) -> Result<SubmoduleBatchResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let root_workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let runner = state.runner();
    let (workdir, git_dir) = resolve_nested_workdir(
        &runner,
        &root_workdir,
        &ctx.canonical_git_dir,
        &parent_chain.unwrap_or_default(),
    )
    .await
    .map_err(|e| e.to_serializable())?;
    let lock_target: PathBuf = if let Some(ref p) = path {
        submodule::resolve_safe_submodule_dir(&workdir, p).map_err(|e| e.to_serializable())?
    } else {
        workdir.clone()
    };
    let _lease =
        Arc::clone(&state).try_acquire_submodule_write_lease(&repo_id, &[lock_target], false)?;
    let preview = submodule::discover::preview_sync_in_dir(
        &runner,
        &workdir,
        &git_dir,
        path.as_deref(),
        recursive.unwrap_or(false),
    )
    .await
    .map_err(|e| e.to_serializable())?;
    if preview
        .iter()
        .map(|item| &item.snapshot_id)
        .ne(expected_snapshots.iter())
    {
        return Err(GitError::StaleSnapshot {
            message: "The submodule URLs changed. Review a fresh preview before syncing.".into(),
        }
        .to_serializable());
    }
    submodule::sync_submodules(
        &runner,
        &workdir,
        &git_dir,
        path.as_deref(),
        recursive.unwrap_or(false),
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn add_submodule(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: SubmoduleAddRequest,
    task_id: String,
    progress: tauri::ipc::Channel<SubmoduleProgress>,
) -> Result<SubmoduleAddOutcome, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let root_workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let validated_path =
        submodule::validate_submodule_path(request.path.trim()).map_err(|e| e.to_serializable())?;
    let target_dir = submodule::resolve_safe_submodule_dir(&root_workdir, &validated_path)
        .map_err(|e| e.to_serializable())?;
    let _lease =
        Arc::clone(&state).try_acquire_submodule_write_lease(&repo_id, &[target_dir], false)?;
    let task = SubmoduleTaskGuard::new(Arc::clone(&state), &repo_id, task_id)?;
    let (parent_proxy, overrides) = load_proxy_snapshot(&state, &root_workdir).await;
    let runner = state.runner();
    let lookup = |p: &Path| lookup_from_map(&overrides, true, p);
    submodule::add_submodule(
        &runner,
        &repo_id,
        &root_workdir,
        &ctx.canonical_git_dir,
        &request,
        &parent_proxy,
        &lookup,
        SUBMODULE_NETWORK_TIMEOUT,
        Some(task.receiver()),
        |evt| {
            let _ = progress.send(evt);
        },
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn deinit_submodule(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    parent_chain: Option<Vec<String>>,
    path: String,
    expected_snapshot: SubmoduleSnapshot,
) -> Result<SubmoduleActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let root_workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let chain = parent_chain.unwrap_or_default();
    let runner = state.runner();
    let (workdir, git_dir) = if chain.is_empty() {
        (root_workdir.clone(), ctx.canonical_git_dir.clone())
    } else {
        resolve_nested_workdir(&runner, &root_workdir, &ctx.canonical_git_dir, &chain)
            .await
            .map_err(|e| e.to_serializable())?
    };
    let target_dir =
        submodule::resolve_safe_submodule_dir(&workdir, &path).map_err(|e| e.to_serializable())?;
    // Require closing open submodule tab before deinit removes working tree files.
    let _lease =
        Arc::clone(&state).try_acquire_submodule_write_lease(&repo_id, &[target_dir], true)?;
    let (root_proxy, overrides) = load_proxy_snapshot(&state, &root_workdir).await;
    let parent_proxy =
        resolve_effective_parent_proxy(&root_workdir, &chain, &root_proxy, &overrides, true).await;
    let lookup = |p: &Path| lookup_from_map(&overrides, true, p);
    submodule::deinit_submodule(
        &runner,
        &workdir,
        &git_dir,
        &path,
        &expected_snapshot,
        &parent_proxy,
        &lookup,
    )
    .await
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn remove_submodule(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    parent_chain: Option<Vec<String>>,
    path: String,
    expected_snapshot: SubmoduleSnapshot,
) -> Result<SubmoduleActionResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let root_workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let chain = parent_chain.unwrap_or_default();
    let runner = state.runner();
    let (workdir, git_dir) = if chain.is_empty() {
        (root_workdir.clone(), ctx.canonical_git_dir.clone())
    } else {
        resolve_nested_workdir(&runner, &root_workdir, &ctx.canonical_git_dir, &chain)
            .await
            .map_err(|e| e.to_serializable())?
    };
    let target_dir =
        submodule::resolve_safe_submodule_dir(&workdir, &path).map_err(|e| e.to_serializable())?;
    // Block removal if the submodule (or any nested descendant) is open in its own tab.
    let _lease =
        Arc::clone(&state).try_acquire_submodule_write_lease(&repo_id, &[target_dir], true)?;
    let (root_proxy, overrides) = load_proxy_snapshot(&state, &root_workdir).await;
    let parent_proxy =
        resolve_effective_parent_proxy(&root_workdir, &chain, &root_proxy, &overrides, true).await;
    let lookup = |p: &Path| lookup_from_map(&overrides, true, p);
    submodule::remove_submodule(
        &runner,
        &workdir,
        &git_dir,
        &path,
        &expected_snapshot,
        &parent_proxy,
        &lookup,
    )
    .await
    .map_err(|e| e.to_serializable())
}

/// Verifies a submodule is initialized, checked out, and points to its own distinct
/// Git repository before opening it as a separate tab (prevents uninitialized directories
/// from walking up and opening the parent repository).
#[tauri::command]
pub async fn verify_submodule_open_path(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    parent_chain: Option<Vec<String>>,
    path: String,
) -> Result<String, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let chain = parent_chain.unwrap_or_default();
    let repo_path = ctx.repo_path();
    let (parent_proxy, overrides) = load_proxy_snapshot(&state, &repo_path).await;
    let runner = state.runner();
    let lookup = |p: &Path| lookup_from_map(&overrides, true, p);
    let detail = submodule::get_submodule_detail(
        &runner,
        &ctx.handle,
        &chain,
        &path,
        &parent_proxy,
        &lookup,
    )
    .await
    .map_err(|e| e.to_serializable())?;
    if !detail.entry.actions.open_in_tab.enabled {
        return Err(GitError::InvalidInput {
            message: detail
                .entry
                .actions
                .open_in_tab
                .reason
                .unwrap_or_else(|| "Submodule cannot be opened as a separate repository.".into()),
        }
        .to_serializable());
    }
    let abs = detail.entry.absolute_path.ok_or_else(|| {
        GitError::InvalidInput {
            message: "Submodule path is unavailable.".into(),
        }
        .to_serializable()
    })?;
    Ok(abs)
}

#[tauri::command]
pub fn cancel_submodule_task(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
) -> bool {
    state.cancel_task_for_repo(&repo_id, &task_id)
}
