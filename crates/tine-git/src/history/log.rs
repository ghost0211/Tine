use std::collections::VecDeque;
use std::path::Path;

use tokio::sync::{mpsc, oneshot, watch};
use uuid::Uuid;

use crate::cli::{GitCommandRunner, GitReadProcess, classify_stderr};
use crate::error::{GitError, Result};
use crate::history::content::{short_oid, validate_full_commit_oid, validate_history_path};
use crate::history::types::{
    DEFAULT_HISTORY_PAGE_SIZE, FileHistoryEntry, FileHistoryPage, FileHistoryRequest,
    FileHistoryStartInfo, MAX_HISTORY_PAGE_SIZE,
};
use crate::parse::file_history::FileHistoryStreamParser;
use crate::read::GixRepoHandle;

const READ_CHUNK_BYTES: usize = 16 * 1024;

struct PageRequest {
    page_size: usize,
    cursor: Option<String>,
    reply: oneshot::Sender<Result<FileHistoryPage>>,
}

/// A live file-history walk backed by one persistent `git log --follow --raw --numstat -z`
/// process. Pages are produced by streaming stdout; the process remains paused when no
/// page request is pending so pipe backpressure bounds memory usage.
pub struct FileHistorySession {
    session_id: String,
    start: FileHistoryStartInfo,
    tx: mpsc::Sender<PageRequest>,
    shutdown_tx: watch::Sender<bool>,
}

impl std::fmt::Debug for FileHistorySession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FileHistorySession")
            .field("session_id", &self.session_id)
            .field("start", &self.start)
            .finish()
    }
}

impl FileHistorySession {
    pub async fn start(
        runner: GitCommandRunner,
        handle: &GixRepoHandle,
        repo_path: &Path,
        request: &FileHistoryRequest,
    ) -> Result<Self> {
        validate_history_path(&request.path)?;
        let (start_oid, from_head) = match request.start_oid.as_deref() {
            Some(oid) => {
                validate_full_commit_oid(oid)?;
                let meta =
                    handle
                        .read_commit_metadata(oid)
                        .map_err(|_| GitError::InvalidInput {
                            message: "The selected commit no longer exists in this repository."
                                .into(),
                        })?;
                (meta.oid, false)
            }
            None => {
                let info = handle.repo_info()?;
                let Some(head) = info.head_oid else {
                    return Err(GitError::InvalidInput {
                        message: "The repository has no commits yet.".into(),
                    });
                };
                (head, true)
            }
        };
        let start = FileHistoryStartInfo {
            short_oid: short_oid(&start_oid),
            oid: start_oid.clone(),
            path: request.path.clone(),
            from_head,
        };
        let session_id = Uuid::new_v4().to_string();

        let args = vec![
            "--literal-pathspecs",
            "log",
            "--follow",
            "--no-show-signature",
            "--no-notes",
            "--root",
            "-M",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--encoding=UTF-8",
            "--raw",
            "--numstat",
            "-z",
            "--format=%x1e%H%x00%an%x00%ae%x00%at%x00%ct%x00%P%x00%s",
            start_oid.as_str(),
            "--",
            request.path.as_str(),
        ];
        let process = runner.spawn_read_process(repo_path, &args)?;
        let parser = FileHistoryStreamParser::new(request.path.clone());
        let (tx, rx) = mpsc::channel::<PageRequest>(4);
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let actor_session_id = session_id.clone();
        let actor_start = start.clone();
        tokio::spawn(async move {
            run_actor(
                process,
                parser,
                rx,
                shutdown_rx,
                actor_session_id,
                actor_start,
            )
            .await;
        });

        Ok(Self {
            session_id,
            start,
            tx,
            shutdown_tx,
        })
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn start_info(&self) -> &FileHistoryStartInfo {
        &self.start
    }

    pub fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
    }

