use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use serde::Serialize;
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::error::{GitError, Result};
use tine_git::read::{GixRepoHandle, GraphWalkSession};
use tine_git::rebase::RebaseSession;
use tine_git::types::{GraphQuery, RefInfo, RepoInfo};
use uuid::Uuid;

const MAX_ACTIVE_GRAPH_SESSIONS: usize = 8;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedRepo {
    pub repo_id: String,
    pub info: RepoInfo,
    pub refs: Vec<RefInfo>,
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
    pub handle: GixRepoHandle,
    pub sync_task: Mutex<Option<(String, tokio::sync::oneshot::Sender<()>)>>,
    rebase: Mutex<Option<Arc<RebaseRuntime>>>,
    /// Reject overlapping writes instead of replaying a stale action after a long pull.
    write_lock: Arc<tokio::sync::Mutex<()>>,
}

impl RepoContext {
    pub fn try_write(
        &self,
    ) -> std::result::Result<tokio::sync::MutexGuard<'_, ()>, tine_git::error::SerializableError>
    {
        self.write_lock.try_lock().map_err(|_| {
            GitError::InvalidInput {
                message: "A Git operation is running. Wait for it to finish or cancel it first."
                    .into(),
            }
            .to_serializable()
        })
    }

    pub fn try_write_owned(
        &self,
    ) -> std::result::Result<tokio::sync::OwnedMutexGuard<()>, tine_git::error::SerializableError>
    {
        self.write_lock.clone().try_lock_owned().map_err(|_| {
            GitError::InvalidInput {
                message: "A Git operation is running. Wait for it to finish or cancel it first."
                    .into(),
            }
            .to_serializable()
        })
    }

    pub fn rebase_runtime(&self) -> Option<Arc<RebaseRuntime>> {
        self.rebase.lock().ok().and_then(|slot| slot.clone())
    }

    pub fn install_rebase_runtime(
        &self,
        runtime: Arc<RebaseRuntime>,
    ) -> std::result::Result<(), tine_git::error::SerializableError> {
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

pub struct AppState {
    repos: RwLock<HashMap<String, Arc<RepoContext>>>,
    sessions: Mutex<HashMap<String, SessionEntry>>,
    session_order: Mutex<VecDeque<String>>,
    log_store: Arc<CommandLogStore>,
    git_executable: RwLock<PathBuf>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            repos: RwLock::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            session_order: Mutex::new(VecDeque::new()),
            log_store: Arc::new(CommandLogStore::new()),
            git_executable: RwLock::new(PathBuf::from("git")),
        }
    }

    pub fn set_git_executable(&self, path: PathBuf) {
        if let Ok(mut guard) = self.git_executable.write() {
            *guard = path;
        }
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

    pub fn open_repo(&self, path: &Path) -> Result<OpenedRepo> {
        let handle = GixRepoHandle::discover(path)?;
        let canonical_git_dir = std::fs::canonicalize(handle.git_dir())
            .unwrap_or_else(|_| handle.git_dir().to_path_buf());

        // Reuse existing repo_id if this git_dir is already open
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
            });
        }

        let info = handle.repo_info()?;
        let refs = handle.list_refs()?;
        let repo_id = Uuid::new_v4().to_string();

        let ctx = Arc::new(RepoContext {
            repo_id: repo_id.clone(),
            canonical_git_dir,
            handle,
            sync_task: Mutex::new(None),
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
        })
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

    pub fn get_repo(&self, repo_id: &str) -> Result<Arc<RepoContext>> {
        self.repos
            .read()
            .ok()
            .and_then(|g| g.get(repo_id).cloned())
            .ok_or_else(|| GitError::InvalidInput {
                message: format!("repository session not found: {repo_id}"),
            })
    }

    pub fn close_repo(&self, repo_id: &str) {
        let removed = self
            .repos
            .write()
            .ok()
            .and_then(|mut guard| guard.remove(repo_id));
        if let Some(ctx) = removed {
            if let Ok(mut task) = ctx.sync_task.lock() {
                task.take();
            }
            if let Some(runtime) = ctx.rebase_runtime() {
                runtime.session.request_shutdown();
                runtime.release_guard();
                ctx.clear_rebase_runtime(&runtime.session_id);
            }
        }
        if let (Ok(mut sessions), Ok(mut order)) = (self.sessions.lock(), self.session_order.lock())
        {
            sessions.retain(|_, entry| entry.repo_id != repo_id);
            order.retain(|id| sessions.contains_key(id));
        }
    }

    pub fn create_graph_session(
        &self,
        repo_id: &str,
        query: GraphQuery,
    ) -> Result<Arc<GraphWalkSession>> {
        let ctx = self.get_repo(repo_id)?;
        let session_id = Uuid::new_v4().to_string();
        let session = Arc::new(ctx.handle.start_graph_session(session_id.clone(), query));

        if let (Ok(mut sessions), Ok(mut order)) = (self.sessions.lock(), self.session_order.lock())
        {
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

        Ok(session)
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
