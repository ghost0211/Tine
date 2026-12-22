use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use process_wrap::tokio::{CommandWrap, KillOnDrop};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio::time::{sleep_until, timeout};
use uuid::Uuid;

use crate::cli::status::get_status;
use crate::cli::{GitCommandRunner, classify_stderr, format_command_for_log, redact_text};
use crate::error::{GitError, Result, SerializableError};
use crate::read::GixRepoHandle;

use super::helper::{
    EditorHelperCommand, EditorIpcServer, EditorTargetKind, HELPER_ENV_ADDR, HELPER_ENV_SESSION,
    HELPER_ENV_TIMEOUT_MS, HELPER_ENV_TOKEN, HelperDecision, IncomingEditorRequest,
};
use super::state::inspect_repo_operation;
use super::todo::{RebaseTodo, apply_submission_to_plan, parse_todo, serialize_todo};
use super::types::*;

const START_PLAN_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_EDITOR_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_MESSAGE_BYTES: usize = 1024 * 1024;

#[derive(Clone)]
pub struct RebaseSessionConfig {
    pub runner: GitCommandRunner,
    pub handle: GixRepoHandle,
    pub workdir: PathBuf,
    pub git_dir: PathBuf,
    pub helper: EditorHelperCommand,
    pub editor_timeout: Duration,
}

impl RebaseSessionConfig {
    pub fn new(
        runner: GitCommandRunner,
        handle: GixRepoHandle,
        workdir: PathBuf,
        helper: EditorHelperCommand,
    ) -> Self {
        let git_dir = std::fs::canonicalize(handle.git_dir())
            .unwrap_or_else(|_| handle.git_dir().to_path_buf());
        Self {
            runner,
            handle,
            workdir,
            git_dir,
            helper,
            editor_timeout: DEFAULT_EDITOR_TIMEOUT,
        }
    }

