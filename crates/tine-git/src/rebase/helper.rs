use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use crate::error::{GitError, Result};

pub const HELPER_MARKER_ARG: &str = "--tine-editor-helper";
pub const HELPER_ENV_ADDR: &str = "TINE_EDITOR_ADDR";
pub const HELPER_ENV_TOKEN: &str = "TINE_EDITOR_TOKEN";
pub const HELPER_ENV_SESSION: &str = "TINE_EDITOR_SESSION";
pub const HELPER_ENV_TIMEOUT_MS: &str = "TINE_EDITOR_TIMEOUT_MS";

const DEFAULT_HELPER_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_PROTOCOL_LINE: usize = 64 * 1024;

#[derive(Debug, Clone)]
pub struct EditorHelperCommand {
    pub executable: PathBuf,
    pub args: Vec<String>,
}

impl EditorHelperCommand {
    pub fn new(executable: impl Into<PathBuf>) -> Self {
        Self {
            executable: executable.into(),
            args: Vec::new(),
        }
    }

    pub fn arg(mut self, arg: impl Into<String>) -> Self {
        self.args.push(arg.into());
        self
    }

    /// Command string consumed by Git through the shell used to launch GIT_EDITOR.
    pub fn shell_command(&self) -> String {
        let exe = self.executable.to_string_lossy();
        let exe = if cfg!(windows) {
            exe.strip_prefix(r"\\?\").unwrap_or(&exe).replace('\\', "/")
        } else {
            exe.into_owned()
        };
        let mut parts = vec![quote_shell_component(&exe)];
        for arg in &self.args {
            parts.push(quote_shell_component(arg));
        }
        parts.join(" ")
    }
}

fn quote_shell_component(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditorTargetKind {
    Sequence,
    Message,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HelperAction {
    Continue,
    Cancel,
}

#[derive(Debug, Clone)]
pub struct HelperDecision {
    pub action: HelperAction,
    pub message: Option<String>,
}

impl HelperDecision {
    pub fn continue_editing() -> Self {
        Self {
            action: HelperAction::Continue,
            message: None,
        }
    }

    pub fn cancel(message: impl Into<String>) -> Self {
        Self {
            action: HelperAction::Cancel,
            message: Some(message.into()),
        }
    }
}

pub struct IncomingEditorRequest {
    pub path: PathBuf,
    pub kind: EditorTargetKind,
    responder: std::sync::mpsc::SyncSender<HelperDecision>,
}

impl IncomingEditorRequest {
    pub fn respond(self, decision: HelperDecision) {
        let _ = self.responder.send(decision);
    }

    pub fn reject(self, message: impl Into<String>) {
        self.respond(HelperDecision::cancel(message));
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct HelperRequest {
    token: String,
    session: String,
    path: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct HelperResponse {
    action: HelperAction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

struct ServerShared {
    git_dir: PathBuf,
    token: String,
    session: String,
    shutdown: AtomicBool,
    incoming_tx: mpsc::UnboundedSender<IncomingEditorRequest>,
}

pub struct EditorIpcServer {
    shared: Arc<ServerShared>,
    accept_thread: Option<JoinHandle<()>>,
}

impl EditorIpcServer {
    pub fn start(
        git_dir: &Path,
        token: String,
        session: String,
    ) -> Result<(
        Self,
        SocketAddr,
        mpsc::UnboundedReceiver<IncomingEditorRequest>,
    )> {
        let git_dir = std::fs::canonicalize(git_dir)?;
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let addr = listener.local_addr()?;
        listener.set_nonblocking(true)?;
        let (incoming_tx, incoming_rx) = mpsc::unbounded_channel();
        let shared = Arc::new(ServerShared {
            git_dir,
            token,
            session,
            shutdown: AtomicBool::new(false),
            incoming_tx,
        });
        let accept_shared = Arc::clone(&shared);
        let accept_thread = std::thread::Builder::new()
            .name("tine-editor-ipc".into())
            .spawn(move || accept_loop(listener, accept_shared))
            .map_err(|e| GitError::Internal(format!("failed to start editor IPC thread: {e}")))?;
        Ok((
            Self {
                shared,
                accept_thread: Some(accept_thread),
            },
            addr,
            incoming_rx,
        ))
    }
}

impl Drop for EditorIpcServer {
    fn drop(&mut self) {
        self.shared.shutdown.store(true, Ordering::Relaxed);
        if let Some(thread) = self.accept_thread.take() {
            let _ = thread.join();
        }
    }
}

fn accept_loop(listener: TcpListener, shared: Arc<ServerShared>) {
    while !shared.shutdown.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, peer)) => {
                if !peer.ip().is_loopback() {
                    continue;
                }
                let shared = Arc::clone(&shared);
                let _ = std::thread::Builder::new()
                    .name("tine-editor-conn".into())
                    .spawn(move || {
                        let _ = handle_connection(stream, &shared);
                    });
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => break,
        }
    }
}

fn handle_connection(mut stream: TcpStream, shared: &ServerShared) -> std::io::Result<()> {
    stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    stream.set_write_timeout(Some(HANDSHAKE_TIMEOUT))?;

    let mut line = Vec::new();
    let reader_stream = stream.try_clone()?;
    let mut limited = BufReader::new(reader_stream).take((MAX_PROTOCOL_LINE + 1) as u64);
    limited.read_until(b'\n', &mut line)?;
    if line.len() > MAX_PROTOCOL_LINE || !line.ends_with(b"\n") {
        let _ = write_response(&mut stream, HelperDecision::cancel("invalid request"));
        return Ok(());
    }

    let request: HelperRequest = match serde_json::from_slice(&line) {
        Ok(request) => request,
        Err(_) => {
            let _ = write_response(&mut stream, HelperDecision::cancel("malformed request"));
            return Ok(());
        }
    };

    if !secure_eq(&request.token, &shared.token) || !secure_eq(&request.session, &shared.session) {
        let _ = write_response(
            &mut stream,
            HelperDecision::cancel("editor session rejected"),
        );
        return Ok(());
    }

    let resolved = match std::fs::canonicalize(&request.path) {
        Ok(path) => path,
        Err(_) => {
            let _ = write_response(&mut stream, HelperDecision::cancel("editor target missing"));
            return Ok(());
        }
    };
    let Some(kind) = validate_editor_target(&shared.git_dir, &resolved) else {
        let _ = write_response(
            &mut stream,
            HelperDecision::cancel("editor target is outside the rebase session"),
        );
        return Ok(());
    };
    if !resolved.is_file() {
        let _ = write_response(
            &mut stream,
            HelperDecision::cancel("editor target is not a file"),
        );
        return Ok(());
    }

    let (decision_tx, decision_rx) = std::sync::mpsc::sync_channel(1);
    let incoming = IncomingEditorRequest {
        path: resolved,
        kind,
        responder: decision_tx,
    };
    if shared.incoming_tx.send(incoming).is_err() {
        let _ = write_response(&mut stream, HelperDecision::cancel("rebase session closed"));
        return Ok(());
    }

    let decision = decision_rx
        .recv_timeout(Duration::from_secs(60 * 60))
        .unwrap_or_else(|_| HelperDecision::cancel("editor response timed out"));
    let _ = write_response(&mut stream, decision);
    Ok(())
}

fn validate_editor_target(git_dir: &Path, canonical: &Path) -> Option<EditorTargetKind> {
    let parent = canonical.parent()?;
    let name = canonical.file_name()?.to_str()?;
    let rebase_dir = std::fs::canonicalize(git_dir.join("rebase-merge")).ok();
    if name == "git-rebase-todo" && rebase_dir.as_deref() == Some(parent) {
        return Some(EditorTargetKind::Sequence);
    }
    let in_git_dir = parent == git_dir;
    let in_rebase_dir = rebase_dir.as_deref() == Some(parent);
    if (in_git_dir || in_rebase_dir)
        && matches!(
            name,
            "COMMIT_EDITMSG" | "message" | "message-squash" | "message-fixup" | "SQUASH_MSG"
        )
    {
        return Some(EditorTargetKind::Message);
    }
    None
}

fn write_response(stream: &mut TcpStream, decision: HelperDecision) -> std::io::Result<()> {
    let response = HelperResponse {
        action: decision.action,
        message: decision.message,
    };
    let mut bytes = serde_json::to_vec(&response)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    bytes.push(b'\n');
    stream.write_all(&bytes)?;
    stream.flush()
}

fn secure_eq(expected: &str, actual: &str) -> bool {
    let expected = expected.as_bytes();
    let actual = actual.as_bytes();
    if expected.len() != actual.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in expected.iter().zip(actual) {
        diff |= a ^ b;
    }
    diff == 0
}

/// Returns whether the main Tine executable was launched in headless helper mode.
pub fn is_helper_invocation() -> bool {
    std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == OsStr::new(HELPER_MARKER_ARG))
}

/// Entry point for the headless helper mode. Returns a process exit code.
pub fn run_editor_helper_from_env() -> i32 {
    match run_helper().map_err(|err| err.to_string()) {
        Ok(()) => 0,
        Err(message) => {
            eprintln!("Tine editor helper: {message}");
            1
        }
    }
}

fn run_helper() -> Result<()> {
    let addr_value =
        std::env::var(HELPER_ENV_ADDR).map_err(|_| helper_error("missing IPC address"))?;
    let token =
        std::env::var(HELPER_ENV_TOKEN).map_err(|_| helper_error("missing session token"))?;
    let session =
        std::env::var(HELPER_ENV_SESSION).map_err(|_| helper_error("missing session id"))?;
    if token.is_empty() || session.is_empty() {
        return Err(helper_error("invalid editor session environment"));
    }
    let addr: SocketAddr = addr_value
        .parse()
        .map_err(|_| helper_error("invalid IPC address"))?;
    if !addr.ip().is_loopback() {
        return Err(helper_error("IPC address must be loopback"));
    }

    let args: Vec<_> = std::env::args_os()
        .skip(1)
        .filter(|arg| arg != OsStr::new(HELPER_MARKER_ARG))
        .collect();
    let Some(path_arg) = args.last() else {
        return Err(helper_error("missing editor target path"));
    };
    if path_arg.is_empty() {
        return Err(helper_error("empty editor target path"));
    }
    let target = std::fs::canonicalize(path_arg)
        .map_err(|e| helper_error(&format!("cannot resolve editor target: {e}")))?;

    let timeout_ms = std::env::var(HELPER_ENV_TIMEOUT_MS)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map(Duration::from_millis)
        .unwrap_or(DEFAULT_HELPER_TIMEOUT);

    let mut stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .map_err(|e| helper_error(&format!("cannot connect to Tine: {e}")))?;
    stream
        .set_write_timeout(Some(HANDSHAKE_TIMEOUT))
        .map_err(|e| helper_error(&e.to_string()))?;
    stream
        .set_read_timeout(Some(timeout_ms))
        .map_err(|e| helper_error(&e.to_string()))?;

    let request = HelperRequest {
        token,
        session,
        path: target.to_string_lossy().into_owned(),
    };
    let mut bytes =
        serde_json::to_vec(&request).map_err(|e| helper_error(&format!("encode request: {e}")))?;
    bytes.push(b'\n');
    stream
        .write_all(&bytes)
        .and_then(|_| stream.flush())
        .map_err(|e| helper_error(&format!("send handshake: {e}")))?;

    let mut line = Vec::new();
    let reader_stream = stream
        .try_clone()
        .map_err(|e| helper_error(&e.to_string()))?;
    let mut limited = BufReader::new(reader_stream).take((MAX_PROTOCOL_LINE + 1) as u64);
    limited
        .read_until(b'\n', &mut line)
        .map_err(|e| helper_error(&format!("wait for response: {e}")))?;
    if line.is_empty() {
        return Err(helper_error("connection closed before response"));
    }
    if line.len() > MAX_PROTOCOL_LINE || !line.ends_with(b"\n") {
        return Err(helper_error("invalid response from Tine"));
    }
    let response: HelperResponse =
        serde_json::from_slice(&line).map_err(|_| helper_error("malformed response from Tine"))?;
    match response.action {
        HelperAction::Continue => Ok(()),
        HelperAction::Cancel => Err(helper_error(
            response
                .message
                .as_deref()
                .unwrap_or("editor operation cancelled"),
        )),
    }
}

fn helper_error(message: &str) -> GitError {
    GitError::Internal(format!("editor helper: {message}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_helper_commands_with_spaces_and_quotes() {
        let command = EditorHelperCommand::new("/tmp/Tine App/Tine's bin/tine")
            .arg(HELPER_MARKER_ARG)
            .shell_command();
        assert_eq!(
            command,
            "'/tmp/Tine App/Tine'\\''s bin/tine' '--tine-editor-helper'"
        );
    }

    #[test]
    fn compares_tokens_without_length_or_prefix_leaks() {
        assert!(secure_eq("abcdef", "abcdef"));
        assert!(!secure_eq("abcdef", "abcdeg"));
        assert!(!secure_eq("abcdef", "abcde"));
        assert!(!secure_eq("abcdef", "abcdef0"));
    }
}