    pub async fn next_page(
        &self,
        page_size: usize,
        cursor: Option<String>,
    ) -> Result<FileHistoryPage> {
        if *self.shutdown_tx.borrow() {
            return Err(GitError::Cancelled);
        }
        let page_size = if page_size == 0 {
            DEFAULT_HISTORY_PAGE_SIZE
        } else {
            page_size.min(MAX_HISTORY_PAGE_SIZE)
        };
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(PageRequest {
                page_size,
                cursor,
                reply: reply_tx,
            })
            .await
            .map_err(|_| GitError::InvalidInput {
                message: "File history session has ended. Reopen file history.".into(),
            })?;
        // Limit active page reads, not the time the user spends browsing a page.
        tokio::time::timeout(crate::cli::DEFAULT_READ_TIMEOUT, reply_rx)
            .await
            .map_err(|_| {
                self.shutdown();
                GitError::CommandFailed {
                    code: crate::error::ErrorCode::CommandFailed,
                    command: "git log --follow".into(),
                    message: "File history timed out. Reopen file history to retry.".into(),
                    exit_code: None,
                    stderr: String::new(),
                    retryable: true,
                }
            })?
            .map_err(|_| GitError::InvalidInput {
                message: "File history session has ended. Reopen file history.".into(),
            })?
    }
}

impl Drop for FileHistorySession {
    fn drop(&mut self) {
        let _ = self.shutdown_tx.send(true);
    }
}

enum ReadMoreError {
    Shutdown,
    Git(GitError),
}

struct ActorState {
    process: Option<GitReadProcess>,
    parser: FileHistoryStreamParser,
    pending: VecDeque<FileHistoryEntry>,
    eof: bool,
    expected_cursor: Option<String>,
    total_delivered: usize,
    finished: bool,
    session_id: String,
    start: FileHistoryStartInfo,
}

impl ActorState {
    async fn handle_request(
        &mut self,
        request: PageRequest,
        shutdown_rx: &mut watch::Receiver<bool>,
    ) -> bool {
        if request.cursor != self.expected_cursor {
            let _ = request.reply.send(Err(GitError::InvalidInput {
                message: "File history cursor is stale or out of order. Reopen file history."
                    .into(),
            }));
            return true;
        }
        if self.finished {
            let _ = request.reply.send(Ok(FileHistoryPage {
                session_id: self.session_id.clone(),
                entries: Vec::new(),
                next_cursor: None,
                has_more: false,
                start: self.start.clone(),
            }));
            return true;
        }

        let mut entries = Vec::with_capacity(request.page_size.min(200));
        while entries.len() < request.page_size {
            if let Some(entry) = self.pending.pop_front() {
                entries.push(entry);
                continue;
            }
            if self.eof {
                break;
            }
            match self.read_more(shutdown_rx).await {
                Ok(()) => continue,
                Err(ReadMoreError::Shutdown) => {
                    if let Some(proc) = self.process.take() {
                        proc.terminate("File history session closed").await;
                    }
                    let _ = request.reply.send(Err(GitError::Cancelled));
                    return false;
                }
                Err(ReadMoreError::Git(err)) => {
                    if let Some(proc) = self.process.take() {
                        proc.terminate("File history failed").await;
                    }
                    let _ = request.reply.send(Err(err));
                    return false;
                }
            }
        }

        let mut has_more = false;
        if !self.pending.is_empty() {
            has_more = true;
        } else if !self.eof {
            // Look ahead by one entry so `has_more` is exact without loading the next page.
            loop {
                match self.read_more(shutdown_rx).await {
                    Ok(()) => {
                        if !self.pending.is_empty() {
                            has_more = true;
                            break;
                        }
                        if self.eof {
                            break;
                        }
                    }
                    Err(ReadMoreError::Shutdown) => {
                        if let Some(proc) = self.process.take() {
                            proc.terminate("File history session closed").await;
                        }
                        let _ = request.reply.send(Err(GitError::Cancelled));
                        return false;
                    }
                    Err(ReadMoreError::Git(err)) => {
                        if let Some(proc) = self.process.take() {
                            proc.terminate("File history failed").await;
                        }
                        let _ = request.reply.send(Err(err));
                        return false;
                    }
                }
            }
        }

        self.total_delivered += entries.len();
        let next_cursor = if has_more {
            let cursor = format!("{}:{}", self.session_id, self.total_delivered);
            self.expected_cursor = Some(cursor.clone());
            Some(cursor)
        } else {
            self.expected_cursor = None;
            self.finished = true;
            None
        };

        let _ = request.reply.send(Ok(FileHistoryPage {
            session_id: self.session_id.clone(),
            entries,
            next_cursor,
            has_more,
            start: self.start.clone(),
        }));
        true
    }