    pub fn with_editor_timeout(mut self, timeout: Duration) -> Self {
        self.editor_timeout = timeout;
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RebaseResumeAction {
    Continue,
    Skip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProcessPurpose {
    Start,
    Continue,
    Skip,
    Abort,
    CancelAbort,
}

struct ProcessFinished {
    exit_code: Option<i32>,
    success: bool,
    stderr: String,
    stdout: String,
    duration: Duration,
}

struct ActiveProcess {
    finish_rx: Option<oneshot::Receiver<ProcessFinished>>,
    kill_tx: Option<oneshot::Sender<()>>,
    display: String,
    started: Instant,
    purpose: ProcessPurpose,
    action_reply: Option<oneshot::Sender<Result<RebaseStateResponse>>>,
}

enum PendingData {
    Plan { plan: RebasePlan },
    Message { request: RebaseMessageRequest },
}

struct PendingEditor {
    request: IncomingEditorRequest,
    original_bytes: Vec<u8>,
    data: PendingData,
    deadline: tokio::time::Instant,
}

enum SessionCommand {
    SubmitPlan {
        submission: RebasePlanSubmission,
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    },
    SubmitMessage {
        submission: SubmitRebaseMessage,
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    },
    CancelPending {
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    },
    Continue {
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    },
    Skip {
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    },
    Abort {
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    },
    Shutdown,
}

struct SessionInner {
    session_id: String,
    snapshot: Mutex<RebaseStateResponse>,
    control_tx: mpsc::UnboundedSender<SessionCommand>,
    events: broadcast::Sender<RebaseSessionUpdate>,
    finished: AtomicBool,
}

impl SessionInner {
    fn snapshot(&self) -> RebaseStateResponse {
        self.snapshot
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    fn update_snapshot(
        &self,
        update: impl FnOnce(&mut RebaseStateResponse),
    ) -> RebaseStateResponse {
        let Ok(mut guard) = self.snapshot.lock() else {
            return RebaseStateResponse::default();
        };
        update(&mut guard);
        guard.clone()
    }

    fn emit(
        &self,
        kind: RebaseUpdateKind,
        message: Option<RebaseMessageRequest>,
        error: Option<SerializableError>,
        outcome: Option<RebaseOutcome>,
    ) {
        let update = RebaseSessionUpdate {
            kind,
            state: self.snapshot(),
            message,
            error,
            outcome,
        };
        let _ = self.events.send(update);
    }

    fn mark_finished(&self) {
        self.finished.store(true, Ordering::SeqCst);
    }

    fn is_finished(&self) -> bool {
        self.finished.load(Ordering::SeqCst)
    }
}

pub struct RebaseSession {
    inner: Arc<SessionInner>,
}

impl std::fmt::Debug for RebaseSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RebaseSession")
            .field("session_id", &self.inner.session_id)
            .field("finished", &self.inner.is_finished())
            .finish()
    }
}

impl RebaseSession {
    /// Validates the repository and starts `git rebase -i`, returning once the initial todo
    /// has been parsed and is ready for editing in the UI.
    pub async fn start(
        config: RebaseSessionConfig,
        base_commit: &str,
    ) -> Result<(Self, RebaseStartResult)> {
        let context = prepare_start_context(&config, base_commit).await?;
        let (inner, worker) = build_session(config)?;
        let (reply_tx, reply_rx) = oneshot::channel();
        let worker_task = tokio::spawn(worker.run(InitialMode::Start {
            context,
            reply: reply_tx,
        }));
        let result = timeout(START_PLAN_TIMEOUT, reply_rx).await;
        let session = Self {
            inner: Arc::clone(&inner),
        };
        match result {
            Ok(Ok(Ok(mut start_result))) => {
                start_result.state = inner.snapshot();
                Ok((session, start_result))
            }
            Ok(Ok(Err(err))) => Err(err),
            Ok(Err(_)) => Err(GitError::Internal(
                "rebase worker ended before reporting its plan".into(),
            )),
            Err(_) => {
                let _ = inner.control_tx.send(SessionCommand::Shutdown);
                let _ = worker_task.await;
                Err(GitError::CommandFailed {
                    code: crate::error::ErrorCode::CommandFailed,
                    message: "Timed out starting the interactive rebase.".into(),
                    command: "git rebase --interactive".into(),
                    exit_code: None,
                    stderr: String::new(),
                    retryable: true,
                })
            }
        }
    }

    /// Resumes an on-disk rebase after restart or after a paused conflict/edit state.
    pub async fn resume(
        config: RebaseSessionConfig,
        action: RebaseResumeAction,
    ) -> Result<(Self, RebaseStateResponse)> {
        let Some(state) = inspect_repo_operation(
            &config.runner,
            &config.workdir,
            &config.git_dir,
            Some(&config.handle),
        )
        .await?
        else {
            return Err(GitError::InvalidInput {
                message: "No rebase is in progress.".into(),
            });
        };
        if state.kind != RepoOperationKind::Rebase {
            return Err(GitError::InvalidInput {
                message: "No rebase is in progress.".into(),
            });
        }
        if action == RebaseResumeAction::Continue && state.conflict_count > 0 {
            return Err(GitError::InvalidInput {
                message: "Resolve all conflicts and stage the files before continuing.".into(),
            });
        }
        let (inner, worker) = build_session(config)?;
        let (reply_tx, reply_rx) = oneshot::channel();
        tokio::spawn(worker.run(InitialMode::Resume {
            action,
            reply: reply_tx,
        }));
        let session = Self {
            inner: Arc::clone(&inner),
        };
        let response = reply_rx.await.map_err(|_| {
            GitError::Internal("rebase worker ended before resuming the operation".into())
        })??;
        Ok((session, response))
    }

    pub fn session_id(&self) -> &str {
        &self.inner.session_id
    }

    pub fn snapshot(&self) -> RebaseStateResponse {
        self.inner.snapshot()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<RebaseSessionUpdate> {
        self.inner.events.subscribe()
    }

    pub fn is_finished(&self) -> bool {
        self.inner.is_finished()
    }

    pub fn request_shutdown(&self) {
        let _ = self.inner.control_tx.send(SessionCommand::Shutdown);
    }

    async fn command(
        &self,
        build: impl FnOnce(oneshot::Sender<Result<RebaseStateResponse>>) -> SessionCommand,
    ) -> Result<RebaseStateResponse> {
        if self.is_finished() {
            return Err(GitError::InvalidInput {
                message: "The rebase session has ended.".into(),
            });
        }
        let (reply_tx, reply_rx) = oneshot::channel();
        self.inner
            .control_tx
            .send(build(reply_tx))
            .map_err(|_| GitError::InvalidInput {
                message: "The rebase session has ended.".into(),
            })?;
        reply_rx
            .await
            .map_err(|_| GitError::Internal("rebase session ended before replying".into()))?
    }

    pub async fn submit_plan(
        &self,
        submission: RebasePlanSubmission,
    ) -> Result<RebaseStateResponse> {
        self.command(|reply| SessionCommand::SubmitPlan { submission, reply })
            .await
    }

    pub async fn submit_message(
        &self,
        submission: SubmitRebaseMessage,
    ) -> Result<RebaseStateResponse> {
        self.command(|reply| SessionCommand::SubmitMessage { submission, reply })
            .await
    }

    pub async fn cancel_pending(&self) -> Result<RebaseStateResponse> {
        self.command(|reply| SessionCommand::CancelPending { reply })
            .await
    }

    pub async fn continue_rebase(&self) -> Result<RebaseStateResponse> {
        self.command(|reply| SessionCommand::Continue { reply })
            .await
    }

    pub async fn skip_rebase(&self) -> Result<RebaseStateResponse> {
        self.command(|reply| SessionCommand::Skip { reply }).await
    }

    pub async fn abort_rebase(&self) -> Result<RebaseStateResponse> {
        self.command(|reply| SessionCommand::Abort { reply }).await
    }
}

impl Drop for RebaseSession {
    fn drop(&mut self) {
        self.request_shutdown();
    }
}

fn build_session(config: RebaseSessionConfig) -> Result<(Arc<SessionInner>, Worker)> {
    let session_id = Uuid::new_v4().to_string();
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let (server, addr, ipc_rx) =
        EditorIpcServer::start(&config.git_dir, token.clone(), session_id.clone())?;
    let (control_tx, control_rx) = mpsc::unbounded_channel();
    let (events, _) = broadcast::channel(64);
    let inner = Arc::new(SessionInner {
        session_id: session_id.clone(),
        snapshot: Mutex::new(RebaseStateResponse {
            session_active: true,
            ..Default::default()
        }),
        control_tx,
        events,
        finished: AtomicBool::new(false),
    });
    let worker = Worker {
        inner: Arc::clone(&inner),
        config,
        _server: server,
        addr,
        token,
        ipc_rx,
        control_rx,
        start_context: None,
        start_reply: None,
        active: None,
        pending: None,
        cancel_reply: None,
        pending_abort_reply: None,
        termination_outcome: None,
        termination_error: None,
        shutting_down: false,
        finished_loop: false,
    };
    Ok((inner, worker))
}

async fn prepare_start_context(
    config: &RebaseSessionConfig,
    base_commit: &str,
) -> Result<RebaseStartContext> {
    let workdir = &config.workdir;
    let runner = &config.runner;
    let handle = &config.handle;
    let base = base_commit.trim();
    if base.len() < 4 || base.len() > 64 || !base.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(GitError::InvalidInput {
            message: "Select a valid base commit from the history.".into(),
        });
    }

    let info = handle.repo_info()?;
    if info.is_bare {
        return Err(GitError::InvalidInput {
            message: "Interactive rebase requires a working tree.".into(),
        });
    }
    if info.head_oid.is_none() {
        return Err(GitError::InvalidInput {
            message: "Repository has no commits to rebase.".into(),
        });
    }
    let Some(head_branch) = info.head_branch.clone() else {
        return Err(GitError::InvalidInput {
            message: "Interactive rebase requires a checked-out local branch (detached HEAD is not supported).".into(),
        });
    };
    if info.is_detached {
        return Err(GitError::InvalidInput {
            message: "Interactive rebase requires a checked-out local branch (detached HEAD is not supported).".into(),
        });
    }
    let head_oid = info.head_oid.clone().unwrap();

    if let Some(operation) =
        inspect_repo_operation(runner, workdir, &config.git_dir, Some(handle)).await?
    {
        let label = match operation.kind {
            RepoOperationKind::Rebase => "rebase",
            RepoOperationKind::Merge => "merge",
            RepoOperationKind::CherryPick => "cherry-pick",
            RepoOperationKind::Revert => "revert",
        };
        return Err(GitError::InvalidInput {
            message: format!(
                "A Git {label} operation is already in progress. Finish or abort it first."
            ),
        });
    }

    let status = get_status(runner, workdir).await?;
    let dirty = !status.staged.is_empty()
        || !status.unstaged.is_empty()
        || !status.untracked.is_empty()
        || !status.conflicted.is_empty();
    if dirty {
        return Err(GitError::InvalidInput {
            message: "Working tree must be clean before starting an interactive rebase. Commit or stash your changes first.".into(),
        });
    }

    let base_full = runner
        .run_read(
            workdir,
            &["rev-parse", "--verify", &format!("{base}^{{commit}}")],
        )
        .await
        .map_err(|_| GitError::InvalidInput {
            message: "The selected base commit does not exist.".into(),
        })?;
    let base_full = String::from_utf8_lossy(&base_full.stdout)
        .trim()
        .to_string();
    if base_full.is_empty() || base_full == head_oid {
        return Err(GitError::InvalidInput {
            message: "Select a base commit before the current HEAD.".into(),
        });
    }

    match runner
        .run_read(
            workdir,
            &["merge-base", "--is-ancestor", &base_full, "HEAD"],
        )
        .await
    {
        Ok(_) => {}
        Err(GitError::CommandFailed {
            exit_code: Some(1), ..
        }) => {
            return Err(GitError::InvalidInput {
                message: "The selected base commit is not an ancestor of the current branch."
                    .into(),
            });
        }
        Err(err) => return Err(err),
    }

    let range = runner
        .run_read(
            workdir,
            &[
                "rev-list",
                "--reverse",
                "--topo-order",
                &format!("{base_full}..HEAD"),
            ],
        )
        .await?;
    let oids: Vec<String> = String::from_utf8_lossy(&range.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect();
    if oids.is_empty() {
        return Err(GitError::InvalidInput {
            message: "There are no commits after the selected base commit.".into(),
        });
    }

    let mut commits = Vec::with_capacity(oids.len());
    for oid in oids {
        let metadata = handle.read_commit_metadata(&oid)?;
        if metadata.parents.len() > 1 {
            return Err(GitError::InvalidInput {
                message: "Interactive rebase does not support merge commits in the selected range. Choose a linear range.".into(),
            });
        }
        commits.push(RebaseCommitInfo {
            oid: metadata.oid,
            short_oid: metadata.short_oid,
            subject: metadata.subject,
        });
    }
    let base_metadata = handle.read_commit_metadata(&base_full)?;

    Ok(RebaseStartContext {
        base_oid: base_metadata.oid,
        base_short_oid: base_metadata.short_oid,
        base_subject: base_metadata.subject,
        head_oid,
        head_branch,
        commits,
    })
}

enum InitialMode {
    Start {
        context: RebaseStartContext,
        reply: oneshot::Sender<Result<RebaseStartResult>>,
    },
    Resume {
        action: RebaseResumeAction,
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    },
}

enum Event {
    ProcessFinished(ProcessFinished),
    Incoming(Option<IncomingEditorRequest>),
    Command(Option<SessionCommand>),
    Timeout,
}

struct Worker {
    inner: Arc<SessionInner>,
    config: RebaseSessionConfig,
    _server: EditorIpcServer,
    addr: std::net::SocketAddr,
    token: String,
    ipc_rx: mpsc::UnboundedReceiver<IncomingEditorRequest>,
    control_rx: mpsc::UnboundedReceiver<SessionCommand>,
    start_context: Option<RebaseStartContext>,
    start_reply: Option<oneshot::Sender<Result<RebaseStartResult>>>,
    active: Option<ActiveProcess>,
    pending: Option<PendingEditor>,
    cancel_reply: Option<oneshot::Sender<Result<RebaseStateResponse>>>,
    pending_abort_reply: Option<oneshot::Sender<Result<RebaseStateResponse>>>,
    termination_outcome: Option<RebaseOutcome>,
    termination_error: Option<GitError>,
    shutting_down: bool,
    finished_loop: bool,
}

impl Worker {
    async fn run(mut self, mode: InitialMode) {
        match mode {
            InitialMode::Start { context, reply } => {
                self.start_context = Some(context);
                self.start_reply = Some(reply);
                self.inner.update_snapshot(|snapshot| {
                    snapshot.session_active = true;
                    snapshot.busy = true;
                    snapshot.operation = None;
                    snapshot.pending_plan = None;
                    snapshot.pending_message = None;
                    snapshot.outcome = None;
                });
                if let Err(err) = self.spawn_process(ProcessPurpose::Start, None) {
                    self.send_start_error(err);
                    self.finish_worker(RebaseOutcome::Failed, Some(GitError::Cancelled));
                }
            }
            InitialMode::Resume { action, reply } => {
                self.inner.update_snapshot(|snapshot| {
                    snapshot.session_active = true;
                    snapshot.busy = true;
                    snapshot.outcome = None;
                });
                let purpose = match action {
                    RebaseResumeAction::Continue => ProcessPurpose::Continue,
                    RebaseResumeAction::Skip => ProcessPurpose::Skip,
                };
                if let Err(err) = self.spawn_process(purpose, Some(reply)) {
                    self.finish_worker(RebaseOutcome::Failed, Some(err));
                }
            }
        }

        while !self.finished_loop {
            let deadline = self.pending.as_ref().map(|pending| pending.deadline);
            let deadline_fut = async move {
                match deadline {
                    Some(deadline) => sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            };

            let event = if let Some(active) = self.active.as_mut() {
                let mut rx = active
                    .finish_rx
                    .take()
                    .expect("active process finish receiver missing");
                let event = tokio::select! {
                    result = &mut rx => Event::ProcessFinished(match result {
                        Ok(finished) => finished,
                        Err(_) => ProcessFinished {
                            exit_code: None,
                            success: false,
                            stderr: String::new(),
                            stdout: String::new(),
                            duration: active.started.elapsed(),
                        },
                    }),
                    incoming = self.ipc_rx.recv() => Event::Incoming(incoming),
                    command = self.control_rx.recv() => Event::Command(command),
                    _ = deadline_fut => Event::Timeout,
                };
                if !matches!(&event, Event::ProcessFinished(_)) {
                    active.finish_rx = Some(rx);
                }
                event
            } else {
                tokio::select! {
                    incoming = self.ipc_rx.recv() => Event::Incoming(incoming),
                    command = self.control_rx.recv() => Event::Command(command),
                    _ = deadline_fut => Event::Timeout,
                }
            };

            match event {
                Event::ProcessFinished(finished) => self.handle_process_finished(finished).await,
                Event::Incoming(Some(request)) => self.handle_incoming_request(request).await,
                Event::Incoming(None) => {}
                Event::Command(Some(command)) => self.handle_command(command).await,
                Event::Command(None) => self.shutdown(),
                Event::Timeout => self.handle_pending_timeout().await,
            }
        }
    }

    fn helper_env(&self) -> Vec<(String, String)> {
        let command = self.config.helper.shell_command();
        let timeout_ms = self
            .config
            .editor_timeout
            .as_millis()
            .saturating_add(30_000)
            .min(u64::MAX as u128) as u64;
        vec![
            ("GIT_EDITOR".into(), command.clone()),
            ("GIT_SEQUENCE_EDITOR".into(), command),
            (HELPER_ENV_ADDR.into(), self.addr.to_string()),
            (HELPER_ENV_TOKEN.into(), self.token.clone()),
            (HELPER_ENV_SESSION.into(), self.inner.session_id.clone()),
            (HELPER_ENV_TIMEOUT_MS.into(), timeout_ms.to_string()),
        ]
    }

    fn spawn_process(
        &mut self,
        purpose: ProcessPurpose,
        action_reply: Option<oneshot::Sender<Result<RebaseStateResponse>>>,
    ) -> Result<()> {
        let args: Vec<String> = match purpose {
            ProcessPurpose::Start => {
                let base = self
                    .start_context
                    .as_ref()
                    .ok_or_else(|| GitError::Internal("missing rebase base".into()))?
                    .base_oid
                    .clone();
                vec![
                    "rebase".into(),
                    "--interactive".into(),
                    "--no-autosquash".into(),
                    "--no-autostash".into(),
                    base,
                ]
            }
            ProcessPurpose::Continue => vec!["rebase".into(), "--continue".into()],
            ProcessPurpose::Skip => vec!["rebase".into(), "--skip".into()],
            ProcessPurpose::Abort | ProcessPurpose::CancelAbort => {
                vec!["rebase".into(), "--abort".into()]
            }
        };
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let display = format_command_for_log(self.config.runner.executable(), &arg_refs);
        let envs = self.helper_env();
        let runner = self.config.runner.clone();
        let workdir = self.config.workdir.clone();
        let executable = runner.executable().to_path_buf();
        let started = Instant::now();

        let mut cmd = CommandWrap::with_new(&executable, |cmd| {
            cmd.current_dir(&workdir)
                .args(&args)
                .env("LC_ALL", "C")
                .env("LANG", "C")
                .env("GIT_TERMINAL_PROMPT", "0")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            for (key, value) in &envs {
                cmd.env(key, value);
            }
        });
        cmd.wrap(KillOnDrop);
        #[cfg(unix)]
        cmd.wrap(process_wrap::tokio::ProcessGroup::leader());
        #[cfg(windows)]
        cmd.wrap(process_wrap::tokio::CreationFlags(0x0800_0000))
            .wrap(process_wrap::tokio::JobObject);

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                runner.log_store().record(
                    Some(&workdir),
                    display,
                    None,
                    started.elapsed(),
                    &err.to_string(),
                    false,
                );
                return Err(GitError::Io(err));
            }
        };
        let stderr = child.stderr().take();
        let stdout = child.stdout().take();
        let (finish_tx, finish_rx) = oneshot::channel();
        let (kill_tx, kill_rx) = oneshot::channel();
        tokio::spawn(async move {
            let stderr_task = tokio::spawn(async move {
                let Some(stderr) = stderr else {
                    return Vec::new();
                };
                read_limited(stderr).await
            });
            let stdout_task = tokio::spawn(async move {
                let Some(stdout) = stdout else {
                    return Vec::new();
                };
                read_limited(stdout).await
            });
            let status = tokio::select! {
                result = async { child.wait().await } => Some(result),
                _ = kill_rx => {
                    let _ = Box::into_pin(child.kill()).await;
                    None
                }
            };
            let stderr = stderr_task.await.unwrap_or_default();
            let stdout = stdout_task.await.unwrap_or_default();
            let (exit_code, success) = match status {
                Some(Ok(status)) => (status.code(), status.success()),
                Some(Err(_)) => (None, false),
                None => (None, false),
            };
            let _ = finish_tx.send(ProcessFinished {
                exit_code,
                success,
                stderr: String::from_utf8_lossy(&stderr).into_owned(),
                stdout: String::from_utf8_lossy(&stdout).into_owned(),
                duration: started.elapsed(),
            });
        });

        self.active = Some(ActiveProcess {
            finish_rx: Some(finish_rx),
            kill_tx: Some(kill_tx),
            display,
            started,
            purpose,
            action_reply,
        });
        self.inner.update_snapshot(|snapshot| {
            snapshot.busy = true;
            snapshot.pending_plan = None;
            snapshot.pending_message = None;
        });
        self.inner
            .emit(RebaseUpdateKind::StateChanged, None, None, None);
        Ok(())
    }

    fn publish_snapshot(&self, kind: RebaseUpdateKind) {
        self.inner.emit(kind, None, None, None);
    }

    fn send_start_error(&mut self, err: GitError) {
        if let Some(reply) = self.start_reply.take() {
            let _ = reply.send(Err(err));
        }
    }

    fn send_all_pending_errors(&mut self, err: &GitError) {
        if let Some(reply) = self.start_reply.take() {
            let _ = reply.send(Err(clone_git_error(err)));
        }
        if let Some(reply) = self.pending_abort_reply.take() {
            let _ = reply.send(Err(clone_git_error(err)));
        }
        if let Some(reply) = self.cancel_reply.take() {
            let _ = reply.send(Err(clone_git_error(err)));
        }
        if let Some(proc) = self.active.as_mut()
            && let Some(reply) = proc.action_reply.take()
        {
            let _ = reply.send(Err(clone_git_error(err)));
        }
    }

    fn finish_worker(&mut self, outcome: RebaseOutcome, error: Option<GitError>) {
        let serializable = error.as_ref().map(GitError::to_serializable);
        let snapshot = self.inner.update_snapshot(|snapshot| {
            snapshot.operation = None;
            snapshot.pending_plan = None;
            snapshot.pending_message = None;
            snapshot.busy = false;
            snapshot.session_active = false;
            snapshot.outcome = Some(outcome);
        });
        self.inner.mark_finished();
        if let Some(reply) = self.cancel_reply.take() {
            let result = match &serializable {
                Some(err) => Err(error
                    .as_ref()
                    .map(clone_git_error)
                    .unwrap_or_else(|| GitError::Internal(err.message.clone()))),
                None => Ok(snapshot.clone()),
            };
            let _ = reply.send(result);
        }
        let update = RebaseSessionUpdate {
            kind: RebaseUpdateKind::Ended,
            state: snapshot,
            message: None,
            error: serializable,
            outcome: Some(outcome),
        };
        let _ = self.inner.events.send(update);
        self.pending = None;
        self.active = None;
        self.finished_loop = true;
    }

    fn shutdown(&mut self) {
        self.shutting_down = true;
        if let Some(pending) = self.pending.take() {
            pending.request.respond(HelperDecision::cancel(
                "Tine is closing this rebase session",
            ));
        }
        if let Some(active) = self.active.take()
            && let Some(kill_tx) = active.kill_tx
        {
            let _ = kill_tx.send(());
        }
        let snapshot = self.inner.update_snapshot(|snapshot| {
            snapshot.pending_plan = None;
            snapshot.pending_message = None;
            snapshot.busy = false;
            snapshot.session_active = false;
        });
        self.inner.mark_finished();
        let update = RebaseSessionUpdate {
            kind: RebaseUpdateKind::Ended,
            state: snapshot,
            message: None,
            error: None,
            outcome: None,
        };
        let _ = self.inner.events.send(update);
        self.finished_loop = true;
    }

    async fn handle_pending_timeout(&mut self) {
        if self.pending.is_none() {
            return;
        }
        let pending = self.pending.take().expect("pending checked");
        pending
            .request
            .respond(HelperDecision::cancel("timed out waiting for Tine editor"));
        let err = GitError::InvalidInput {
            message: "Timed out waiting for the rebase plan or commit message editor. The rebase was cancelled.".into(),
        };
        self.termination_outcome = Some(RebaseOutcome::Failed);
        self.termination_error = Some(err);
        // The pending helper exits non-zero; Git will clean up or leave state to abort.
        let timeout_error = self
            .termination_error
            .as_ref()
            .map(clone_git_error)
            .unwrap_or(GitError::Cancelled);
        if let Some(active) = self.active.as_mut()
            && let Some(reply) = active.action_reply.take()
        {
            let _ = reply.send(Err(clone_git_error(&timeout_error)));
        }
        if let Some(reply) = self.start_reply.take() {
            let _ = reply.send(Err(timeout_error));
        }
        self.inner.update_snapshot(|snapshot| {
            snapshot.pending_plan = None;
            snapshot.pending_message = None;
            snapshot.busy = true;
        });
    }

    async fn handle_incoming_request(&mut self, request: IncomingEditorRequest) {
        if self.active.is_none() {
            request.reject("no active rebase process");
            return;
        }
        if self.pending.is_some() {
            request.reject("another editor request is already pending");
            return;
        }
        match request.kind {
            EditorTargetKind::Sequence => self.handle_sequence_request(request),
            EditorTargetKind::Message => self.handle_message_request(request),
        }
    }

    fn handle_sequence_request(&mut self, request: IncomingEditorRequest) {
        let Some(context) = self.start_context.as_ref() else {
            request.reject("unexpected rebase todo editor request");
            return;
        };
        let expected_todo =
            std::fs::canonicalize(self.config.git_dir.join("rebase-merge/git-rebase-todo"))
                .unwrap_or_else(|_| self.config.git_dir.join("rebase-merge/git-rebase-todo"));
        if request.path != expected_todo {
            request.reject("unexpected rebase todo path");
            return;
        }
        let original_bytes = match std::fs::read(&request.path) {
            Ok(bytes) => bytes,
            Err(_) => {
                request.reject("cannot read rebase todo");
                return;
            }
        };
        let text = String::from_utf8_lossy(&original_bytes);
        let parsed = match parse_todo(&text) {
            Ok(parsed) => parsed,
            Err(err) => {
                let error = GitError::InvalidInput {
                    message: format!("Cannot safely edit this rebase todo: {err}"),
                };
                self.fail_before_plan(error);
                request.reject("unsupported rebase todo content");
                return;
            }
        };
        let Some(plan) = context.plan_from_entries(parsed.entries) else {
            self.fail_before_plan(GitError::InvalidInput {
                message: "The rebase todo does not match the selected commit range.".into(),
            });
            request.reject("rebase todo does not match the selected commit range");
            return;
        };
        let snapshot = self.inner.update_snapshot(|snapshot| {
            snapshot.pending_plan = Some(plan.clone());
            snapshot.pending_message = None;
            snapshot.busy = false;
            snapshot.operation = None;
            snapshot.session_active = true;
        });
        self.pending = Some(PendingEditor {
            request,
            original_bytes,
            data: PendingData::Plan { plan: plan.clone() },
            deadline: tokio::time::Instant::now() + self.config.editor_timeout,
        });
        if let Some(reply) = self.start_reply.take() {
            let _ = reply.send(Ok(RebaseStartResult {
                plan,
                state: snapshot,
            }));
        } else {
            self.publish_snapshot(RebaseUpdateKind::StateChanged);
        }
    }

    fn fail_before_plan(&mut self, error: GitError) {
        self.termination_outcome = Some(RebaseOutcome::Failed);
        self.termination_error = Some(error);
    }

    fn handle_message_request(&mut self, request: IncomingEditorRequest) {
        let original_bytes = match std::fs::read(&request.path) {
            Ok(bytes) => bytes,
            Err(_) => {
                request.reject("cannot read commit message file");
                return;
            }
        };
        let content = String::from_utf8_lossy(&original_bytes).into_owned();
        let done_path = self.config.git_dir.join("rebase-merge/done");
        let done_text = std::fs::read_to_string(&done_path).unwrap_or_default();
        let done_entries = parse_todo(&done_text)
            .map(|todo| todo.entries)
            .unwrap_or_default();
        let last_done = done_entries.last().cloned();
        let trailing_squash_chain = done_entries
            .iter()
            .rev()
            .take_while(|entry| entry.action.is_squash_like())
            .collect::<Vec<_>>();
        let combination_message = content
            .lines()
            .find(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#'))
            .is_none()
            && content
                .lines()
                .any(|line| line.to_ascii_lowercase().contains("combination of"));
        let kind = if trailing_squash_chain
            .iter()
            .any(|entry| entry.action == RebaseTodoAction::Squash)
            || (last_done
                .as_ref()
                .is_some_and(|entry| entry.action == RebaseTodoAction::Squash))
            || combination_message
        {
            RebaseMessageKind::Squash
        } else if last_done
            .as_ref()
            .is_some_and(|entry| entry.action == RebaseTodoAction::Reword)
        {
            RebaseMessageKind::Reword
        } else {
            RebaseMessageKind::Other
        };
        let oid = last_done
            .as_ref()
            .map(|entry| entry.oid.clone())
            .or_else(|| {
                std::fs::read_to_string(self.config.git_dir.join("rebase-merge/stopped-sha"))
                    .ok()
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
            });
        let mut commit_short_oid = None;
        let mut commit_subject = last_done
            .as_ref()
            .map(|entry| entry.subject.clone())
            .filter(|subject| !subject.is_empty());
        if let Some(oid) = oid.as_deref()
            && let Ok(metadata) = self.config.handle.read_commit_metadata(oid)
        {
            commit_short_oid = Some(metadata.short_oid);
            if commit_subject.is_none() {
                commit_subject = Some(metadata.subject);
            }
        }
        let message_request = RebaseMessageRequest {
            id: Uuid::new_v4().to_string(),
            kind,
            content,
            commit_oid: oid,
            commit_short_oid,
            commit_subject,
        };
        let snapshot = self.inner.update_snapshot(|snapshot| {
            snapshot.pending_message = Some(message_request.clone());
            snapshot.pending_plan = None;
            snapshot.busy = false;
            snapshot.operation = None;
            snapshot.session_active = true;
        });
        self.pending = Some(PendingEditor {
            request,
            original_bytes,
            data: PendingData::Message {
                request: message_request.clone(),
            },
            deadline: tokio::time::Instant::now() + self.config.editor_timeout,
        });
        let update = RebaseSessionUpdate {
            kind: RebaseUpdateKind::MessageRequested,
            state: snapshot.clone(),
            message: Some(message_request),
            error: None,
            outcome: None,
        };
        let _ = self.inner.events.send(update);
        if let Some(active) = self.active.as_mut()
            && let Some(reply) = active.action_reply.take()
        {
            let _ = reply.send(Ok(snapshot));
        }
    }

    async fn handle_command(&mut self, command: SessionCommand) {
        match command {
            SessionCommand::Shutdown => self.shutdown(),
            SessionCommand::SubmitPlan { submission, reply } => {
                self.handle_submit_plan(submission, reply).await;
            }
            SessionCommand::SubmitMessage { submission, reply } => {
                self.handle_submit_message(submission, reply);
            }
            SessionCommand::CancelPending { reply } => {
                self.handle_cancel_pending(reply).await;
            }
            SessionCommand::Continue { reply } => {
                self.handle_resume_command(ProcessPurpose::Continue, reply)
                    .await;
            }
            SessionCommand::Skip { reply } => {
                self.handle_resume_command(ProcessPurpose::Skip, reply)
                    .await;
            }
            SessionCommand::Abort { reply } => {
                self.handle_abort_command(reply).await;
            }
        }
    }

    async fn handle_submit_plan(
        &mut self,
        submission: RebasePlanSubmission,
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    ) {
        let Some(pending) = self.pending.as_ref() else {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "No rebase plan is waiting for submission.".into(),
            }));
            return;
        };
        let PendingData::Plan { plan } = &pending.data else {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "No rebase plan is waiting for submission.".into(),
            }));
            return;
        };
        let plan = plan.clone();
        let path = pending.request.path.clone();
        let original_bytes = pending.original_bytes.clone();
        match validate_and_write_plan(&self.config, &plan, &path, &original_bytes, &submission)
            .await
        {
            Ok(()) => {
                let pending = self.pending.take().expect("pending plan exists");
                pending.request.respond(HelperDecision::continue_editing());
                let snapshot = self.inner.update_snapshot(|snapshot| {
                    snapshot.pending_plan = None;
                    snapshot.pending_message = None;
                    snapshot.operation = None;
                    snapshot.busy = true;
                    snapshot.session_active = true;
                });
                let _ = reply.send(Ok(snapshot));
                self.publish_snapshot(RebaseUpdateKind::StateChanged);
            }
            Err(err) => {
                let _ = reply.send(Err(err));
            }
        }
    }

    fn handle_submit_message(
        &mut self,
        submission: SubmitRebaseMessage,
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    ) {
        let Some(pending) = self.pending.as_ref() else {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "No commit message editor is pending.".into(),
            }));
            return;
        };
        let PendingData::Message { request } = &pending.data else {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "No commit message editor is pending.".into(),
            }));
            return;
        };
        if request.id != submission.request_id {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "This commit message editor request is stale.".into(),
            }));
            return;
        }
        if !has_message_content(&submission.content) {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "Commit message cannot be empty.".into(),
            }));
            return;
        }
        if submission.content.len() > MAX_MESSAGE_BYTES {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "Commit message is too large.".into(),
            }));
            return;
        }
        let path = pending.request.path.clone();
        let original_bytes = pending.original_bytes.clone();
        match std::fs::read(&path) {
            Ok(current) if current == original_bytes => {}
            Ok(_) => {
                let _ = reply.send(Err(GitError::InvalidInput {
                    message: "The commit message file changed while it was being edited.".into(),
                }));
                return;
            }
            Err(err) => {
                let _ = reply.send(Err(GitError::Io(err)));
                return;
            }
        }
        if let Err(err) = atomic_write(&path, submission.content.as_bytes()) {
            let _ = reply.send(Err(err));
            return;
        }
        let pending = self.pending.take().expect("pending message exists");
        pending.request.respond(HelperDecision::continue_editing());
        let snapshot = self.inner.update_snapshot(|snapshot| {
            snapshot.pending_message = None;
            snapshot.pending_plan = None;
            snapshot.operation = None;
            snapshot.busy = true;
            snapshot.session_active = true;
        });
        let _ = reply.send(Ok(snapshot));
        self.publish_snapshot(RebaseUpdateKind::StateChanged);
    }

    async fn handle_cancel_pending(&mut self, reply: oneshot::Sender<Result<RebaseStateResponse>>) {
        let Some(pending) = self.pending.take() else {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "No rebase plan or commit message is being edited.".into(),
            }));
            return;
        };
        pending
            .request
            .respond(HelperDecision::cancel("cancelled by user"));
        self.termination_outcome = Some(RebaseOutcome::Cancelled);
        self.cancel_reply = Some(reply);
        self.inner.update_snapshot(|snapshot| {
            snapshot.pending_plan = None;
            snapshot.pending_message = None;
            snapshot.busy = true;
        });
        self.inner
            .emit(RebaseUpdateKind::StateChanged, None, None, None);
        if self.active.is_none() {
            self.cleanup_after_cancel_or_failure().await;
        }
    }

    async fn handle_resume_command(
        &mut self,
        purpose: ProcessPurpose,
        reply: oneshot::Sender<Result<RebaseStateResponse>>,
    ) {
        if self.pending.is_some() {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "Finish or cancel the current editor first.".into(),
            }));
            return;
        }
        if self.active.is_some() {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "The rebase is already running. Wait for it to pause or abort it.".into(),
            }));
            return;
        }
        let operation = match inspect_repo_operation(
            &self.config.runner,
            &self.config.workdir,
            &self.config.git_dir,
            Some(&self.config.handle),
        )
        .await
        {
            Ok(Some(state)) if state.kind == RepoOperationKind::Rebase => state,
            Ok(Some(_)) => {
                let _ = reply.send(Err(GitError::InvalidInput {
                    message: "No rebase is in progress.".into(),
                }));
                return;
            }
            Ok(None) => {
                let _ = reply.send(Err(GitError::InvalidInput {
                    message: "No rebase is in progress.".into(),
                }));
                return;
            }
            Err(err) => {
                let _ = reply.send(Err(err));
                return;
            }
        };
        if purpose == ProcessPurpose::Continue && operation.conflict_count > 0 {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "Resolve all conflicts and stage the files before continuing.".into(),
            }));
            return;
        }
        if let Err(err) = self.spawn_process(purpose, Some(reply)) {
            self.inner.update_snapshot(|snapshot| snapshot.busy = false);
            self.publish_snapshot(RebaseUpdateKind::StateChanged);
            self.finish_worker(RebaseOutcome::Failed, Some(err));
        }
    }

    async fn handle_abort_command(&mut self, reply: oneshot::Sender<Result<RebaseStateResponse>>) {
        if self.pending.is_some() {
            let _ = reply.send(Err(GitError::InvalidInput {
                message: "Cancel the pending rebase editor instead of aborting.".into(),
            }));
            return;
        }
        if self.active.is_some() {
            if let Some(active) = self.active.as_mut()
                && active.purpose == ProcessPurpose::Abort
            {
                let _ = reply.send(Err(GitError::InvalidInput {
                    message: "The rebase is already being aborted.".into(),
                }));
                return;
            }
            if let Some(active) = self.active.as_mut()
                && let Some(continue_reply) = active.action_reply.take()
            {
                let _ = continue_reply.send(Err(GitError::Cancelled));
            }
            self.pending_abort_reply = Some(reply);
            if let Some(active) = self.active.as_mut()
                && let Some(kill_tx) = active.kill_tx.take()
            {
                let _ = kill_tx.send(());
            }
            return;
        }
        if let Err(err) = self.spawn_process(ProcessPurpose::Abort, Some(reply)) {
            self.finish_worker(RebaseOutcome::Failed, Some(err));
        }
    }

    async fn handle_process_finished(&mut self, finished: ProcessFinished) {
        let Some(active) = self.active.take() else {
            return;
        };
        let stderr = redact_text(&finished.stderr);
        let stdout = redact_text(&finished.stdout);
        let diagnostics = if stderr.trim().is_empty() {
            stdout
        } else {
            stderr.clone()
        };
        if !active.display.is_empty() {
            self.config.runner.log_store().record(
                Some(&self.config.workdir),
                active.display.clone(),
                finished.exit_code,
                finished.duration,
                &diagnostics,
                finished.success,
            );
        }

        if let Some(pending) = self.pending.take() {
            pending
                .request
                .respond(HelperDecision::cancel("rebase process exited unexpectedly"));
        }

        let operation = inspect_repo_operation(
            &self.config.runner,
            &self.config.workdir,
            &self.config.git_dir,
            Some(&self.config.handle),
        )
        .await;

        if active.purpose == ProcessPurpose::CancelAbort {
            let outcome = self
                .termination_outcome
                .take()
                .unwrap_or(RebaseOutcome::Cancelled);
            let error = self.termination_error.take();
            self.finish_worker(outcome, error);
            return;
        }

        if self.termination_outcome == Some(RebaseOutcome::Failed) {
            let error = self
                .termination_error
                .take()
                .unwrap_or_else(|| GitError::CommandFailed {
                    code: crate::error::ErrorCode::CommandFailed,
                    message: "The interactive rebase failed.".into(),
                    command: active.display.clone(),
                    exit_code: finished.exit_code,
                    stderr: diagnostics.clone(),
                    retryable: false,
                });
            self.send_all_pending_errors(&error);
            if matches!(&operation, Ok(Some(_))) {
                self.termination_outcome = Some(RebaseOutcome::Failed);
                self.termination_error = Some(error);
                self.cleanup_after_cancel_or_failure().await;
            } else {
                self.finish_worker(RebaseOutcome::Failed, Some(error));
            }
            return;
        }

        if self.cancel_reply.is_some() {
            self.cleanup_after_cancel_or_failure().await;
            return;
        }

        if self.pending_abort_reply.is_some() && active.purpose != ProcessPurpose::Abort {
            // An abort was requested while Git was running; kill is complete, now abort rebase.
            let reply = self.pending_abort_reply.take();
            if let Err(err) = self.spawn_process(ProcessPurpose::Abort, reply) {
                self.finish_worker(RebaseOutcome::Failed, Some(err));
            }
            return;
        }

        if active.purpose == ProcessPurpose::Abort {
            match operation {
                Ok(Some(state)) => {
                    self.inner.update_snapshot(|snapshot| {
                        snapshot.operation = Some(state);
                        snapshot.busy = false;
                        snapshot.pending_plan = None;
                        snapshot.pending_message = None;
                    });
                    let err = git_error_from_stderr(
                        active.display.clone(),
                        finished.exit_code,
                        stderr.clone(),
                    );
                    if let Some(reply) = active.action_reply {
                        let _ = reply.send(Err(err));
                    }
                    self.inner
                        .emit(RebaseUpdateKind::StateChanged, None, None, None);
                    return;
                }
                Ok(None) => {
                    let snapshot = self.inner.update_snapshot(|snapshot| {
                        snapshot.operation = None;
                        snapshot.busy = false;
                        snapshot.pending_plan = None;
                        snapshot.pending_message = None;
                        snapshot.session_active = false;
                        snapshot.outcome = Some(RebaseOutcome::Aborted);
                    });
                    self.inner.mark_finished();
                    if let Some(reply) = active.action_reply {
                        let _ = reply.send(Ok(snapshot.clone()));
                    }
                    let update = RebaseSessionUpdate {
                        kind: RebaseUpdateKind::Ended,
                        state: snapshot,
                        message: None,
                        error: None,
                        outcome: Some(RebaseOutcome::Aborted),
                    };
                    let _ = self.inner.events.send(update);
                    self.finished_loop = true;
                    return;
                }
                Err(err) => {
                    let serializable = err.to_serializable();
                    if let Some(reply) = active.action_reply {
                        let _ = reply.send(Err(err));
                    }
                    self.inner.emit(
                        RebaseUpdateKind::StateChanged,
                        None,
                        Some(serializable),
                        None,
                    );
                    return;
                }
            }
        }

        match operation {
            Ok(Some(state)) => {
                let snapshot = self.inner.update_snapshot(|snapshot| {
                    snapshot.operation = Some(state.clone());
                    snapshot.pending_plan = None;
                    snapshot.pending_message = None;
                    snapshot.busy = false;
                    snapshot.session_active = true;
                    snapshot.outcome = None;
                });
                let unresolved_error = if !finished.success
                    && state.pause_reason == Some(OperationPauseReason::Conflict)
                    && is_unresolved_conflicts_error(&stderr)
                {
                    Some(git_error_from_stderr(
                        active.display.clone(),
                        finished.exit_code,
                        stderr.clone(),
                    ))
                } else {
                    None
                };
                if let Some(reply) = active.action_reply {
                    match unresolved_error {
                        Some(err) => {
                            let _ = reply.send(Err(err));
                        }
                        None => {
                            let _ = reply.send(Ok(snapshot));
                        }
                    }
                }
                self.inner
                    .emit(RebaseUpdateKind::StateChanged, None, None, None);
            }
            Ok(None) => {
                if finished.success {
                    let snapshot = self.inner.update_snapshot(|snapshot| {
                        snapshot.operation = None;
                        snapshot.pending_plan = None;
                        snapshot.pending_message = None;
                        snapshot.busy = false;
                        snapshot.session_active = false;
                        snapshot.outcome = Some(RebaseOutcome::Completed);
                    });
                    self.inner.mark_finished();
                    if let Some(reply) = active.action_reply {
                        let _ = reply.send(Ok(snapshot.clone()));
                    }
                    let update = RebaseSessionUpdate {
                        kind: RebaseUpdateKind::Ended,
                        state: snapshot,
                        message: None,
                        error: None,
                        outcome: Some(RebaseOutcome::Completed),
                    };
                    let _ = self.inner.events.send(update);
                    self.finished_loop = true;
                } else {
                    let err = git_error_from_stderr(
                        active.display.clone(),
                        finished.exit_code,
                        stderr.clone(),
                    );
                    let serializable = err.to_serializable();
                    if let Some(reply) = active.action_reply {
                        let _ = reply.send(Err(err));
                    } else if let Some(reply) = self.start_reply.take() {
                        let _ = reply.send(Err(GitError::Internal(serializable.message.clone())));
                    }
                    let snapshot = self.inner.update_snapshot(|snapshot| {
                        snapshot.operation = None;
                        snapshot.pending_plan = None;
                        snapshot.pending_message = None;
                        snapshot.busy = false;
                        snapshot.session_active = false;
                        snapshot.outcome = Some(RebaseOutcome::Failed);
                    });
                    self.inner.mark_finished();
                    let update = RebaseSessionUpdate {
                        kind: RebaseUpdateKind::Ended,
                        state: snapshot,
                        message: None,
                        error: Some(serializable),
                        outcome: Some(RebaseOutcome::Failed),
                    };
                    let _ = self.inner.events.send(update);
                    self.finished_loop = true;
                }
            }
            Err(err) => {
                self.send_all_pending_errors(&err);
                if let Some(reply) = active.action_reply {
                    let _ = reply.send(Err(clone_git_error(&err)));
                }
                self.finish_worker(RebaseOutcome::Failed, Some(err));
            }
        }
    }

    async fn cleanup_after_cancel_or_failure(&mut self) {
        match inspect_repo_operation(
            &self.config.runner,
            &self.config.workdir,
            &self.config.git_dir,
            Some(&self.config.handle),
        )
        .await
        {
            Ok(Some(_)) => {
                if let Err(err) = self.spawn_process(ProcessPurpose::CancelAbort, None) {
                    self.finish_worker(RebaseOutcome::Failed, Some(err));
                }
            }
            Ok(None) => {
                let outcome = self
                    .termination_outcome
                    .take()
                    .unwrap_or(RebaseOutcome::Cancelled);
                let error = self.termination_error.take();
                self.finish_worker(outcome, error);
            }
            Err(err) => {
                self.finish_worker(RebaseOutcome::Failed, Some(err));
            }
        }
    }
}

