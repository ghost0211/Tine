use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use serde::Serialize;
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::error::{GitError, Result};
use tine_git::history::FileHistorySession;
use tine_git::read::{GixRepoHandle, GraphWalkSession};
use tine_git::rebase::RebaseSession;
use tine_git::types::{GraphQuery, RefInfo, RepoInfo};
use uuid::Uuid;

const MAX_ACTIVE_GRAPH_SESSIONS: usize = 8;
const MAX_ACTIVE_HISTORY_SESSIONS: usize = 16;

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

struct HistorySessionEntry {
    repo_id: String,
    session: Arc<FileHistorySession>,
}

pub struct AppState {
    repos: RwLock<HashMap<String, Arc<RepoContext>>>,
    sessions: Mutex<HashMap<String, SessionEntry>>,
    session_order: Mutex<VecDeque<String>>,
    history_sessions: Mutex<HashMap<String, HistorySessionEntry>>,
    history_order: Mutex<VecDeque<String>>,
    cancel_tasks: Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>,
    log_store: Arc<CommandLogStore>,
    git_executable: RwLock<PathBuf>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            repos: RwLock::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            session_order: Mutex::new(VecDeque::new()),
            history_sessions: Mutex::new(HashMap::new()),
            history_order: Mutex::new(VecDeque::new()),
            cancel_tasks: Mutex::new(HashMap::new()),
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

    pub fn register_history_session(&self, repo_id: &str, session: Arc<FileHistorySession>) {
        let session_id = session.session_id().to_string();
        if let (Ok(mut sessions), Ok(mut order)) =
            (self.history_sessions.lock(), self.history_order.lock())
        {
            if self.get_repo(repo_id).is_err() {
                session.shutdown();
                return;
            }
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
        let (tx, rx) = tokio::sync::watch::channel(false);
        if let Ok(mut tasks) = self.cancel_tasks.lock() {
            if tasks.len() >= 128 {
                // Drop already-finished senders first; active tasks are re-registered
                // by their own cleanup path and cannot be relied on after eviction.
                tasks.retain(|_, tx| !tx.is_closed());
            }
            if tasks.len() >= 128
                && let Some(key) = tasks.keys().next().cloned()
            {
                tasks.remove(&key);
            }
            tasks.insert(task_id.to_string(), tx);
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
            && let Some(tx) = tasks.get(task_id)
        {
            return tx.send(true).is_ok();
        }
        false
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

    fn git(dir: &Path, args: &[&str]) {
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

        // Cancellation registry: sends a cancellation signal and removes on finish.
        let rx = state.register_task("task-1");
        assert!(!*rx.borrow());
        assert!(state.cancel_task("task-1"));
        assert!(*rx.borrow());
        state.finish_task("task-1");
        assert!(!state.cancel_task("task-1"));

        state.close_repo(&opened.repo_id);
        assert!(
            state
                .get_history_session(&opened.repo_id, &session_id)
                .is_err()
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(session.next_page(1, None).await.is_err());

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
}