    async fn read_more(
        &mut self,
        shutdown_rx: &mut watch::Receiver<bool>,
    ) -> std::result::Result<(), ReadMoreError> {
        let Some(proc) = self.process.as_mut() else {
            self.eof = true;
            return Ok(());
        };
        let mut buf = [0u8; READ_CHUNK_BYTES];
        enum Event {
            Read(std::io::Result<usize>),
            ShutdownSignal,
        }
        let event = loop {
            if *shutdown_rx.borrow() {
                return Err(ReadMoreError::Shutdown);
            }
            let event = tokio::select! {
                result = proc.read_stdout(&mut buf) => Event::Read(result),
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        Event::ShutdownSignal
                    } else {
                        continue;
                    }
                }
            };
            match event {
                Event::ShutdownSignal => return Err(ReadMoreError::Shutdown),
                other => break other,
            }
        };
        match event {
            Event::ShutdownSignal => unreachable!(),
            Event::Read(Ok(0)) => {
                let done = self.process.take().expect("process checked above");
                let output = done.finish().await.map_err(ReadMoreError::Git)?;
                if let Some(entry) = self.parser.finish().map_err(ReadMoreError::Git)? {
                    self.pending.push_back(entry);
                }
                if output.exit_code != 0 {
                    let (code, retryable) = classify_stderr(&output.stderr);
                    let first_line = output
                        .stderr
                        .lines()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("git log exited with non-zero status")
                        .trim()
                        .to_string();
                    return Err(ReadMoreError::Git(GitError::CommandFailed {
                        code,
                        message: first_line,
                        command: "git log --follow".to_string(),
                        exit_code: Some(output.exit_code),
                        stderr: output.stderr,
                        retryable,
                    }));
                }
                self.eof = true;
                Ok(())
            }
            Event::Read(Ok(n)) => {
                let mut new_entries = Vec::new();
                self.parser
                    .push_bytes(&buf[..n], &mut new_entries)
                    .map_err(ReadMoreError::Git)?;
                self.pending.extend(new_entries);
                Ok(())
            }
            Event::Read(Err(err)) => Err(ReadMoreError::Git(GitError::Io(err))),
        }
    }
}

async fn run_actor(
    process: GitReadProcess,
    parser: FileHistoryStreamParser,
    mut rx: mpsc::Receiver<PageRequest>,
    mut shutdown_rx: watch::Receiver<bool>,
    session_id: String,
    start: FileHistoryStartInfo,
) {
    let mut state = ActorState {
        process: Some(process),
        parser,
        pending: VecDeque::new(),
        eof: false,
        expected_cursor: None,
        total_delivered: 0,
        finished: false,
        session_id,
        start,
    };
    loop {
        tokio::select! {
            maybe_request = rx.recv() => {
                let Some(request) = maybe_request else {
                    if let Some(proc) = state.process.take() {
                        proc.terminate("File history session dropped").await;
                    }
                    break;
                };
                if !state.handle_request(request, &mut shutdown_rx).await {
                    break;
                }
            }
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    if let Some(proc) = state.process.take() {
                        proc.terminate("File history session closed").await;
                    }
                    break;
                }
            }
        }
    }
}