async fn validate_and_write_plan(
    config: &RebaseSessionConfig,
    plan: &RebasePlan,
    todo_path: &Path,
    original_bytes: &[u8],
    submission: &RebasePlanSubmission,
) -> Result<()> {
    let updated_entries = apply_submission_to_plan(&plan.entries, submission)?;

    let head = config
        .runner
        .run_read(&config.workdir, &["rev-parse", "HEAD"])
        .await?;
    if String::from_utf8_lossy(&head.stdout).trim() != plan.head_oid {
        return Err(GitError::InvalidInput {
            message: "HEAD changed while the rebase plan was being edited. Cancel and start again."
                .into(),
        });
    }
    let branch = config
        .runner
        .run_read(&config.workdir, &["symbolic-ref", "--quiet", "HEAD"])
        .await?;
    let expected_branch = format!("refs/heads/{}", plan.head_branch);
    if String::from_utf8_lossy(&branch.stdout).trim() != expected_branch {
        return Err(GitError::InvalidInput {
            message: "The current branch changed while the rebase plan was being edited. Cancel and start again."
                .into(),
        });
    }
    let status = get_status(&config.runner, &config.workdir).await?;
    if !status.staged.is_empty()
        || !status.unstaged.is_empty()
        || !status.untracked.is_empty()
        || !status.conflicted.is_empty()
    {
        return Err(GitError::InvalidInput {
            message: "The working tree changed while the rebase plan was being edited. Cancel and start again."
                .into(),
        });
    }
    let current = std::fs::read(todo_path)?;
    if current != original_bytes {
        return Err(GitError::InvalidInput {
            message: "The rebase todo file changed while the plan was being edited.".into(),
        });
    }

    let comments = parse_todo(&String::from_utf8_lossy(original_bytes))
        .map(|todo| todo.comments)
        .unwrap_or_default();
    let todo = RebaseTodo {
        entries: updated_entries
            .into_iter()
            .map(|entry| RebaseTodoEntry {
                action: entry.action,
                oid: entry.oid,
                subject: entry.subject,
            })
            .collect(),
        comments,
    };
    let serialized = serialize_todo(&todo);
    // Never hand Git a todo file we cannot parse back ourselves.
    let roundtrip = parse_todo(&serialized)
        .map_err(|err| GitError::Internal(format!("Failed to serialize rebase plan: {err}")))?;
    if roundtrip.entries.len() != todo.entries.len() {
        return Err(GitError::Internal(
            "Failed to serialize rebase plan entries.".into(),
        ));
    }
    atomic_write(todo_path, serialized.as_bytes())
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| GitError::Internal("invalid target path".into()))?;
    let temp = parent.join(format!(".tine-tmp-{}", Uuid::new_v4().simple()));
    std::fs::write(&temp, bytes)?;
    if let Err(err) = std::fs::rename(&temp, path) {
        let _ = std::fs::remove_file(&temp);
        return Err(GitError::Io(err));
    }
    Ok(())
}

