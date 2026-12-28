use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use serde::{Deserialize, Serialize};
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::error::{ErrorCode, GitError, Result, SerializableError};
use tine_git::history::FileHistorySession;
use tine_git::read::{GixRepoHandle, GraphWalkSession};
use tine_git::rebase::RebaseSession;
use tine_git::types::{GraphQuery, RefInfo, RepoInfo};
use uuid::Uuid;

use crate::config::{ConfigStore, SharedConfigStore};
use crate::settings::{SettingsStore, SharedSettingsStore};

const MAX_ACTIVE_GRAPH_SESSIONS: usize = 8;
const MAX_ACTIVE_HISTORY_SESSIONS: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RepoLifecycle {
    Active,
    Suspended,
    Closed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedRepo {
    pub repo_id: String,
    pub info: RepoInfo,
    pub refs: Vec<RefInfo>,
    pub lifecycle: RepoLifecycle,
}

pub struct RebaseRuntime {
    pub session_id: String,
    pub session: RebaseSession,
    guard: Mutex<Option<tokio::sync::OwnedMutexGuard<()>>>,
}

impl RebaseRuntime {
    pub fn new(session: RebaseSession, guard: tokio::sync::OwnedMutexGuard<()>) -> Self {
        Self {
            session_id: session.session_id().to_string(),
            session,
            guard: Mutex::new(Some(guard)),
        }
    }

    pub fn has_guard(&self) -> bool {
        self.guard
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    pub fn set_guard(&self, guard: tokio::sync::OwnedMutexGuard<()>) {
        if let Ok(mut slot) = self.guard.lock() {
            *slot = Some(guard);
        }
    }

    pub fn release_guard(&self) {
        if let Ok(mut slot) = self.guard.lock() {
            slot.take();
        }
    }
}

pub struct RepoContext {
    pub repo_id: String,
    pub canonical_git_dir: PathBuf,
    pub common_git_dir: PathBuf,
    pub handle: GixRepoHandle,
    pub sync_task: Mutex<Option<(String, tokio::sync::oneshot::Sender<()>)>>,
    lifecycle: Mutex<RepoLifecycle>,
    closed: AtomicBool,
    rebase: Mutex<Option<Arc<RebaseRuntime>>>,
    /// Reject overlapping writes instead of replaying a stale action after a long pull.
    write_lock: Arc<tokio::sync::Mutex<()>>,
}

impl RepoContext {
    pub fn try_write(
        &self,
    ) -> std::result::Result<tokio::sync::MutexGuard<'_, ()>, SerializableError> {
        let guard = self.write_lock.try_lock().map_err(|_| {
            GitError::InvalidInput {
                message: "A Git operation is running. Wait for it to finish or cancel it first."
                    .into(),
            }
            .to_serializable()
        })?;
        self.ensure_open()?;
        Ok(guard)
    }

    // A command can hold an Arc acquired before close_repo took the lock.
    fn ensure_open(&self) -> std::result::Result<(), SerializableError> {
        if self.is_closed() {
            return Err(GitError::InvalidInput {
                message: "Repository tab is closed.".into(),
            }
            .to_serializable());
        }
        Ok(())
    }

    pub fn try_write_owned(
        &self,
    ) -> std::result::Result<tokio::sync::OwnedMutexGuard<()>, SerializableError> {
        let guard = self.write_lock.clone().try_lock_owned().map_err(|_| {
            GitError::InvalidInput {
                message: "A Git operation is running. Wait for it to finish or cancel it first."
                    .into(),
            }
            .to_serializable()
        })?;
        self.ensure_open()?;
        Ok(guard)
    }

    pub fn lifecycle(&self) -> RepoLifecycle {
        self.lifecycle
            .lock()
            .map(|state| *state)
            .unwrap_or(RepoLifecycle::Closed)
    }

    fn set_lifecycle(&self, next: RepoLifecycle) {
        if let Ok(mut state) = self.lifecycle.lock()
            && *state != RepoLifecycle::Closed
        {
            *state = next;
        }
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    fn mark_closed(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.set_lifecycle(RepoLifecycle::Closed);
    }

    pub fn rebase_runtime(&self) -> Option<Arc<RebaseRuntime>> {
        self.rebase.lock().ok().and_then(|slot| slot.clone())
    }

    /// Reports whether a Git write task or a pending interactive editor holds this repository's write lock.
    pub fn has_active_git_task(&self) -> bool {
        if self.write_lock.try_lock().is_err() {
            return true;
        }
        self.sync_task
            .lock()
            .map(|task| task.is_some())
            .unwrap_or(false)
    }

    pub fn install_rebase_runtime(
        &self,
        runtime: Arc<RebaseRuntime>,
    ) -> std::result::Result<(), SerializableError> {
        let mut slot = self.rebase.lock().map_err(|_| {
            GitError::Internal("rebase session lock poisoned".into()).to_serializable()
        })?;
        if let Some(existing) = slot.as_ref() {
            return Err(GitError::InvalidInput {
                message: format!(
                    "A rebase is already active (session {}).",
                    existing.session_id
                ),
            }
            .to_serializable());
        }
        *slot = Some(runtime);
        Ok(())
    }

    pub fn clear_rebase_runtime(&self, session_id: &str) -> Option<Arc<RebaseRuntime>> {
        let mut slot = self.rebase.lock().ok()?;
        if slot
            .as_ref()
            .is_some_and(|runtime| runtime.session_id == session_id)
        {
            slot.take()
        } else {
            None
        }
    }

    pub fn release_rebase_guard(&self, session_id: &str) -> bool {
        let runtime = self.rebase_runtime();
        if let Some(runtime) = runtime
            && runtime.session_id == session_id
        {
            runtime.release_guard();
            return true;
        }
        false
    }

    pub fn repo_path(&self) -> PathBuf {
        self.handle
            .workdir()
            .unwrap_or_else(|| self.handle.git_dir())
            .to_path_buf()
    }

    /// Canonical path key used in `repos.json` (`workspaces` and `repoSettings`).
    /// Linked worktrees retain distinct worktree paths and therefore distinct settings.
    pub fn config_key(&self) -> String {
        crate::config::normalize_path_string(&self.repo_path().to_string_lossy())
    }

    pub fn require_workdir(&self) -> Result<PathBuf> {
        self.handle
            .workdir()
            .map(Path::to_path_buf)
            .ok_or_else(|| GitError::InvalidInput {
                message: "operation requires a working tree (bare repository)".to_string(),
            })
    }
}

struct SessionEntry {
    repo_id: String,
    session: Arc<GraphWalkSession>,
}

struct HistorySessionEntry {
    repo_id: String,
    session: Arc<FileHistorySession>,
}

struct CancelTaskEntry {
    tx: tokio::sync::watch::Sender<bool>,
    repo_id: Option<String>,
}

#[derive(Debug, Clone, Copy)]
struct PathReservation {
    kind: &'static str,
}

pub struct AppState {
    repos: RwLock<HashMap<String, Arc<RepoContext>>>,
    open_lock: Mutex<()>,
    busy_paths: Mutex<HashMap<PathBuf, PathReservation>>,
    common_write_locks: Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>,
    lfs_storage_locks: Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>,
    lfs_version_cache: Mutex<Option<(PathBuf, tine_git::lfs::LfsVersionProbe)>>,
    sessions: Mutex<HashMap<String, SessionEntry>>,
    session_order: Mutex<VecDeque<String>>,
    history_sessions: Mutex<HashMap<String, HistorySessionEntry>>,
    history_order: Mutex<VecDeque<String>>,
    cancel_tasks: Mutex<HashMap<String, CancelTaskEntry>>,
    log_store: Arc<CommandLogStore>,
    git_executable: RwLock<PathBuf>,
    config_dir: RwLock<Option<PathBuf>>,
    log_dir: RwLock<Option<PathBuf>>,
    file_logging_active: AtomicBool,
    pub(crate) updates: Mutex<crate::updater::UpdateSlot>,
    config_store: RwLock<Option<SharedConfigStore>>,
    settings_store: RwLock<Option<SharedSettingsStore>>,
    initial_os_theme: RwLock<Option<String>>,
}

/// Lease holding write locks across a parent repository and any open affected
/// submodule tabs, while reserving the target path(s) against concurrent `open_repo`.
pub struct SubmoduleWriteLease {
    state: Arc<AppState>,
    locked_paths: Vec<PathBuf>,
    _guards: Vec<tokio::sync::OwnedMutexGuard<()>>,
}

impl Drop for SubmoduleWriteLease {
    fn drop(&mut self) {
        if let Ok(mut busy) = self.state.busy_paths.lock() {
            for path in &self.locked_paths {
                busy.remove(path);
            }
        }
    }
}

/// Lease coordinating Git worktree and shared-ref operations across all open
/// tabs sharing the same Git common directory, plus path reservations blocking
/// concurrent `open_repo` and conflicting submodule/worktree writes.
pub struct WorktreeWriteLease {
    state: Arc<AppState>,
    reserved_paths: Vec<PathBuf>,
    common_git_dir: Option<PathBuf>,
    common_guard: Option<tokio::sync::OwnedMutexGuard<()>>,
    repo_guards: Vec<tokio::sync::OwnedMutexGuard<()>>,
}

impl Drop for WorktreeWriteLease {
    fn drop(&mut self) {
        self.repo_guards.clear();
        self.common_guard.take();
        if let Some(common_dir) = &self.common_git_dir
            && let Ok(mut map) = self.state.common_write_locks.lock()
            && map
                .get(common_dir)
                .is_some_and(|arc| Arc::strong_count(arc) == 1)
        {
            map.remove(common_dir);
        }
        if let Ok(mut busy) = self.state.busy_paths.lock() {
            for path in &self.reserved_paths {
                busy.remove(path);
            }
        }
    }
}

/// Lease coordinating Git LFS writes across the caller's repository,
/// optional shared common config/hooks, and optional shared LFS object storage
/// (including custom `lfs.storage` and linked worktrees).
pub struct LfsWriteLease {
    state: Arc<AppState>,
    common_git_dir: Option<PathBuf>,
    lfs_storage_dir: Option<PathBuf>,
    common_guard: Option<tokio::sync::OwnedMutexGuard<()>>,
    storage_guard: Option<tokio::sync::OwnedMutexGuard<()>>,
    repo_guard: Option<tokio::sync::OwnedMutexGuard<()>>,
}

impl Drop for LfsWriteLease {
    fn drop(&mut self) {
        self.repo_guard.take();
        self.storage_guard.take();
        self.common_guard.take();
        if let Some(storage_dir) = &self.lfs_storage_dir
            && let Ok(mut map) = self.state.lfs_storage_locks.lock()
            && map
                .get(storage_dir)
                .is_some_and(|arc| Arc::strong_count(arc) == 1)
        {
            map.remove(storage_dir);
        }
        if let Some(common_dir) = &self.common_git_dir
            && let Ok(mut map) = self.state.common_write_locks.lock()
            && map
                .get(common_dir)
                .is_some_and(|arc| Arc::strong_count(arc) == 1)
        {
            map.remove(common_dir);
        }
    }
}

fn paths_overlap(a: &Path, b: &Path) -> bool {
    tine_git::worktree::paths_overlap_platform(a, b)
}

fn canonical_or_raw(path: &Path) -> PathBuf {
    tine_git::worktree::normalize_existing_or_parent(path)
        .unwrap_or_else(|_| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()))
}

impl AppState {
    pub fn new() -> Self {
        Self {
            repos: RwLock::new(HashMap::new()),
            open_lock: Mutex::new(()),
            busy_paths: Mutex::new(HashMap::new()),
            common_write_locks: Mutex::new(HashMap::new()),
            lfs_storage_locks: Mutex::new(HashMap::new()),
            lfs_version_cache: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            session_order: Mutex::new(VecDeque::new()),
            history_sessions: Mutex::new(HashMap::new()),
            history_order: Mutex::new(VecDeque::new()),
            cancel_tasks: Mutex::new(HashMap::new()),
            log_store: Arc::new(CommandLogStore::new()),
            git_executable: RwLock::new(PathBuf::from("git")),
            config_dir: RwLock::new(None),
            log_dir: RwLock::new(None),
            file_logging_active: AtomicBool::new(false),
            updates: Mutex::default(),
            config_store: RwLock::new(None),
            settings_store: RwLock::new(None),
            initial_os_theme: RwLock::new(None),
        }
    }

    pub fn with_config_dir(dir: PathBuf) -> Self {
        let state = Self::new();
        state.init_config_store(dir);
        state
    }

    pub fn set_config_store(&self, store: SharedConfigStore) {
        if let Ok(mut slot) = self.config_store.write() {
            *slot = Some(store);
        }
    }

    pub fn init_config_store(&self, dir: PathBuf) {
        if let Ok(mut slot) = self.config_dir.write() {
            *slot = Some(dir.clone());
        }
        self.set_config_store(Arc::new(ConfigStore::new(dir.clone())));
        self.set_settings_store(Arc::new(SettingsStore::new(dir)));
    }

    pub fn config_dir(&self) -> Option<PathBuf> {
        self.config_dir.read().ok().and_then(|slot| slot.clone())
    }

    pub fn set_log_state(&self, log_dir: Option<PathBuf>, active: bool) {
        if let Ok(mut slot) = self.log_dir.write() {
            *slot = log_dir;
        }
        self.file_logging_active.store(active, Ordering::SeqCst);
    }

    pub fn log_dir(&self) -> Option<PathBuf> {
        self.log_dir.read().ok().and_then(|slot| slot.clone())
    }

    pub fn is_file_logging_active(&self) -> bool {
        self.file_logging_active.load(Ordering::SeqCst)
    }

    pub fn open_repo_count(&self) -> usize {
        self.repos
            .read()
            .map(|repos| repos.values().filter(|ctx| !ctx.is_closed()).count())
            .unwrap_or(0)
    }

    /// Prevent new tabs or Git writes between the final check and installer launch.
    pub fn install_while_idle<T>(
        &self,
        install: impl FnOnce() -> T,
    ) -> std::result::Result<T, SerializableError> {
        self.check_exit()?;
        let repos = self.repos.read().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        let _leases = repos
            .values()
            .map(|ctx| ctx.try_write_owned())
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(install())
    }

    /// Detects Git honoring `custom_path` (if configured) and updates the active executable
    /// in `AppState` whenever a supported Git binary is found.
    pub async fn apply_configured_git_path(
        &self,
        custom_path: Option<&str>,
    ) -> Result<tine_git::types::GitEnvironment> {
        let custom_pb = custom_path
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        let env = tine_git::cli::detect_git(custom_pb.as_deref()).await?;
        if env.supported {
            self.set_git_executable(PathBuf::from(&env.executable));
        }
        Ok(env)
    }

    pub fn set_settings_store(&self, store: SharedSettingsStore) {
        if let Ok(mut slot) = self.settings_store.write() {
            *slot = Some(store);
        }
    }

    pub fn config_store(&self) -> Result<SharedConfigStore> {
        self.config_store
            .read()
            .ok()
            .and_then(|slot| slot.clone())
            .ok_or_else(|| GitError::Internal("repository configuration is not initialized".into()))
    }

    pub fn settings_store(&self) -> Result<SharedSettingsStore> {
        self.settings_store
            .read()
            .ok()
            .and_then(|slot| slot.clone())
            .ok_or_else(|| GitError::Internal("application settings are not initialized".into()))
    }

    pub fn set_initial_os_theme(&self, theme: String) {
        if let Ok(mut slot) = self.initial_os_theme.write() {
            *slot = Some(theme);
        }
    }

    pub fn initial_os_theme(&self) -> Option<String> {
        self.initial_os_theme
            .read()
            .ok()
            .and_then(|slot| slot.clone())
    }

    pub fn set_git_executable(&self, path: PathBuf) {
        if let Ok(mut guard) = self.git_executable.write() {
            *guard = path;
        }
        if let Ok(mut cache) = self.lfs_version_cache.lock() {
            *cache = None;
        }
    }

    pub fn cached_lfs_version(&self, git_exe: &Path) -> Option<tine_git::lfs::LfsVersionProbe> {
        self.lfs_version_cache.lock().ok().and_then(|slot| {
            slot.as_ref()
                .filter(|(exe, _)| exe == git_exe)
                .map(|(_, probe)| probe.clone())
        })
    }

    pub fn store_lfs_version(&self, git_exe: PathBuf, probe: tine_git::lfs::LfsVersionProbe) {
        if let Ok(mut slot) = self.lfs_version_cache.lock() {
            *slot = Some((git_exe, probe));
        }
    }

    fn get_or_create_lfs_storage_lock(
        &self,
        storage_dir: &Path,
    ) -> std::result::Result<Arc<tokio::sync::Mutex<()>>, SerializableError> {
        let mut map = self.lfs_storage_locks.lock().map_err(|_| {
            GitError::Internal("LFS storage lock map poisoned".into()).to_serializable()
        })?;
        Ok(Arc::clone(
            map.entry(storage_dir.to_path_buf())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
        ))
    }

    /// Acquires deadlock-free locks in global order:
    /// `common_write_lock` (optional) -> `lfs_storage_lock` (optional) -> `repo write_lock`.
    /// When `hold_repo_write` is false (used for read-only historical object cache fetches),
    /// only the shared LFS object storage lock is held so the working tree stays untouched.
    pub fn try_acquire_lfs_write_lease(
        self: &Arc<Self>,
        repo_id: &str,
        lfs_storage_dir: Option<&Path>,
        shared_config: bool,
        hold_repo_write: bool,
    ) -> std::result::Result<LfsWriteLease, SerializableError> {
        let _serial = self.open_lock.lock().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        let ctx = self
            .repos
            .read()
            .map_err(|_| {
                GitError::Internal("repository registry lock poisoned".into()).to_serializable()
            })?
            .get(repo_id)
            .cloned()
            .filter(|c| !c.is_closed())
            .ok_or_else(|| {
                GitError::InvalidInput {
                    message: format!("repository session not found: {repo_id}"),
                }
                .to_serializable()
            })?;

        let common_dir = shared_config.then(|| ctx.common_git_dir.clone());
        let common_guard = if let Some(ref dir) = common_dir {
            let arc = self.get_or_create_common_lock(dir)?;
            Some(arc.try_lock_owned().map_err(|_| {
                GitError::CommandFailed {
                    code: ErrorCode::LockBusy,
                    message: "Another shared repository configuration or worktree operation is running. Wait for it to finish or cancel it first.".into(),
                    command: String::new(),
                    exit_code: None,
                    stderr: String::new(),
                    retryable: true,
                }
                .to_serializable()
            })?)
        } else {
            None
        };

        let storage_key = lfs_storage_dir.map(canonical_or_raw);
        let storage_guard = if let Some(ref dir) = storage_key {
            let arc = self.get_or_create_lfs_storage_lock(dir)?;
            Some(arc.try_lock_owned().map_err(|_| {
                GitError::CommandFailed {
                    code: ErrorCode::LockBusy,
                    message: "Another Git LFS transfer or write is currently using the same LFS object store. Wait for it to finish or cancel it first.".into(),
                    command: String::new(),
                    exit_code: None,
                    stderr: String::new(),
                    retryable: true,
                }
                .to_serializable()
            })?)
        } else {
            None
        };

        let repo_guard = if hold_repo_write {
            Some(ctx.try_write_owned()?)
        } else {
            None
        };

        Ok(LfsWriteLease {
            state: Arc::clone(self),
            common_git_dir: common_dir,
            lfs_storage_dir: storage_key,
            common_guard,
            storage_guard,
            repo_guard,
        })
    }

    pub fn runner(&self) -> GitCommandRunner {
        let exe = self
            .git_executable
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| PathBuf::from("git"));
        GitCommandRunner::new(exe, self.log_store.clone())
    }

    pub fn log_store(&self) -> &Arc<CommandLogStore> {
        &self.log_store
    }

    fn open_repo_locked(&self, path: &Path) -> Result<OpenedRepo> {
        let handle = GixRepoHandle::discover(path)?;
        let canonical_git_dir = std::fs::canonicalize(handle.git_dir())
            .unwrap_or_else(|_| handle.git_dir().to_path_buf());

        // Reuse existing repo_id if this exact Git directory is already open.
        // Linked worktrees have distinct git directories and stay separate.
        if let Ok(guard) = self.repos.read()
            && let Some(existing) = guard
                .values()
                .find(|ctx| ctx.canonical_git_dir == canonical_git_dir)
        {
            let info = existing.handle.repo_info()?;
            let refs = existing.handle.list_refs()?;
            return Ok(OpenedRepo {
                repo_id: existing.repo_id.clone(),
                info,
                refs,
                lifecycle: existing.lifecycle(),
            });
        }

        let target_work_or_git =
            canonical_or_raw(handle.workdir().unwrap_or_else(|| handle.git_dir()));
        if let Ok(busy) = self.busy_paths.lock()
            && let Some((_, reservation)) = busy
                .iter()
                .find(|(reserved, _)| paths_overlap(&target_work_or_git, reserved))
        {
            return Err(GitError::CommandFailed {
                code: ErrorCode::LockBusy,
                message: format!(
                    "A {} operation is currently modifying this path. Wait for it to finish or cancel it before opening the repository.",
                    reservation.kind
                ),
                command: String::new(),
                exit_code: None,
                stderr: String::new(),
                retryable: true,
            });
        }

        let common_git_dir = tine_git::worktree::canonical_common_dir(&canonical_git_dir);
        let info = handle.repo_info()?;
        let refs = handle.list_refs()?;
        let repo_id = Uuid::new_v4().to_string();

        let ctx = Arc::new(RepoContext {
            repo_id: repo_id.clone(),
            canonical_git_dir,
            common_git_dir,
            handle,
            sync_task: Mutex::new(None),
            lifecycle: Mutex::new(RepoLifecycle::Suspended),
            closed: AtomicBool::new(false),
            rebase: Mutex::new(None),
            write_lock: Arc::new(tokio::sync::Mutex::new(())),
        });

        if let Ok(mut guard) = self.repos.write() {
            guard.insert(repo_id.clone(), ctx);
        }

        Ok(OpenedRepo {
            repo_id,
            info,
            refs,
            lifecycle: RepoLifecycle::Suspended,
        })
    }

    pub fn open_repo(&self, path: &Path) -> Result<OpenedRepo> {
        let _serial = self
            .open_lock
            .lock()
            .map_err(|_| GitError::Internal("repository registry lock poisoned".into()))?;
        self.open_repo_locked(path)
    }

    /// Acquires deadlock-free write locks across the parent repository and every open
    /// submodule tab overlapping `target_paths`, and reserves those paths against
    /// concurrent `open_repo` calls until the returned lease is dropped.
    pub fn try_acquire_submodule_write_lease(
        self: &Arc<Self>,
        parent_repo_id: &str,
        target_paths: &[PathBuf],
        reject_open_submodules: bool,
    ) -> std::result::Result<SubmoduleWriteLease, SerializableError> {
        let _serial = self.open_lock.lock().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        let canonical_targets: Vec<PathBuf> =
            target_paths.iter().map(|p| canonical_or_raw(p)).collect();

        // Reject if any target overlaps an already-active submodule or worktree operation.
        {
            let busy = self.busy_paths.lock().map_err(|_| {
                GitError::Internal("repository path lock poisoned".into()).to_serializable()
            })?;
            for target in &canonical_targets {
                if let Some((_, reservation)) = busy
                    .iter()
                    .find(|(existing, _)| paths_overlap(target, existing))
                {
                    return Err(GitError::CommandFailed {
                        code: ErrorCode::LockBusy,
                        message: format!(
                            "Another {} operation is already modifying this path. Wait for it to finish or cancel it first.",
                            reservation.kind
                        ),
                        command: String::new(),
                        exit_code: None,
                        stderr: String::new(),
                        retryable: true,
                    }
                    .to_serializable());
                }
            }
        }

        let repos = self.repos.read().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        let parent_ctx = repos
            .get(parent_repo_id)
            .cloned()
            .filter(|ctx| !ctx.is_closed())
            .ok_or_else(|| {
                GitError::InvalidInput {
                    message: format!("repository session not found: {parent_repo_id}"),
                }
                .to_serializable()
            })?;

        let mut affected: Vec<Arc<RepoContext>> = vec![Arc::clone(&parent_ctx)];
        for ctx in repos.values() {
            if ctx.repo_id == parent_repo_id || ctx.is_closed() {
                continue;
            }
            let ctx_path = canonical_or_raw(&ctx.repo_path());
            let overlaps = canonical_targets
                .iter()
                .any(|target| paths_overlap(&ctx_path, target));
            if overlaps {
                if reject_open_submodules {
                    return Err(GitError::InvalidInput {
                        message: format!(
                            "Close the open tab for '{}' before removing this submodule.",
                            ctx.repo_path().display()
                        ),
                    }
                    .to_serializable());
                }
                affected.push(Arc::clone(ctx));
            }
        }
        drop(repos);

        // Acquire write locks in deterministic repo_id order to guarantee deadlock freedom.
        affected.sort_by(|a, b| a.repo_id.cmp(&b.repo_id));
        affected.dedup_by(|a, b| a.repo_id == b.repo_id);

        let mut guards = Vec::with_capacity(affected.len());
        for ctx in &affected {
            let guard = ctx.write_lock.clone().try_lock_owned().map_err(|_| {
                GitError::CommandFailed {
                    code: ErrorCode::LockBusy,
                    message: format!(
                        "A Git operation is currently running in '{}'. Wait for it to finish or cancel it first.",
                        ctx.repo_path().display()
                    ),
                    command: String::new(),
                    exit_code: None,
                    stderr: String::new(),
                    retryable: true,
                }
                .to_serializable()
            })?;
            if ctx.is_closed() {
                return Err(GitError::InvalidInput {
                    message: "Repository tab is closed.".into(),
                }
                .to_serializable());
            }
            guards.push(guard);
        }

        let mut busy = self.busy_paths.lock().map_err(|_| {
            GitError::Internal("repository path lock poisoned".into()).to_serializable()
        })?;
        for target in &canonical_targets {
            busy.insert(target.clone(), PathReservation { kind: "submodule" });
        }
        drop(busy);

        Ok(SubmoduleWriteLease {
            state: Arc::clone(self),
            locked_paths: canonical_targets,
            _guards: guards,
        })
    }

    fn get_or_create_common_lock(
        &self,
        common_dir: &Path,
    ) -> std::result::Result<Arc<tokio::sync::Mutex<()>>, SerializableError> {
        let mut map = self.common_write_locks.lock().map_err(|_| {
            GitError::Internal("shared repository lock map poisoned".into()).to_serializable()
        })?;
        Ok(Arc::clone(
            map.entry(common_dir.to_path_buf())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
        ))
    }

    /// Acquires deadlock-free locks across all open tabs sharing `repo_id`'s Git common
    /// directory (and any open tab overlapping `reserved_paths`), reserving `reserved_paths`
    /// against concurrent `open_repo` and conflicting submodule/worktree writes.
    pub fn try_acquire_worktree_lease(
        self: &Arc<Self>,
        repo_id: &str,
        reserved_paths: &[PathBuf],
        reject_open_paths: &[PathBuf],
    ) -> std::result::Result<WorktreeWriteLease, SerializableError> {
        let _serial = self.open_lock.lock().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        let canonical_reserved: Vec<PathBuf> =
            reserved_paths.iter().map(|p| canonical_or_raw(p)).collect();
        let canonical_reject: Vec<PathBuf> = reject_open_paths
            .iter()
            .map(|p| canonical_or_raw(p))
            .collect();

        {
            let busy = self.busy_paths.lock().map_err(|_| {
                GitError::Internal("repository path lock poisoned".into()).to_serializable()
            })?;
            for target in &canonical_reserved {
                if let Some((_, reservation)) = busy
                    .iter()
                    .find(|(existing, _)| paths_overlap(target, existing))
                {
                    return Err(GitError::CommandFailed {
                        code: ErrorCode::LockBusy,
                        message: format!(
                            "Another {} operation is already using '{}'. Wait for it to finish or cancel it first.",
                            reservation.kind,
                            target.display()
                        ),
                        command: String::new(),
                        exit_code: None,
                        stderr: String::new(),
                        retryable: true,
                    }
                    .to_serializable());
                }
            }
        }

        let repos = self.repos.read().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        let caller = repos
            .get(repo_id)
            .cloned()
            .filter(|ctx| !ctx.is_closed())
            .ok_or_else(|| {
                GitError::InvalidInput {
                    message: format!("repository session not found: {repo_id}"),
                }
                .to_serializable()
            })?;
        let common_dir = caller.common_git_dir.clone();

        let mut affected: Vec<Arc<RepoContext>> = Vec::new();
        for ctx in repos.values() {
            if ctx.is_closed() {
                continue;
            }
            let ctx_path = canonical_or_raw(&ctx.repo_path());
            let overlaps_reject = canonical_reject
                .iter()
                .any(|target| paths_overlap(&ctx_path, target));
            if overlaps_reject {
                return Err(GitError::InvalidInput {
                    message: format!(
                        "Close the open tab for '{}' before performing this worktree operation.",
                        ctx.repo_path().display()
                    ),
                }
                .to_serializable());
            }
            let same_common =
                tine_git::worktree::paths_equal_platform(&ctx.common_git_dir, &common_dir);
            let overlaps_reserved = canonical_reserved
                .iter()
                .any(|target| paths_overlap(&ctx_path, target));
            if ctx.repo_id == repo_id || same_common || overlaps_reserved {
                affected.push(Arc::clone(ctx));
            }
        }
        drop(repos);

        let common_arc = self.get_or_create_common_lock(&common_dir)?;
        let common_guard = common_arc.try_lock_owned().map_err(|_| {
            GitError::CommandFailed {
                code: ErrorCode::LockBusy,
                message: "Another shared repository or worktree operation is running. Wait for it to finish or cancel it first.".into(),
                command: String::new(),
                exit_code: None,
                stderr: String::new(),
                retryable: true,
            }
            .to_serializable()
        })?;

        affected.sort_by(|a, b| a.repo_id.cmp(&b.repo_id));
        affected.dedup_by(|a, b| a.repo_id == b.repo_id);

        let mut repo_guards = Vec::with_capacity(affected.len());
        for ctx in &affected {
            let guard = ctx.write_lock.clone().try_lock_owned().map_err(|_| {
                GitError::CommandFailed {
                    code: ErrorCode::LockBusy,
                    message: format!(
                        "A Git operation is currently running in '{}'. Wait for it to finish or cancel it first.",
                        ctx.repo_path().display()
                    ),
                    command: String::new(),
                    exit_code: None,
                    stderr: String::new(),
                    retryable: true,
                }
                .to_serializable()
            })?;
            if ctx.is_closed() {
                return Err(GitError::InvalidInput {
                    message: "Repository tab is closed.".into(),
                }
                .to_serializable());
            }
            repo_guards.push(guard);
        }

        let mut busy = self.busy_paths.lock().map_err(|_| {
            GitError::Internal("repository path lock poisoned".into()).to_serializable()
        })?;
        for target in &canonical_reserved {
            busy.insert(target.clone(), PathReservation { kind: "worktree" });
        }
        drop(busy);

        Ok(WorktreeWriteLease {
            state: Arc::clone(self),
            reserved_paths: canonical_reserved,
            common_git_dir: Some(common_dir),
            common_guard: Some(common_guard),
            repo_guards,
        })
    }

    /// Acquires the shared common-directory write lock plus the caller's own write lock
    /// (for shared-ref mutations like `apply_ref_action`). Does not block independent commits
    /// in other linked worktrees.
    pub fn try_acquire_common_ref_write_lease(
        self: &Arc<Self>,
        repo_id: &str,
    ) -> std::result::Result<WorktreeWriteLease, SerializableError> {
        let _serial = self.open_lock.lock().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        let ctx = self
            .repos
            .read()
            .map_err(|_| {
                GitError::Internal("repository registry lock poisoned".into()).to_serializable()
            })?
            .get(repo_id)
            .cloned()
            .filter(|c| !c.is_closed())
            .ok_or_else(|| {
                GitError::InvalidInput {
                    message: format!("repository session not found: {repo_id}"),
                }
                .to_serializable()
            })?;
        let common_dir = ctx.common_git_dir.clone();
        let common_arc = self.get_or_create_common_lock(&common_dir)?;
        let common_guard = common_arc.try_lock_owned().map_err(|_| {
            GitError::CommandFailed {
                code: ErrorCode::LockBusy,
                message: "A worktree or shared branch operation is running in this repository. Wait for it to finish or cancel it first.".into(),
                command: String::new(),
                exit_code: None,
                stderr: String::new(),
                retryable: true,
            }
            .to_serializable()
        })?;
        let repo_guard = ctx.try_write_owned()?;
        Ok(WorktreeWriteLease {
            state: Arc::clone(self),
            reserved_paths: Vec::new(),
            common_git_dir: Some(common_dir),
            common_guard: Some(common_guard),
            repo_guards: vec![repo_guard],
        })
    }

    /// Returns all currently open (active or suspended) repository paths.
    pub fn open_repo_paths(&self) -> Vec<PathBuf> {
        self.repos
            .read()
            .ok()
            .map(|repos| {
                repos
                    .values()
                    .filter(|ctx| !ctx.is_closed())
                    .map(|ctx| canonical_or_raw(&ctx.repo_path()))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Returns true if `path` matches or overlaps any currently open (active or suspended) tab.
    pub fn is_path_open_or_overlapping(&self, path: &Path) -> bool {
        let target = canonical_or_raw(path);
        self.repos.read().ok().is_some_and(|repos| {
            repos
                .values()
                .filter(|ctx| !ctx.is_closed())
                .any(|ctx| paths_overlap(&canonical_or_raw(&ctx.repo_path()), &target))
        })
    }

    /// Cancels a registered task only when it belongs to `repo_id`.
    pub fn cancel_task_for_repo(&self, repo_id: &str, task_id: &str) -> bool {
        if let Ok(tasks) = self.cancel_tasks.lock()
            && let Some(entry) = tasks.get(task_id)
            && entry.repo_id.as_deref() == Some(repo_id)
        {
            return entry.tx.send(true).is_ok();
        }
        false
    }

    pub fn lifecycle_of(&self, repo_id: &str) -> Option<RepoLifecycle> {
        self.repos
            .read()
            .ok()
            .and_then(|guard| guard.get(repo_id).map(|ctx| ctx.lifecycle()))
    }

    /// Mark the requested repository Active and suspend all other open repositories.
    /// Suspension stops only read resources: active Git writes and pending editor flows
    /// keep their per-repository write lock and continue in the background.
    pub fn set_active_repo(&self, active_repo_id: Option<&str>) -> Result<()> {
        let repos: Vec<Arc<RepoContext>> = self
            .repos
            .read()
            .map_err(|_| GitError::Internal("repository registry lock poisoned".into()))?
            .values()
            .cloned()
            .collect();
        if let Some(active_id) = active_repo_id
            && !repos.iter().any(|ctx| ctx.repo_id == active_id)
        {
            return Err(GitError::InvalidInput {
                message: format!("repository session not found: {active_id}"),
            });
        }
        let mut newly_suspended = Vec::new();
        for ctx in repos {
            if Some(ctx.repo_id.as_str()) == active_repo_id {
                ctx.set_lifecycle(RepoLifecycle::Active);
            } else {
                let was_active = ctx.lifecycle() != RepoLifecycle::Suspended;
                ctx.set_lifecycle(RepoLifecycle::Suspended);
                if was_active {
                    newly_suspended.push(ctx.repo_id.clone());
                }
            }
        }
        for repo_id in newly_suspended {
            self.release_suspended_resources(&repo_id);
        }
        Ok(())
    }

    /// Release read-only background resources for a suspended repository.
    /// Never aborts a running Git write or a pending rebase editor session.
    pub fn release_suspended_resources(&self, repo_id: &str) {
        self.cancel_repo_tasks(repo_id);
        self.drop_graph_sessions_for_repo(repo_id);
        self.shutdown_history_sessions_for_repo(repo_id);
    }

    pub fn shutdown_rebases(&self) {
        let repos: Vec<Arc<RepoContext>> = self
            .repos
            .read()
            .map(|guard| guard.values().cloned().collect())
            .unwrap_or_default();
        let sessions: Vec<_> = repos
            .iter()
            .filter_map(|ctx| ctx.rebase_runtime())
            .collect();
        for runtime in &sessions {
            runtime.session.request_shutdown();
        }
        // Give pending editor helpers a chance to exit before Tauri tears down Tokio.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while sessions.iter().any(|rt| !rt.session.is_finished())
            && std::time::Instant::now() < deadline
        {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    pub fn shutdown_history_sessions(&self) {
        if let Ok(mut sessions) = self.history_sessions.lock() {
            for (_, entry) in sessions.drain() {
                entry.session.shutdown();
            }
        }
        if let Ok(mut order) = self.history_order.lock() {
            order.clear();
        }
    }

    pub fn get_repo(&self, repo_id: &str) -> Result<Arc<RepoContext>> {
        self.repos
            .read()
            .ok()
            .and_then(|g| g.get(repo_id).cloned())
            .filter(|ctx| !ctx.is_closed())
            .ok_or_else(|| GitError::InvalidInput {
                message: format!("repository session not found: {repo_id}"),
            })
    }

    fn drop_graph_sessions_for_repo(&self, repo_id: &str) {
        if let (Ok(mut sessions), Ok(mut order)) = (self.sessions.lock(), self.session_order.lock())
        {
            let removed: Vec<String> = sessions
                .iter()
                .filter(|(_, entry)| entry.repo_id == repo_id)
                .map(|(id, _)| id.clone())
                .collect();
            for id in removed {
                sessions.remove(&id);
            }
            order.retain(|id| sessions.contains_key(id));
        }
    }

    fn shutdown_history_sessions_for_repo(&self, repo_id: &str) {
        if let (Ok(mut sessions), Ok(mut order)) =
            (self.history_sessions.lock(), self.history_order.lock())
        {
            let removed: Vec<String> = sessions
                .iter()
                .filter(|(_, entry)| entry.repo_id == repo_id)
                .map(|(id, _)| id.clone())
                .collect();
            for id in removed {
                if let Some(entry) = sessions.remove(&id) {
                    entry.session.shutdown();
                }
            }
            order.retain(|id| sessions.contains_key(id));
        }
    }

    /// Close and unregister a repository. Refuses to close while a Git write task is
    /// in progress so the UI can keep the tab and let the operation finish or be cancelled.
    pub fn close_repo(&self, repo_id: &str) -> std::result::Result<(), SerializableError> {
        self.close_repos(&[repo_id.to_owned()])
    }

    // Reserve every write lock before removing any tab. No blocking lock
    // acquisition on a repo while the registry is held.
    pub fn close_repos(&self, repo_ids: &[String]) -> std::result::Result<(), SerializableError> {
        let mut repos = self.repos.write().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        let mut guards = Vec::new();
        for ctx in repos.values().filter(|ctx| repo_ids.contains(&ctx.repo_id)) {
            let guard = ctx.write_lock.clone().try_lock_owned().map_err(|_| {
                GitError::CommandFailed {
                    code: ErrorCode::LockBusy,
                    message: format!("Cannot close {} while a Git operation is in progress. Wait for it to finish or cancel it first.", ctx.repo_path().display()),
                    command: String::new(),
                    exit_code: None,
                    stderr: String::new(),
                    retryable: true,
                }.to_serializable()
            })?;
            guards.push(guard);
        }
        let removed: Vec<_> = repo_ids.iter().filter_map(|id| repos.remove(id)).collect();
        for ctx in &removed {
            ctx.mark_closed();
        }
        drop(repos);
        drop(guards);
        for ctx in removed {
            if let Ok(mut task) = ctx.sync_task.lock() {
                task.take();
            }
            if let Some(runtime) = ctx.rebase_runtime() {
                runtime.session.request_shutdown();
                runtime.release_guard();
                ctx.clear_rebase_runtime(&runtime.session_id);
            }
            self.release_suspended_resources(&ctx.repo_id);
        }
        Ok(())
    }

    pub fn check_exit(&self) -> std::result::Result<(), SerializableError> {
        let repos = self.repos.read().map_err(|_| {
            GitError::Internal("repository registry lock poisoned".into()).to_serializable()
        })?;
        if let Some(ctx) = repos.values().find(|ctx| ctx.has_active_git_task()) {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Finish or cancel the Git operation in {} before quitting Tine.",
                    ctx.repo_path().display()
                ),
            }
            .to_serializable());
        }
        Ok(())
    }

    pub fn create_graph_session(
        &self,
        repo_id: &str,
        query: GraphQuery,
    ) -> Result<Arc<GraphWalkSession>> {
        let repos = self
            .repos
            .read()
            .map_err(|_| GitError::Internal("repository registry lock poisoned".into()))?;
        let Some(ctx) = repos.get(repo_id).cloned().filter(|ctx| !ctx.is_closed()) else {
            return Err(GitError::InvalidInput {
                message: format!("repository session not found: {repo_id}"),
            });
        };
        let session_id = Uuid::new_v4().to_string();
        let session = Arc::new(ctx.handle.start_graph_session(session_id.clone(), query));

        if let (Ok(mut sessions), Ok(mut order)) = (self.sessions.lock(), self.session_order.lock())
        {
            // A repository has only one visible graph query at a time. Replace
            // older sessions from the same repo (filter/search/StrictMode remount)
            // instead of letting idle walker threads accumulate.
            let previous: Vec<String> = sessions
                .iter()
                .filter(|(_, entry)| entry.repo_id == repo_id)
                .map(|(id, _)| id.clone())
                .collect();
            for id in previous {
                sessions.remove(&id);
            }
            order.retain(|id| sessions.contains_key(id));
            while order.len() >= MAX_ACTIVE_GRAPH_SESSIONS {
                if let Some(evicted) = order.pop_front() {
                    sessions.remove(&evicted);
                }
            }
            sessions.insert(
                session_id.clone(),
                SessionEntry {
                    repo_id: repo_id.to_string(),
                    session: session.clone(),
                },
            );
            order.push_back(session_id);
        }
        // Keep the read lock until registration finishes so close_repo cannot miss the session.
        drop(repos);
        Ok(session)
    }

    pub fn register_history_session(&self, repo_id: &str, session: Arc<FileHistorySession>) {
        let session_id = session.session_id().to_string();
        let repos = match self.repos.read() {
            Ok(guard) => guard,
            Err(_) => {
                session.shutdown();
                return;
            }
        };
        if !repos.get(repo_id).is_some_and(|ctx| !ctx.is_closed()) {
            drop(repos);
            session.shutdown();
            return;
        }
        if let (Ok(mut sessions), Ok(mut order)) =
            (self.history_sessions.lock(), self.history_order.lock())
        {
            while order.len() >= MAX_ACTIVE_HISTORY_SESSIONS {
                if let Some(evicted) = order.pop_front()
                    && let Some(entry) = sessions.remove(&evicted)
                {
                    entry.session.shutdown();
                }
            }
            sessions.insert(
                session_id.clone(),
                HistorySessionEntry {
                    repo_id: repo_id.to_string(),
                    session,
                },
            );
            order.push_back(session_id);
        }
        drop(repos);
    }

    pub fn get_history_session(
        &self,
        repo_id: &str,
        session_id: &str,
    ) -> Result<Arc<FileHistorySession>> {
        self.history_sessions
            .lock()
            .ok()
            .and_then(|sessions| {
                sessions
                    .get(session_id)
                    .filter(|entry| entry.repo_id == repo_id)
                    .map(|entry| entry.session.clone())
            })
            .ok_or_else(|| GitError::InvalidInput {
                message: format!("file history session expired or not found: {session_id}"),
            })
    }

    pub fn close_history_session(&self, repo_id: &str, session_id: &str) -> Result<()> {
        let removed = self.history_sessions.lock().ok().and_then(|mut sessions| {
            let matches_repo = sessions
                .get(session_id)
                .is_some_and(|entry| entry.repo_id == repo_id);
            if matches_repo {
                sessions.remove(session_id)
            } else {
                None
            }
        });
        if let Some(entry) = removed {
            entry.session.shutdown();
            if let Ok(mut order) = self.history_order.lock() {
                order.retain(|id| id != session_id);
            }
            Ok(())
        } else if self
            .history_sessions
            .lock()
            .ok()
            .is_some_and(|sessions| sessions.contains_key(session_id))
        {
            Err(GitError::InvalidInput {
                message: "File history session belongs to another repository.".into(),
            })
        } else {
            Ok(())
        }
    }

    pub fn register_task(&self, task_id: &str) -> tokio::sync::watch::Receiver<bool> {
        self.register_task_for_repo(task_id, None)
    }

    pub fn register_task_for_repo(
        &self,
        task_id: &str,
        repo_id: Option<&str>,
    ) -> tokio::sync::watch::Receiver<bool> {
        let (tx, rx) = tokio::sync::watch::channel(false);
        if let Ok(mut tasks) = self.cancel_tasks.lock() {
            if tasks.len() >= 128 {
                tasks.retain(|_, entry| !entry.tx.is_closed());
            }
            if tasks.len() >= 128
                && let Some(key) = tasks.keys().next().cloned()
            {
                tasks.remove(&key);
            }
            tasks.insert(
                task_id.to_string(),
                CancelTaskEntry {
                    tx,
                    repo_id: repo_id.map(str::to_string),
                },
            );
        }
        rx
    }

    pub fn finish_task(&self, task_id: &str) {
        if let Ok(mut tasks) = self.cancel_tasks.lock() {
            tasks.remove(task_id);
        }
    }

    pub fn cancel_task(&self, task_id: &str) -> bool {
        if let Ok(tasks) = self.cancel_tasks.lock()
            && let Some(entry) = tasks.get(task_id)
        {
            return entry.tx.send(true).is_ok();
        }
        false
    }

    pub fn cancel_repo_tasks(&self, repo_id: &str) {
        if let Ok(tasks) = self.cancel_tasks.lock() {
            for entry in tasks.values() {
                if entry.repo_id.as_deref() == Some(repo_id) {
                    let _ = entry.tx.send(true);
                }
            }
        }
    }

    pub fn registered_task_count_for_repo(&self, repo_id: &str) -> usize {
        self.cancel_tasks
            .lock()
            .map(|tasks| {
                tasks
                    .values()
                    .filter(|entry| entry.repo_id.as_deref() == Some(repo_id))
                    .count()
            })
            .unwrap_or(0)
    }

    pub fn graph_session_count_for_repo(&self, repo_id: &str) -> usize {
        self.sessions
            .lock()
            .map(|sessions| {
                sessions
                    .values()
                    .filter(|entry| entry.repo_id == repo_id)
                    .count()
            })
            .unwrap_or(0)
    }

    pub fn history_session_count_for_repo(&self, repo_id: &str) -> usize {
        self.history_sessions
            .lock()
            .map(|sessions| {
                sessions
                    .values()
                    .filter(|entry| entry.repo_id == repo_id)
                    .count()
            })
            .unwrap_or(0)
    }

    pub fn get_graph_session(&self, session_id: &str) -> Result<Arc<GraphWalkSession>> {
        self.sessions
            .lock()
            .ok()
            .and_then(|g| g.get(session_id).map(|e| e.session.clone()))
            .ok_or_else(|| GitError::InvalidInput {
                message: format!("graph session expired or not found: {session_id}"),
            })
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use tine_git::history::FileHistoryRequest;
    use tine_git::types::GraphQuery;

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .current_dir(dir)
            .args(args)
            .env("LC_ALL", "C")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_AUTHOR_NAME", "Tester")
            .env("GIT_AUTHOR_EMAIL", "tester@example.com")
            .env("GIT_COMMITTER_NAME", "Tester")
            .env("GIT_COMMITTER_EMAIL", "tester@example.com")
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn init_repo(root: &Path, file: &str, content: &str) -> String {
        fs_create(root);
        git(root, &["init", "-b", "main"]);
        git(root, &["config", "user.name", "Tester"]);
        git(root, &["config", "user.email", "tester@example.com"]);
        std::fs::write(root.join(file), content).unwrap();
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "first"]);
        std::fs::write(root.join(file), format!("{content}two\n")).unwrap();
        git(root, &["commit", "-qam", "second"]);
        git(root, &["rev-parse", "HEAD"]).trim().to_string()
    }

    fn fs_create(root: &Path) {
        std::fs::create_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn closing_repo_cleans_history_sessions_and_tasks_cancel() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-b", "main"]);
        git(root, &["config", "user.name", "Tester"]);
        git(root, &["config", "user.email", "tester@example.com"]);
        std::fs::write(root.join("f.txt"), "one\n").unwrap();
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "first"]);
        std::fs::write(root.join("f.txt"), "one\ntwo\n").unwrap();
        git(root, &["commit", "-qam", "second"]);

        let state = AppState::new();
        let opened = state.open_repo(root).unwrap();
        assert_eq!(opened.lifecycle, RepoLifecycle::Suspended);
        let ctx = state.get_repo(&opened.repo_id).unwrap();
        let session = Arc::new(
            FileHistorySession::start(
                state.runner(),
                &ctx.handle,
                &ctx.repo_path(),
                &FileHistoryRequest {
                    start_oid: None,
                    path: "f.txt".into(),
                },
            )
            .await
            .unwrap(),
        );
        let session_id = session.session_id().to_string();
        let first = session.next_page(1, None).await.unwrap();
        assert_eq!(first.entries.len(), 1);
        state.register_history_session(&opened.repo_id, Arc::clone(&session));
        assert!(
            state
                .get_history_session(&opened.repo_id, &session_id)
                .is_ok()
        );
        assert!(
            state
                .get_history_session("other-repo", &session_id)
                .is_err()
        );

        let rx = state.register_task("task-1");
        assert!(!*rx.borrow());
        assert!(state.cancel_task("task-1"));
        assert!(*rx.borrow());
        state.finish_task("task-1");
        assert!(!state.cancel_task("task-1"));

        let rx_repo = state.register_task_for_repo("task-repo", Some(&opened.repo_id));
        assert_eq!(state.registered_task_count_for_repo(&opened.repo_id), 1);
        state.close_repo(&opened.repo_id).unwrap();
        assert!(*rx_repo.borrow());
        assert!(
            state
                .get_history_session(&opened.repo_id, &session_id)
                .is_err()
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(session.next_page(1, None).await.is_err());
        state.finish_task("task-repo");

        // Session belongs-to-repo check on close.
        let opened2 = state.open_repo(root).unwrap();
        let ctx2 = state.get_repo(&opened2.repo_id).unwrap();
        let session2 = Arc::new(
            FileHistorySession::start(
                state.runner(),
                &ctx2.handle,
                &ctx2.repo_path(),
                &FileHistoryRequest {
                    start_oid: None,
                    path: "f.txt".into(),
                },
            )
            .await
            .unwrap(),
        );
        let id2 = session2.session_id().to_string();
        state.register_history_session(&opened2.repo_id, Arc::clone(&session2));
        assert!(state.close_history_session("wrong-repo", &id2).is_err());
        assert!(state.get_history_session(&opened2.repo_id, &id2).is_ok());
        state.close_history_session(&opened2.repo_id, &id2).unwrap();
        assert!(state.get_history_session(&opened2.repo_id, &id2).is_err());
    }

    #[test]
    fn duplicate_and_alias_paths_resolve_to_one_repo_identity() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        init_repo(&root, "f.txt", "one\n");
        let state = AppState::new();
        let first = state.open_repo(&root).unwrap();
        let subdir = root.join("nested");
        std::fs::create_dir_all(&subdir).unwrap();
        let dot_alias = root.join(".");
        let absolute_alias = std::fs::canonicalize(&dot_alias).unwrap();
        let second = state.open_repo(&subdir).unwrap();
        let third = state.open_repo(&absolute_alias).unwrap();
        assert_eq!(first.repo_id, second.repo_id);
        assert_eq!(first.repo_id, third.repo_id);
        assert_eq!(state.repos.read().unwrap().len(), 1);

        let relative_dir = dir.path();
        let original = std::env::current_dir().unwrap();
        // Avoid changing process cwd while other tests run; use an explicit ./ path through gix when possible.
        let _ = (relative_dir, original);
    }

    #[test]
    fn same_name_repos_and_linked_worktrees_keep_distinct_ids() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("one").join("same");
        let b = dir.path().join("two").join("same");
        init_repo(&a, "file.txt", "a\n");
        init_repo(&b, "file.txt", "b\n");
        let worktree = dir.path().join("worktree-same");
        git(
            &a,
            &[
                "worktree",
                "add",
                "-b",
                "wt-branch",
                worktree.to_str().unwrap(),
            ],
        );

        let state = AppState::new();
        let open_a = state.open_repo(&a).unwrap();
        let open_b = state.open_repo(&b).unwrap();
        let open_wt = state.open_repo(&worktree).unwrap();
        assert_ne!(open_a.repo_id, open_b.repo_id);
        assert_ne!(open_a.repo_id, open_wt.repo_id);
        assert_ne!(open_b.repo_id, open_wt.repo_id);
        assert_eq!(open_a.info.name, "same");
        assert_eq!(open_b.info.name, "same");
        assert_ne!(open_a.info.git_dir, open_wt.info.git_dir);

        // Closing one repo must not affect the others or allow cross-repo ids.
        state.close_repo(&open_a.repo_id).unwrap();
        assert!(state.get_repo(&open_a.repo_id).is_err());
        assert!(state.get_repo(&open_b.repo_id).is_ok());
        assert!(state.get_repo(&open_wt.repo_id).is_ok());
        // Reopening a closed repo gets a new runtime id but same stable path identity.
        let reopen_a = state.open_repo(&a).unwrap();
        assert_ne!(reopen_a.repo_id, open_a.repo_id);
        assert_eq!(reopen_a.info.root_path, open_a.info.root_path);
    }

    #[test]
    fn paths_with_unicode_spaces_and_special_chars_open() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("项目 空格 [特殊] & 'quote'");
        init_repo(&root, "文件 名.txt", "hello\n");
        let state = AppState::new();
        let opened = state.open_repo(&root).unwrap();
        assert_eq!(opened.info.name, "项目 空格 [特殊] & 'quote'");
        assert!(opened.info.root_path.contains("项目 空格"));
        assert!(state.get_repo(&opened.repo_id).is_ok());
    }

    #[test]
    fn nonexistent_and_non_repo_paths_fail_without_registering() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("does-not-exist");
        let not_repo = dir.path().join("plain-dir");
        std::fs::create_dir_all(&not_repo).unwrap();
        let state = AppState::new();
        assert!(state.open_repo(&missing).is_err());
        assert!(state.open_repo(&not_repo).is_err());
        assert_eq!(state.repos.read().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn per_repo_write_locks_are_independent_and_close_rejects_active_write() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a");
        let b = dir.path().join("b");
        init_repo(&a, "f.txt", "a\n");
        init_repo(&b, "f.txt", "b\n");
        let state = AppState::new();
        let open_a = state.open_repo(&a).unwrap();
        let open_b = state.open_repo(&b).unwrap();
        let ctx_a = state.get_repo(&open_a.repo_id).unwrap();
        let ctx_b = state.get_repo(&open_b.repo_id).unwrap();
        let guard_a = ctx_a.try_write_owned().unwrap();
        assert!(ctx_a.try_write().is_err());
        // B's lock is independent even while A is writing.
        let guard_b = ctx_b.try_write().unwrap();
        drop(guard_b);

        assert!(state.check_exit().is_err());
        assert!(
            state
                .install_while_idle(|| panic!("busy installer"))
                .is_err()
        );
        let batch = [open_b.repo_id.clone(), open_a.repo_id.clone()];
        assert_eq!(
            state.close_repos(&batch).unwrap_err().code,
            ErrorCode::LockBusy
        );
        assert!(state.get_repo(&open_b.repo_id).is_ok());
        let close_err = state.close_repo(&open_a.repo_id).unwrap_err();
        assert_eq!(close_err.code, ErrorCode::LockBusy);
        assert!(state.get_repo(&open_a.repo_id).is_ok());
        assert!(state.close_repo(&open_b.repo_id).is_ok());
        assert!(ctx_b.try_write().is_err());
        assert!(ctx_b.try_write_owned().is_err());

        drop(guard_a);
        state.check_exit().unwrap();
        state
            .install_while_idle(|| assert!(ctx_a.try_write().is_err()))
            .unwrap();
        assert!(state.close_repo(&open_a.repo_id).is_ok());
        assert!(state.get_repo(&open_a.repo_id).is_err());
    }

    #[tokio::test]
    async fn suspend_cleans_only_read_sessions_and_keeps_active_work_session() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a");
        let b = dir.path().join("b");
        init_repo(&a, "f.txt", "a\n");
        init_repo(&b, "f.txt", "b\n");
        let state = AppState::new();
        let open_a = state.open_repo(&a).unwrap();
        let open_b = state.open_repo(&b).unwrap();
        state.set_active_repo(Some(&open_a.repo_id)).unwrap();
        assert_eq!(
            state.lifecycle_of(&open_a.repo_id),
            Some(RepoLifecycle::Active)
        );
        assert_eq!(
            state.lifecycle_of(&open_b.repo_id),
            Some(RepoLifecycle::Suspended)
        );

        let graph_a = state
            .create_graph_session(&open_a.repo_id, GraphQuery::default())
            .unwrap();
        let ctx_a = state.get_repo(&open_a.repo_id).unwrap();
        let history_a = Arc::new(
            FileHistorySession::start(
                state.runner(),
                &ctx_a.handle,
                &ctx_a.repo_path(),
                &FileHistoryRequest {
                    start_oid: None,
                    path: "f.txt".into(),
                },
            )
            .await
            .unwrap(),
        );
        state.register_history_session(&open_a.repo_id, Arc::clone(&history_a));
        let task_a = state.register_task_for_repo("read-a", Some(&open_a.repo_id));
        assert_eq!(state.graph_session_count_for_repo(&open_a.repo_id), 1);
        assert_eq!(state.history_session_count_for_repo(&open_a.repo_id), 1);

        // A background write lock held by A must survive suspension.
        let write_a = ctx_a.try_write_owned().unwrap();
        state.set_active_repo(Some(&open_b.repo_id)).unwrap();
        assert_eq!(
            state.lifecycle_of(&open_a.repo_id),
            Some(RepoLifecycle::Suspended)
        );
        assert_eq!(
            state.lifecycle_of(&open_b.repo_id),
            Some(RepoLifecycle::Active)
        );
        assert_eq!(state.graph_session_count_for_repo(&open_a.repo_id), 0);
        assert_eq!(state.history_session_count_for_repo(&open_a.repo_id), 0);
        assert!(*task_a.borrow());
        assert!(state.get_graph_session(graph_a.session_id()).is_err());

        // B remains independently writable while A is suspended with its write lock held.
        let ctx_b = state.get_repo(&open_b.repo_id).unwrap();
        let write_b = ctx_b.try_write_owned().unwrap();
        drop(write_b);

        // Closing suspended A is rejected while its write lock is held.
        assert!(state.close_repo(&open_a.repo_id).is_err());
        drop(write_a);
        assert!(state.close_repo(&open_a.repo_id).is_ok());
        assert!(state.close_repo(&open_b.repo_id).is_ok());
        assert!(state.repos.read().unwrap().is_empty());
    }

    #[test]
    fn closing_repo_keeps_paused_on_disk_git_operation_intact() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        fs_create(&root);
        git(&root, &["init", "-b", "main"]);
        git(&root, &["config", "user.name", "Tester"]);
        git(&root, &["config", "user.email", "tester@example.com"]);
        std::fs::write(root.join("conflict.txt"), "base\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-q", "-m", "base"]);
        git(&root, &["checkout", "-q", "-b", "side"]);
        std::fs::write(root.join("conflict.txt"), "side\n").unwrap();
        git(&root, &["commit", "-qam", "side"]);
        git(&root, &["checkout", "-q", "main"]);
        std::fs::write(root.join("conflict.txt"), "main\n").unwrap();
        git(&root, &["commit", "-qam", "main"]);
        let output = Command::new("git")
            .current_dir(&root)
            .args(["merge", "side"])
            .output()
            .unwrap();
        assert!(!output.status.success());
        let status_before = git(&root, &["status", "--porcelain=v2"]);
        let index_before = std::fs::read(root.join(".git/index")).unwrap();

        let state = AppState::new();
        let opened = state.open_repo(&root).unwrap();
        assert_eq!(opened.info.state, tine_git::types::RepoState::Merging);
        // Paused on-disk Git operations do not hold the Tine write lock and may be closed.
        state.close_repo(&opened.repo_id).unwrap();
        assert!(state.get_repo(&opened.repo_id).is_err());
        assert_eq!(git(&root, &["status", "--porcelain=v2"]), status_before);
        assert_eq!(
            std::fs::read(root.join(".git/index")).unwrap(),
            index_before
        );
        assert!(root.join(".git/MERGE_HEAD").exists());
        let reopened = state.open_repo(&root).unwrap();
        assert_eq!(reopened.info.state, tine_git::types::RepoState::Merging);
        assert_eq!(git(&root, &["status", "--porcelain=v2"]), status_before);
    }

    #[tokio::test]
    async fn closing_repo_drops_graph_sessions_and_blocks_stale_ids() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        init_repo(&root, "f.txt", "a\n");
        let state = AppState::new();
        let opened = state.open_repo(&root).unwrap();
        let session = state
            .create_graph_session(&opened.repo_id, GraphQuery::default())
            .unwrap();
        assert_eq!(state.graph_session_count_for_repo(&opened.repo_id), 1);
        let page = session.next_page(10).await.unwrap();
        assert_eq!(page.rows.len(), 2);
        // Replacing the query for the same repository drops the old session.
        let replacement = state
            .create_graph_session(
                &opened.repo_id,
                GraphQuery {
                    search: Some("seed".into()),
                    ..GraphQuery::default()
                },
            )
            .unwrap();
        assert_ne!(replacement.session_id(), session.session_id());
        assert!(state.get_graph_session(session.session_id()).is_err());
        assert_eq!(state.graph_session_count_for_repo(&opened.repo_id), 1);
        state.close_repo(&opened.repo_id).unwrap();
        assert_eq!(state.graph_session_count_for_repo(&opened.repo_id), 0);
        assert!(state.get_graph_session(replacement.session_id()).is_err());
        assert!(state.get_repo(&opened.repo_id).is_err());
        assert!(
            state
                .create_graph_session(&opened.repo_id, GraphQuery::default())
                .is_err()
        );
        // Reopening creates a fresh runtime id and can be closed again cleanly.
        let reopened = state.open_repo(&root).unwrap();
        assert_ne!(reopened.repo_id, opened.repo_id);
        assert!(
            state
                .create_graph_session(&reopened.repo_id, GraphQuery::default())
                .is_ok()
        );
        state.close_repo(&reopened.repo_id).unwrap();
        assert_eq!(state.graph_session_count_for_repo(&reopened.repo_id), 0);
    }

    #[tokio::test]
    async fn closing_repo_during_slow_history_registration_leaves_no_orphan_session() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        init_repo(&root, "f.txt", "a\n");
        let state = Arc::new(AppState::new());
        let opened = state.open_repo(&root).unwrap();
        let ctx = state.get_repo(&opened.repo_id).unwrap();
        let session = Arc::new(
            FileHistorySession::start(
                state.runner(),
                &ctx.handle,
                &ctx.repo_path(),
                &FileHistoryRequest {
                    start_oid: None,
                    path: "f.txt".into(),
                },
            )
            .await
            .unwrap(),
        );
        let state_clone = Arc::clone(&state);
        let repo_id = opened.repo_id.clone();
        state_clone.close_repo(&repo_id).unwrap();
        state.register_history_session(&repo_id, session);
        assert_eq!(state.history_session_count_for_repo(&repo_id), 0);
        assert!(state.repos.read().unwrap().get(&repo_id).is_none());
    }

    #[test]
    fn linked_worktree_keeps_distinct_proxy_config_key() {
        let dir = tempfile::tempdir().unwrap();
        let main_repo = dir.path().join("main");
        let wt_repo = dir.path().join("wt-feature");
        init_repo(&main_repo, "f.txt", "a\n");
        let status = std::process::Command::new("git")
            .current_dir(&main_repo)
            .args(["worktree", "add", "-b", "feature"])
            .arg(&wt_repo)
            .status()
            .unwrap();
        assert!(status.success());

        let state = AppState::with_config_dir(dir.path().join("cfg"));
        let store = state.config_store().unwrap();
        store.load(&[], 1).unwrap();
        let opened_main = state.open_repo(&main_repo).unwrap();
        let opened_wt = state.open_repo(&wt_repo).unwrap();
        assert_ne!(opened_main.repo_id, opened_wt.repo_id);

        let key_main = state.get_repo(&opened_main.repo_id).unwrap().config_key();
        let key_wt = state.get_repo(&opened_wt.repo_id).unwrap().config_key();
        assert_ne!(key_main, key_wt);

        store
            .update_repo_proxy(
                &key_main,
                &tine_git::cli::proxy::ProxyConfig::custom("http://127.0.0.1:7890"),
            )
            .unwrap();
        store
            .update_repo_proxy(&key_wt, &tine_git::cli::proxy::ProxyConfig::disabled())
            .unwrap();
        assert_eq!(
            store.repo_proxy_state(&key_main, "main").unwrap().proxy,
            tine_git::cli::proxy::ProxyConfig::custom("http://127.0.0.1:7890")
        );
        assert_eq!(
            store.repo_proxy_state(&key_wt, "wt-feature").unwrap().proxy,
            tine_git::cli::proxy::ProxyConfig::disabled()
        );
    }

    #[test]
    fn submodule_write_lease_locks_parent_and_open_submodule_and_guards_open_close() {
        let dir = tempfile::tempdir().unwrap();
        let parent_repo = dir.path().join("parent");
        let sub_repo = parent_repo.join("libs/sub");
        let unrelated_repo = dir.path().join("other");
        init_repo(&parent_repo, "p.txt", "p\n");
        init_repo(&sub_repo, "s.txt", "s\n");
        init_repo(&unrelated_repo, "o.txt", "o\n");

        let state = Arc::new(AppState::with_config_dir(dir.path().join("cfg")));
        let opened_parent = state.open_repo(&parent_repo).unwrap();
        let opened_sub = state.open_repo(&sub_repo).unwrap();

        // Removing a submodule whose tab is open must be rejected.
        assert!(
            state
                .try_acquire_submodule_write_lease(
                    &opened_parent.repo_id,
                    std::slice::from_ref(&sub_repo),
                    true,
                )
                .is_err()
        );

        // Updating holds BOTH parent and open submodule write locks atomically.
        let lease = state
            .try_acquire_submodule_write_lease(
                &opened_parent.repo_id,
                std::slice::from_ref(&sub_repo),
                false,
            )
            .unwrap();
        assert!(
            state
                .get_repo(&opened_parent.repo_id)
                .unwrap()
                .try_write()
                .is_err()
        );
        assert!(
            state
                .get_repo(&opened_sub.repo_id)
                .unwrap()
                .try_write()
                .is_err()
        );
        assert!(state.close_repo(&opened_parent.repo_id).is_err());
        assert!(state.close_repo(&opened_sub.repo_id).is_err());

        // Unrelated repositories remain completely unaffected.
        let opened_other = state.open_repo(&unrelated_repo).unwrap();
        assert!(
            state
                .get_repo(&opened_other.repo_id)
                .unwrap()
                .try_write()
                .is_ok()
        );

        // Dropping the lease releases both locks and allows closing and re-opening.
        drop(lease);
        assert!(
            state
                .get_repo(&opened_sub.repo_id)
                .unwrap()
                .try_write()
                .is_ok()
        );
        state.close_repo(&opened_sub.repo_id).unwrap();

        // A lease covering a closed submodule path blocks opening a new tab for it until finished.
        let lease2 = state
            .try_acquire_submodule_write_lease(
                &opened_parent.repo_id,
                std::slice::from_ref(&sub_repo),
                false,
            )
            .unwrap();
        assert!(state.open_repo(&sub_repo).is_err());
        drop(lease2);
        assert!(state.open_repo(&sub_repo).is_ok());
    }

    #[test]
    fn worktree_write_lease_coordinates_shared_common_dir_and_path_reservations() {
        let dir = tempfile::tempdir().unwrap();
        let main_repo = dir.path().join("main");
        let wt_a = dir.path().join("wt-a");
        let wt_b = dir.path().join("wt-b");
        let unrelated = dir.path().join("unrelated");
        init_repo(&main_repo, "m.txt", "m\n");
        init_repo(&unrelated, "u.txt", "u\n");
        git(
            &main_repo,
            &["worktree", "add", "-b", "branch-a", wt_a.to_str().unwrap()],
        );
        git(
            &main_repo,
            &["worktree", "add", "-b", "branch-b", wt_b.to_str().unwrap()],
        );

        let state = Arc::new(AppState::with_config_dir(dir.path().join("cfg")));
        let open_main = state.open_repo(&main_repo).unwrap();
        let open_wt_a = state.open_repo(&wt_a).unwrap();
        let open_other = state.open_repo(&unrelated).unwrap();

        assert_ne!(open_main.repo_id, open_wt_a.repo_id);
        assert_eq!(open_main.info.common_dir, open_wt_a.info.common_dir);
        assert_ne!(open_main.info.common_dir, open_other.info.common_dir);

        // Moving/removing an open (even suspended!) worktree tab is rejected.
        state.set_active_repo(Some(&open_main.repo_id)).unwrap();
        assert_eq!(
            state.lifecycle_of(&open_wt_a.repo_id),
            Some(RepoLifecycle::Suspended)
        );
        assert!(
            state
                .try_acquire_worktree_lease(
                    &open_main.repo_id,
                    std::slice::from_ref(&wt_a),
                    std::slice::from_ref(&wt_a),
                )
                .is_err()
        );

        // Worktree lease on main locks sibling worktrees sharing common_git_dir and reserves closed wt_b.
        let lease = state
            .try_acquire_worktree_lease(
                &open_main.repo_id,
                std::slice::from_ref(&wt_b),
                std::slice::from_ref(&wt_b),
            )
            .unwrap();
        assert_eq!(
            state
                .try_acquire_worktree_lease(&open_wt_a.repo_id, &[], &[])
                .err()
                .map(|e| e.code),
            Some(ErrorCode::LockBusy)
        );
        assert_eq!(
            state
                .try_acquire_common_ref_write_lease(&open_wt_a.repo_id)
                .err()
                .map(|e| e.code),
            Some(ErrorCode::LockBusy)
        );
        assert!(
            state
                .get_repo(&open_wt_a.repo_id)
                .unwrap()
                .try_write()
                .is_err()
        );
        // Concurrent open_repo on reserved wt_b is blocked.
        assert_eq!(
            state.open_repo(&wt_b).unwrap_err().to_serializable().code,
            ErrorCode::LockBusy
        );
        // Submodule lease cannot overlap reserved wt_b path either.
        assert_eq!(
            state
                .try_acquire_submodule_write_lease(
                    &open_main.repo_id,
                    std::slice::from_ref(&wt_b),
                    false,
                )
                .err()
                .map(|e| e.code),
            Some(ErrorCode::LockBusy)
        );
        // Closing sibling tab while lease is held is rejected.
        assert_eq!(
            state.close_repo(&open_wt_a.repo_id).unwrap_err().code,
            ErrorCode::LockBusy
        );
        // Unrelated repo remains fully parallel.
        let other_lease = state
            .try_acquire_worktree_lease(&open_other.repo_id, &[], &[])
            .unwrap();
        drop(other_lease);

        // Unwinding/dropping lease releases locks, reservations, and idle common_write_locks entry.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = lease;
            panic!("simulated panic");
        }));
        assert!(state.common_write_locks.lock().unwrap().is_empty());
        assert!(state.busy_paths.lock().unwrap().is_empty());

        // Common ref write lease on main does NOT block independent commit writes on sibling wt_a.
        let ref_lease = state
            .try_acquire_common_ref_write_lease(&open_main.repo_id)
            .unwrap();
        assert_eq!(
            state
                .try_acquire_common_ref_write_lease(&open_wt_a.repo_id)
                .err()
                .map(|e| e.code),
            Some(ErrorCode::LockBusy)
        );
        let wt_a_ctx = state.get_repo(&open_wt_a.repo_id).unwrap();
        let wt_a_commit_guard = wt_a_ctx.try_write().unwrap();
        drop(wt_a_commit_guard);
        drop(wt_a_ctx);
        drop(ref_lease);

        // wt_b is now openable again.
        assert!(state.open_repo(&wt_b).is_ok());
    }

    #[test]
    fn lfs_write_lease_coordinates_shared_storage_config_and_tasks() {
        let tmp = tempfile::tempdir().unwrap();
        let main_dir = tmp.path().join("main");
        let wt_dir = tmp.path().join("wt-a");
        let other_dir = tmp.path().join("other");
        let shared_storage = tmp.path().join("shared-lfs");
        std::fs::create_dir_all(&main_dir).unwrap();
        std::fs::create_dir_all(&other_dir).unwrap();
        std::fs::create_dir_all(&shared_storage).unwrap();

        init_repo(&main_dir, "a.txt", "main\n");
        init_repo(&other_dir, "b.txt", "other\n");
        git(
            &main_dir,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "wt-branch",
                &wt_dir.to_string_lossy(),
            ],
        );

        let state = Arc::new(AppState::new());
        let open_main = state.open_repo(&main_dir).unwrap();
        let open_wt = state.open_repo(&wt_dir).unwrap();
        let open_other = state.open_repo(&other_dir).unwrap();

        // Version probe cache is keyed by git executable and cleared on set_git_executable.
        let exe = state.runner().executable().to_path_buf();
        state.store_lfs_version(
            exe.clone(),
            tine_git::lfs::LfsVersionProbe::not_installed("cached"),
        );
        assert!(state.cached_lfs_version(&exe).is_some());
        state.set_git_executable(exe.clone());
        assert!(state.cached_lfs_version(&exe).is_none());

        // Holding LFS storage lease on main blocks sibling using the same storage,
        // blocks closing main & exit, and does NOT block unrelated repo.
        let main_lease = state
            .try_acquire_lfs_write_lease(&open_main.repo_id, Some(&shared_storage), true, true)
            .unwrap();
        assert_eq!(
            state
                .try_acquire_lfs_write_lease(&open_wt.repo_id, Some(&shared_storage), false, true)
                .err()
                .map(|e| e.code),
            Some(ErrorCode::LockBusy)
        );
        assert_eq!(
            state
                .try_acquire_common_ref_write_lease(&open_wt.repo_id)
                .err()
                .map(|e| e.code),
            Some(ErrorCode::LockBusy)
        );
        assert_eq!(
            state.close_repo(&open_main.repo_id).unwrap_err().code,
            ErrorCode::LockBusy
        );
        assert!(state.check_exit().is_err());

        // Unrelated repo with distinct storage stays parallel.
        let other_lease = state
            .try_acquire_lfs_write_lease(
                &open_other.repo_id,
                Some(&tmp.path().join("other-lfs")),
                true,
                true,
            )
            .unwrap();
        drop(other_lease);
        drop(main_lease);

        assert!(state.lfs_storage_locks.lock().unwrap().is_empty());
        assert!(state.common_write_locks.lock().unwrap().is_empty());

        // Invalid repo_id fails cleanly.
        assert!(
            state
                .try_acquire_lfs_write_lease("missing-repo", None, false, true)
                .is_err()
        );

        // Task cancellation is strictly scoped to owning repo_id.
        let rx_main = state.register_task_for_repo("lfs-t1", Some(&open_main.repo_id));
        assert!(!state.cancel_task_for_repo(&open_other.repo_id, "lfs-t1"));
        assert!(!*rx_main.borrow());
        assert!(state.cancel_task_for_repo(&open_main.repo_id, "lfs-t1"));
        assert!(*rx_main.borrow());
        state.finish_task("lfs-t1");
    }

    #[tokio::test]
    async fn app_state_applies_custom_git_path_live_and_tracks_diagnostics_metadata() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg_dir = tmp.path().join("cfg");
        let log_dir = tmp.path().join("logs");
        let state = AppState::with_config_dir(cfg_dir.clone());
        assert_eq!(state.config_dir().as_deref(), Some(cfg_dir.as_path()));
        assert_eq!(state.open_repo_count(), 0);
        assert!(!state.is_file_logging_active());

        state.set_log_state(Some(log_dir.clone()), true);
        assert_eq!(state.log_dir().as_deref(), Some(log_dir.as_path()));
        assert!(state.is_file_logging_active());

        // Auto-detect via PATH
        let auto = state.apply_configured_git_path(None).await.unwrap();
        assert!(auto.supported);
        assert_eq!(auto.source, tine_git::types::GitExecutableSource::Path);
        assert_eq!(state.runner().executable(), Path::new(&auto.executable));

        // Live switch to a valid custom Git executable
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let custom_git = tmp.path().join("custom-git");
            std::fs::write(&custom_git, "#!/bin/sh\necho 'git version 2.46.0'\n").unwrap();
            let mut perms = std::fs::metadata(&custom_git).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&custom_git, perms).unwrap();

            let custom_env = state
                .apply_configured_git_path(Some(custom_git.to_str().unwrap()))
                .await
                .unwrap();
            assert_eq!(
                custom_env.source,
                tine_git::types::GitExecutableSource::Custom
            );
            assert!(custom_env.supported);
            assert!(custom_env.custom_path_error.is_none());
            assert_eq!(
                state.runner().executable(),
                Path::new(&custom_env.executable)
            );

            // Reset to None switches back to system PATH live
            let reset_env = state.apply_configured_git_path(None).await.unwrap();
            assert_eq!(reset_env.source, tine_git::types::GitExecutableSource::Path);
            assert_eq!(
                state.runner().executable(),
                Path::new(&reset_env.executable)
            );

            // Invalid custom path falls back gracefully to PATH and reports custom_path_error
            let fallback_env = state
                .apply_configured_git_path(Some(tmp.path().join("missing-git").to_str().unwrap()))
                .await
                .unwrap();
            assert_eq!(
                fallback_env.source,
                tine_git::types::GitExecutableSource::Path
            );
            assert!(fallback_env.supported);
            assert!(fallback_env.custom_path_error.is_some());
        }
    }
}