fn has_message_content(content: &str) -> bool {
    content.lines().any(|line| {
        let trimmed = line.trim_start();
        !trimmed.trim_end().is_empty() && !trimmed.starts_with('#')
    })
}

fn clone_git_error(err: &GitError) -> GitError {
    match err {
        GitError::NotARepo { path } => GitError::NotARepo { path: path.clone() },
        GitError::GitNotFound { detail } => GitError::GitNotFound {
            detail: detail.clone(),
        },
        GitError::GitVersionUnsupported {
            found,
            min_required,
        } => GitError::GitVersionUnsupported {
            found: found.clone(),
            min_required: min_required.clone(),
        },
        GitError::InvalidInput { message } => GitError::InvalidInput {
            message: message.clone(),
        },
        GitError::Cancelled => GitError::Cancelled,
        GitError::CommandFailed {
            code,
            message,
            command,
            exit_code,
            stderr,
            retryable,
        } => GitError::CommandFailed {
            code: *code,
            message: message.clone(),
            command: command.clone(),
            exit_code: *exit_code,
            stderr: stderr.clone(),
            retryable: *retryable,
        },
        GitError::Io(io) => GitError::Internal(io.to_string()),
        GitError::Internal(message) => GitError::Internal(message.clone()),
    }
}

fn git_error_from_stderr(command: String, exit_code: Option<i32>, stderr: String) -> GitError {
    let (code, retryable) = classify_stderr(&stderr);
    let message = stderr
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("fatal:") || line.starts_with("error:"))
        .or_else(|| stderr.lines().map(str::trim).find(|line| !line.is_empty()))
        .unwrap_or("Git rebase failed")
        .to_string();
    GitError::CommandFailed {
        code,
        message,
        command,
        exit_code,
        stderr,
        retryable,
    }
}

fn is_unresolved_conflicts_error(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("must edit all merge conflicts")
        || lower.contains("needs merge")
        || lower.contains("unmerged files")
}

async fn read_limited(mut reader: impl AsyncRead + Unpin) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut limited = (&mut reader).take(1024 * 1024);
    let _ = limited.read_to_end(&mut bytes).await;
    bytes
}

/// Runs `git rebase --abort` for a rebase without an active in-memory session.
pub async fn abort_rebase_operation(runner: &GitCommandRunner, workdir: &Path) -> Result<()> {
    runner
        .run_write_with_env(
            workdir,
            &["rebase", "--abort"],
            None,
            &[("GIT_EDITOR", ":"), ("GIT_SEQUENCE_EDITOR", ":")],
        )
        .await?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseSessionDescriptor {
    pub session_id: String,
}

#[cfg(test)]
mod tests {
    use super::has_message_content;

    #[test]
    fn rejects_comment_only_commit_messages() {
        assert!(!has_message_content("  \n# comment only\n\t# another\n"));
        assert!(has_message_content("# comment\nreal message\n"));
        assert!(has_message_content("subject\n"));
    }
}
