pub mod diff;
pub mod identity;
pub mod network;
pub mod proxy;
pub mod refs;
pub mod stash;
pub mod status;
pub mod write;

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::watch;
use tokio::time::timeout;

use crate::error::{ErrorCode, GitError, Result};
use crate::types::{
    CommandLogEntry, GitEnvironment, GitExecutableSource, GitPathValidation, MIN_GIT_MAJOR,
    MIN_GIT_MINOR, MIN_GIT_VERSION_STR,
};

const MAX_COMMAND_LOG_ENTRIES: usize = 500;
pub const MAX_CUSTOM_GIT_PATH_CHARS: usize = 1024;
const GIT_DETECT_TIMEOUT: Duration = Duration::from_secs(10);
pub(crate) const DEFAULT_READ_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_WRITE_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_STREAM_STDERR_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy)]
struct RunPolicy {
    read_only: bool,
    allow_failure: bool,
}

const READ_POLICY: RunPolicy = RunPolicy {
    read_only: true,
    allow_failure: false,
};
const READ_CAPTURE_POLICY: RunPolicy = RunPolicy {
    read_only: true,
    allow_failure: true,
};
const WRITE_POLICY: RunPolicy = RunPolicy {
    read_only: false,
    allow_failure: false,
};
const WRITE_CAPTURE_POLICY: RunPolicy = RunPolicy {
    read_only: false,
    allow_failure: true,
};

#[derive(Debug, Default)]
pub struct CommandLogStore {
    next_id: AtomicU64,
    entries: Mutex<VecDeque<(CommandLogEntry, String)>>,
}

impl CommandLogStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record(
        &self,
        repo_path: Option<&Path>,
        command: String,
        exit_code: Option<i32>,
        duration: Duration,
        stderr: &str,
        succeeded: bool,
    ) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let sanitized_stderr = redact_text(stderr);
        let stderr_preview = {
            let trimmed = sanitized_stderr.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.chars().take(600).collect())
            }
        };
        let entry = CommandLogEntry {
            id,
            timestamp_ms,
            repo_path: repo_path.map(|p| p.to_string_lossy().into_owned()),
            command: redact_text(&command),
            exit_code,
            duration_ms: duration.as_millis() as u64,
            stderr_preview,
            succeeded,
        };
        if let Ok(mut guard) = self.entries.lock() {
            if guard.len() >= MAX_COMMAND_LOG_ENTRIES {
                guard.pop_front();
            }
            guard.push_back((entry, sanitized_stderr));
        }
    }

    pub fn list(&self) -> Vec<CommandLogEntry> {
        self.entries
            .lock()
            .map(|guard| guard.iter().rev().map(|(entry, _)| entry.clone()).collect())
            .unwrap_or_default()
    }

    pub fn stderr(&self, id: u64) -> Option<String> {
        let entries = self.entries.lock().ok()?;
        entries
            .iter()
            .find(|(entry, _)| entry.id == id)
            .map(|(_, text)| text.clone())
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.entries.lock() {
            guard.clear();
        }
    }

    pub fn len(&self) -> usize {
        self.entries.lock().map(|guard| guard.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[derive(Debug, Clone)]
pub struct CommandOutput {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub exit_code: i32,
}

#[derive(Debug, Clone)]
pub struct GitCommandRunner {
    executable: PathBuf,
    log_store: Arc<CommandLogStore>,
}

impl GitCommandRunner {
    pub fn new(executable: PathBuf, log_store: Arc<CommandLogStore>) -> Self {
        Self {
            executable,
            log_store,
        }
    }

    pub fn executable(&self) -> &Path {
        &self.executable
    }

    pub fn log_store(&self) -> &Arc<CommandLogStore> {
        &self.log_store
    }

    /// Runs a read-only git CLI command with `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`,
    /// `GIT_TERMINAL_PROMPT=0`, and `-c core.quotepath=false`.
    pub async fn run_read(&self, repo_path: &Path, args: &[&str]) -> Result<CommandOutput> {
        self.run_inner(
            repo_path,
            args,
            None,
            DEFAULT_READ_TIMEOUT,
            &[],
            READ_POLICY,
        )
        .await
    }

    /// Runs a mutating git CLI command (without `GIT_OPTIONAL_LOCKS=0`), optionally feeding stdin.
    pub async fn run_write(
        &self,
        repo_path: &Path,
        args: &[&str],
        stdin_data: Option<&[u8]>,
    ) -> Result<CommandOutput> {
        self.run_write_with_env(repo_path, args, stdin_data, &[])
            .await
    }

    /// Runs a mutating command with additional environment variables. Values are never logged.
    pub async fn run_write_with_env(
        &self,
        repo_path: &Path,
        args: &[&str],
        stdin_data: Option<&[u8]>,
        envs: &[(&str, &str)],
    ) -> Result<CommandOutput> {
        self.run_inner(
            repo_path,
            args,
            stdin_data,
            DEFAULT_WRITE_TIMEOUT,
            envs,
            WRITE_POLICY,
        )
        .await
    }

    /// Runs a mutating command and returns its captured output even on a non-zero exit.
    /// The command is still recorded in the command log. Used for Git operations such as
    /// cherry-pick/revert whose non-zero exit may represent a conflict or empty result
    /// rather than a generic failure.
    pub async fn run_write_capture(
        &self,
        repo_path: &Path,
        args: &[&str],
        envs: &[(&str, &str)],
    ) -> Result<CommandOutput> {
        self.run_inner(
            repo_path,
            args,
            None,
            DEFAULT_WRITE_TIMEOUT,
            envs,
            WRITE_CAPTURE_POLICY,
        )
        .await
    }

    /// Runs a global (non-repository) read-only git CLI command in a neutral working directory
    /// and captures output regardless of exit code. Logged with `repo_path: None`.
    pub async fn run_global_read_capture_with_env(
        &self,
        args: &[&str],
        envs: &[(&str, &str)],
    ) -> Result<CommandOutput> {
        self.run_inner_opt_repo(
            None,
            args,
            None,
            DEFAULT_READ_TIMEOUT,
            envs,
            READ_CAPTURE_POLICY,
        )
        .await
    }

    /// Runs a global (non-repository) mutating git CLI command in a neutral working directory
    /// and captures output regardless of exit code. Logged with `repo_path: None`.
    pub async fn run_global_write_capture_with_env(
        &self,
        args: &[&str],
        envs: &[(&str, &str)],
    ) -> Result<CommandOutput> {
        self.run_inner_opt_repo(
            None,
            args,
            None,
            DEFAULT_WRITE_TIMEOUT,
            envs,
            WRITE_CAPTURE_POLICY,
        )
        .await
    }

    /// Spawns a read-only Git CLI process with the standard read environment
    /// (`GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`,
    /// `-c core.quotepath=false`, Windows no-window flag) and piped stdout/stderr.
    /// The caller is responsible for draining stdout and calling `finish` or `terminate`.
    pub fn spawn_read_process(&self, repo_path: &Path, args: &[&str]) -> Result<GitReadProcess> {
        let mut cmd = Command::new(&self.executable);
        cmd.current_dir(repo_path)
            .arg("-c")
            .arg("core.quotepath=false")
            .args(args)
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let display_cmd = format_command_for_log(&self.executable, args);
        let started = Instant::now();
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                let err_str = err.to_string();
                self.log_store.record(
                    Some(repo_path),
                    display_cmd,
                    None,
                    started.elapsed(),
                    &err_str,
                    false,
                );
                if err.kind() == std::io::ErrorKind::NotFound {
                    return Err(GitError::GitNotFound { detail: err_str });
                }
                return Err(GitError::Io(err));
            }
        };

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| GitError::Internal("failed to capture git stdout".into()))?;
        let mut stderr_pipe = child
            .stderr
            .take()
            .ok_or_else(|| GitError::Internal("failed to capture git stderr".into()))?;
        let stderr_task = tokio::spawn(async move {
            let mut collected = Vec::new();
            let mut chunk = [0u8; 8192];
            loop {
                match stderr_pipe.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if collected.len() < MAX_STREAM_STDERR_BYTES {
                            let remaining = MAX_STREAM_STDERR_BYTES - collected.len();
                            collected.extend_from_slice(&chunk[..n.min(remaining)]);
                        }
                    }
                }
            }
            String::from_utf8_lossy(&collected).into_owned()
        });

        Ok(GitReadProcess {
            child,
            stdout: Some(stdout),
            stderr_task: Some(stderr_task),
            display_cmd,
            started,
            log_store: Arc::clone(&self.log_store),
            repo_path: repo_path.to_path_buf(),
        })
    }

    /// Runs a read-only command with an explicit cancellation channel and bounded stdout.
    pub async fn run_read_bounded(
        &self,
        repo_path: &Path,
        args: &[&str],
        max_stdout_bytes: Option<usize>,
        cancel: Option<watch::Receiver<bool>>,
    ) -> Result<CommandOutput> {
        let mut process = self.spawn_read_process(repo_path, args)?;
        let display_cmd = process.display_command().to_string();
        let mut cancel = cancel;
        let deadline = tokio::time::Instant::from_std(Instant::now() + DEFAULT_READ_TIMEOUT);
        let mut stdout = Vec::new();
        let mut chunk = [0u8; 16 * 1024];

        enum Event {
            Read(std::io::Result<usize>),
            Timeout,
            Cancel,
        }

        loop {
            let event = tokio::select! {
                result = process.read_stdout(&mut chunk) => Event::Read(result),
                _ = tokio::time::sleep_until(deadline) => Event::Timeout,
                _ = wait_for_cancel(&mut cancel) => Event::Cancel,
            };
            match event {
                Event::Read(Ok(0)) => break,
                Event::Read(Ok(n)) => {
                    if let Some(limit) = max_stdout_bytes
                        && stdout.len().saturating_add(n) > limit
                    {
                        process.terminate("git stdout exceeded safety limit").await;
                        return Err(GitError::OutputLimitExceeded { limit });
                    }
                    stdout.extend_from_slice(&chunk[..n]);
                }
                Event::Read(Err(err)) => {
                    process.terminate("git stdout read failed").await;
                    return Err(GitError::Io(err));
                }
                Event::Timeout => {
                    let message = format!(
                        "Command timed out after {}s",
                        DEFAULT_READ_TIMEOUT.as_secs()
                    );
                    process.terminate(&message).await;
                    return Err(GitError::CommandFailed {
                        code: ErrorCode::CommandFailed,
                        message,
                        command: display_cmd,
                        exit_code: None,
                        stderr: String::new(),
                        retryable: true,
                    });
                }
                Event::Cancel => {
                    process.terminate("Operation was cancelled").await;
                    return Err(GitError::Cancelled);
                }
            }
        }

        let output = process.finish().await?;
        if output.exit_code == 0 {
            Ok(CommandOutput { stdout, ..output })
        } else {
            let stderr = &output.stderr;
            let (code, retryable) = classify_stderr(stderr);
            let first_line = stderr
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("git command exited with non-zero status")
                .trim()
                .to_string();
            Err(GitError::CommandFailed {
                code,
                message: first_line,
                command: display_cmd,
                exit_code: Some(output.exit_code),
                stderr: stderr.clone(),
                retryable,
            })
        }
    }

    pub async fn run_read_cancellable(
        &self,
        repo_path: &Path,
        args: &[&str],
        cancel: Option<watch::Receiver<bool>>,
    ) -> Result<CommandOutput> {
        self.run_read_bounded(repo_path, args, None, cancel).await
    }

    async fn run_inner(
        &self,
        repo_path: &Path,
        args: &[&str],
        stdin_data: Option<&[u8]>,
        cmd_timeout: Duration,
        envs: &[(&str, &str)],
        policy: RunPolicy,
    ) -> Result<CommandOutput> {
        self.run_inner_opt_repo(Some(repo_path), args, stdin_data, cmd_timeout, envs, policy)
            .await
    }

    async fn run_inner_opt_repo(
        &self,
        repo_path: Option<&Path>,
        args: &[&str],
        stdin_data: Option<&[u8]>,
        cmd_timeout: Duration,
        envs: &[(&str, &str)],
        policy: RunPolicy,
    ) -> Result<CommandOutput> {
        let neutral_dir = std::env::temp_dir();
        let cwd = repo_path.unwrap_or(neutral_dir.as_path());
        let mut cmd = Command::new(&self.executable);
        cmd.current_dir(cwd)
            .arg("-c")
            .arg("core.quotepath=false")
            .args(args)
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(if stdin_data.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        for (key, value) in envs {
            cmd.env(key, value);
        }

        if policy.read_only {
            cmd.env("GIT_OPTIONAL_LOCKS", "0");
        }

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let display_cmd = format_command_for_log(&self.executable, args);
        let started = Instant::now();

        let output_res = if let Some(payload) = stdin_data {
            timeout(cmd_timeout, async {
                let mut child = cmd.spawn()?;
                if let Some(mut child_stdin) = child.stdin.take() {
                    child_stdin.write_all(payload).await?;
                    child_stdin.shutdown().await?;
                }
                child.wait_with_output().await
            })
            .await
        } else {
            timeout(cmd_timeout, cmd.output()).await
        };
        let duration = started.elapsed();

        let output = match output_res {
            Ok(Ok(out)) => out,
            Ok(Err(err)) => {
                let err_str = err.to_string();
                self.log_store
                    .record(repo_path, display_cmd, None, duration, &err_str, false);
                if err.kind() == std::io::ErrorKind::NotFound {
                    return Err(GitError::GitNotFound { detail: err_str });
                }
                return Err(GitError::Io(err));
            }
            Err(_) => {
                let msg = format!("Command timed out after {}s", cmd_timeout.as_secs());
                self.log_store
                    .record(repo_path, display_cmd.clone(), None, duration, &msg, false);
                return Err(GitError::CommandFailed {
                    code: ErrorCode::CommandFailed,
                    message: msg,
                    command: display_cmd,
                    exit_code: None,
                    stderr: String::new(),
                    retryable: true,
                });
            }
        };

        let stderr = redact_text(&String::from_utf8_lossy(&output.stderr));
        let exit_code = output.status.code();
        // --no-index implies --exit-code. One means the two files differ.
        let succeeded = output.status.success()
            || (exit_code == Some(1) && args.starts_with(&["diff", "--no-index"]));

        self.log_store.record(
            repo_path,
            display_cmd.clone(),
            exit_code,
            duration,
            &stderr,
            succeeded,
        );

        if succeeded || policy.allow_failure {
            Ok(CommandOutput {
                stdout: output.stdout,
                stderr,
                exit_code: exit_code.unwrap_or(if succeeded { 0 } else { -1 }),
            })
        } else {
            let (code, retryable) = classify_stderr(&stderr);
            let first_line = stderr
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("git command exited with non-zero status")
                .trim()
                .to_string();
            Err(GitError::CommandFailed {
                code,
                message: first_line,
                command: display_cmd,
                exit_code,
                stderr,
                retryable,
            })
        }
    }
}

/// A streaming, read-only Git CLI process with bounded stderr draining and command logging.
pub struct GitReadProcess {
    child: tokio::process::Child,
    stdout: Option<tokio::process::ChildStdout>,
    stderr_task: Option<tokio::task::JoinHandle<String>>,
    display_cmd: String,
    started: Instant,
    log_store: Arc<CommandLogStore>,
    repo_path: PathBuf,
}

impl GitReadProcess {
    pub fn display_command(&self) -> &str {
        &self.display_cmd
    }

    pub async fn read_stdout(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self.stdout.as_mut() {
            Some(stdout) => stdout.read(buf).await,
            None => Ok(0),
        }
    }

    /// Waits for the process to exit and records the completed command in the log store.
    pub async fn finish(mut self) -> Result<CommandOutput> {
        let status = self.child.wait().await.map_err(GitError::Io)?;
        let stderr = match self.stderr_task.take() {
            Some(task) => task.await.unwrap_or_default(),
            None => String::new(),
        };
        let stderr = redact_text(&stderr);
        let exit_code = status.code();
        let succeeded = status.success();
        self.log_store.record(
            Some(&self.repo_path),
            self.display_cmd.clone(),
            exit_code,
            self.started.elapsed(),
            &stderr,
            succeeded,
        );
        Ok(CommandOutput {
            stdout: Vec::new(),
            stderr,
            exit_code: exit_code.unwrap_or(if succeeded { 0 } else { -1 }),
        })
    }

    /// Kills the process (if still running) and records a failed/cancelled log entry.
    pub async fn terminate(mut self, reason: &str) {
        let _ = self.child.start_kill();
        let _ = self.child.wait().await;
        let stderr = match self.stderr_task.take() {
            Some(handle) => match tokio::time::timeout(Duration::from_millis(500), handle).await {
                Ok(Ok(value)) => value,
                _ => String::new(),
            },
            None => String::new(),
        };
        let mut detail = redact_text(&stderr);
        if !detail.trim().is_empty() {
            detail.push('\n');
        }
        detail.push_str(reason);
        self.log_store.record(
            Some(&self.repo_path),
            self.display_cmd.clone(),
            None,
            self.started.elapsed(),
            &detail,
            false,
        );
    }
}

pub(crate) async fn wait_for_cancel(cancel: &mut Option<watch::Receiver<bool>>) {
    match cancel {
        Some(rx) => {
            if *rx.borrow() {
                return;
            }
            loop {
                if rx.changed().await.is_err() {
                    return;
                }
                if *rx.borrow() {
                    return;
                }
            }
        }
        None => std::future::pending::<()>().await,
    }
}

/// Validates a user-provided ref or branch name against CLI flag injection.
pub fn validate_non_flag_arg(value: &str, field_name: &str) -> Result<()> {
    if value.is_empty() {
        return Err(GitError::InvalidInput {
            message: format!("{field_name} cannot be empty"),
        });
    }
    if value.starts_with('-') || value.contains('\0') {
        return Err(GitError::InvalidInput {
            message: format!("{field_name} contains disallowed prefix or NUL character"),
        });
    }
    Ok(())
}

/// Validates a custom Git executable path string (non-empty trimmed, no control/NUL chars, <= 1024 chars).
pub fn validate_git_path_input(raw: &str) -> std::result::Result<String, String> {
    if raw.chars().any(|ch| ch.is_control() || ch == '\0') {
        return Err("Custom Git path cannot contain control or NUL characters.".into());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Git executable path cannot be empty.".into());
    }
    if trimmed.chars().count() > MAX_CUSTOM_GIT_PATH_CHARS {
        return Err(format!(
            "Custom Git path exceeds maximum length of {MAX_CUSTOM_GIT_PATH_CHARS} characters."
        ));
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Clone)]
struct ProbedGit {
    executable: String,
    version_raw: String,
    major: u32,
    minor: u32,
    patch: u32,
    supported: bool,
}

fn is_bare_command_name(path: &Path) -> bool {
    path.components().count() == 1
        && matches!(
            path.components().next(),
            Some(std::path::Component::Normal(_))
        )
}

async fn probe_git_executable(candidate: &Path) -> std::result::Result<ProbedGit, String> {
    let resolved_path = if is_bare_command_name(candidate) {
        candidate.to_path_buf()
    } else {
        match tokio::fs::metadata(candidate).await {
            Ok(meta) => {
                if meta.is_dir() {
                    return Err(format!(
                        "'{}' is a directory; select the git executable file instead.",
                        candidate.display()
                    ));
                }
                if !meta.is_file() {
                    return Err(format!(
                        "'{}' is not a regular executable file.",
                        candidate.display()
                    ));
                }
            }
            Err(err) => {
                return Err(format!(
                    "Git executable not accessible at '{}': {err}",
                    candidate.display()
                ));
            }
        }
        std::fs::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf())
    };

    let mut cmd = Command::new(&resolved_path);
    cmd.arg("--version")
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = match timeout(GIT_DETECT_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(err)) => {
            return Err(format!(
                "Failed to execute '{}': {err}",
                resolved_path.display()
            ));
        }
        Err(_) => {
            return Err(format!(
                "Timed out running '{} --version' after {}s.",
                resolved_path.display(),
                GIT_DETECT_TIMEOUT.as_secs()
            ));
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!(
                "'{} --version' exited with status {:?}.",
                resolved_path.display(),
                output.status.code()
            )
        } else {
            redact_text(&stderr)
        });
    }

    let version_raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let lower = version_raw.to_ascii_lowercase();
    if !lower.starts_with("git version ") {
        return Err(format!(
            "'{}' does not appear to be a Git executable (unexpected output: '{}').",
            resolved_path.display(),
            redact_text(&version_raw.chars().take(120).collect::<String>())
        ));
    }

    let (major, minor, patch) = parse_git_version(&version_raw).ok_or_else(|| {
        format!(
            "Could not parse Git version from '{}'.",
            redact_text(&version_raw)
        )
    })?;

    let supported = (major, minor) >= (MIN_GIT_MAJOR, MIN_GIT_MINOR);
    Ok(ProbedGit {
        executable: resolved_path.to_string_lossy().into_owned(),
        version_raw,
        major,
        minor,
        patch,
        supported,
    })
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Collects all executable `git` candidates found across the given `PATH`-like string,
/// preserving directory precedence and skipping non-executable entries.
pub fn collect_git_in_path_env(path_var: Option<&std::ffi::OsStr>) -> Vec<PathBuf> {
    let Some(path_var) = path_var else {
        return Vec::new();
    };
    #[cfg(windows)]
    let names: &[&str] = &["git.exe", "git.cmd", "git"];
    #[cfg(not(windows))]
    let names: &[&str] = &["git"];

    let mut candidates = Vec::new();
    for dir in std::env::split_paths(path_var) {
        for name in names {
            let candidate = dir.join(name);
            if is_executable_file(&candidate) && !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        }
    }
    candidates
}

/// Resolves the first executable `git` found in the given `PATH`-like string.
pub fn resolve_git_in_path_env(path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    collect_git_in_path_env(path_var).into_iter().next()
}

/// Builds common Windows Git for Windows executable paths from standard environment values.
pub fn windows_default_git_candidates_from_env(
    program_files: Option<&str>,
    program_files_x86: Option<&str>,
    local_app_data: Option<&str>,
    user_profile: Option<&str>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut push_unique = |path: PathBuf| {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    };

    if let Some(pf) = program_files.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique(Path::new(pf).join("Git").join("cmd").join("git.exe"));
        push_unique(Path::new(pf).join("Git").join("bin").join("git.exe"));
    } else {
        push_unique(PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"));
        push_unique(PathBuf::from(r"C:\Program Files\Git\bin\git.exe"));
    }

    if let Some(pf86) = program_files_x86.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique(Path::new(pf86).join("Git").join("cmd").join("git.exe"));
        push_unique(Path::new(pf86).join("Git").join("bin").join("git.exe"));
    }

    if let Some(local) = local_app_data.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique(
            Path::new(local)
                .join("Programs")
                .join("Git")
                .join("cmd")
                .join("git.exe"),
        );
        push_unique(
            Path::new(local)
                .join("Programs")
                .join("Git")
                .join("bin")
                .join("git.exe"),
        );
    }

    if let Some(profile) = user_profile.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique(
            Path::new(profile)
                .join("scoop")
                .join("shims")
                .join("git.exe"),
        );
    }

    candidates
}

#[cfg(windows)]
fn platform_windows_default_candidates() -> Vec<PathBuf> {
    windows_default_git_candidates_from_env(
        std::env::var("ProgramFiles").ok().as_deref(),
        std::env::var("ProgramFiles(x86)").ok().as_deref(),
        std::env::var("LOCALAPPDATA").ok().as_deref(),
        std::env::var("USERPROFILE").ok().as_deref(),
    )
}

#[cfg(not(windows))]
fn platform_windows_default_candidates() -> Vec<PathBuf> {
    Vec::new()
}

/// Validates a user-provided Git executable path without mutating application state or settings.
pub async fn validate_git_path(path: &str) -> GitPathValidation {
    let trimmed = match validate_git_path_input(path) {
        Ok(valid) => valid,
        Err(error) => {
            return GitPathValidation {
                valid: false,
                supported: false,
                input_path: path.to_string(),
                resolved_path: None,
                version_raw: None,
                major: None,
                minor: None,
                patch: None,
                min_supported: MIN_GIT_VERSION_STR.to_string(),
                error: Some(error),
            };
        }
    };

    match probe_git_executable(Path::new(&trimmed)).await {
        Ok(probed) => {
            let error = if probed.supported {
                None
            } else {
                Some(format!(
                    "Detected Git {}.{}.{}, which is older than minimum supported version {MIN_GIT_VERSION_STR}.",
                    probed.major, probed.minor, probed.patch
                ))
            };
            GitPathValidation {
                valid: probed.supported,
                supported: probed.supported,
                input_path: trimmed,
                resolved_path: Some(probed.executable),
                version_raw: Some(probed.version_raw),
                major: Some(probed.major),
                minor: Some(probed.minor),
                patch: Some(probed.patch),
                min_supported: MIN_GIT_VERSION_STR.to_string(),
                error,
            }
        }
        Err(error) => GitPathValidation {
            valid: false,
            supported: false,
            input_path: trimmed,
            resolved_path: None,
            version_raw: None,
            major: None,
            minor: None,
            patch: None,
            min_supported: MIN_GIT_VERSION_STR.to_string(),
            error: Some(error),
        },
    }
}

async fn detect_git_with_candidates(
    custom_executable: Option<&Path>,
    path_candidates: &[PathBuf],
    windows_candidates: &[PathBuf],
) -> Result<GitEnvironment> {
    let mut custom_path_str: Option<String> = None;
    let mut custom_path_error: Option<String> = None;
    let mut custom_unsupported: Option<GitEnvironment> = None;

    if let Some(custom) = custom_executable {
        let raw = custom.to_string_lossy().into_owned();
        match validate_git_path_input(&raw) {
            Ok(cleaned) => {
                custom_path_str = Some(cleaned.clone());
                match probe_git_executable(Path::new(&cleaned)).await {
                    Ok(probed) if probed.supported => {
                        return Ok(GitEnvironment {
                            executable: probed.executable,
                            version_raw: probed.version_raw,
                            major: probed.major,
                            minor: probed.minor,
                            patch: probed.patch,
                            supported: true,
                            min_supported: MIN_GIT_VERSION_STR.to_string(),
                            source: GitExecutableSource::Custom,
                            custom_path: custom_path_str,
                            custom_path_error: None,
                        });
                    }
                    Ok(probed) => {
                        let reason = format!(
                            "Custom Git {}.{}.{} is older than minimum supported version {MIN_GIT_VERSION_STR}.",
                            probed.major, probed.minor, probed.patch
                        );
                        custom_path_error = Some(reason.clone());
                        custom_unsupported = Some(GitEnvironment {
                            executable: probed.executable,
                            version_raw: probed.version_raw,
                            major: probed.major,
                            minor: probed.minor,
                            patch: probed.patch,
                            supported: false,
                            min_supported: MIN_GIT_VERSION_STR.to_string(),
                            source: GitExecutableSource::Custom,
                            custom_path: custom_path_str.clone(),
                            custom_path_error: Some(reason),
                        });
                    }
                    Err(err) => {
                        custom_path_error = Some(err);
                    }
                }
            }
            Err(err) => {
                custom_path_str = Some(raw);
                custom_path_error = Some(err);
            }
        }
    }

    let mut fallback_unsupported: Option<GitEnvironment> = None;
    let mut last_error: Option<String> = None;

    for candidate in path_candidates {
        match probe_git_executable(candidate).await {
            Ok(probed) if probed.supported => {
                return Ok(GitEnvironment {
                    executable: probed.executable,
                    version_raw: probed.version_raw,
                    major: probed.major,
                    minor: probed.minor,
                    patch: probed.patch,
                    supported: true,
                    min_supported: MIN_GIT_VERSION_STR.to_string(),
                    source: GitExecutableSource::Path,
                    custom_path: custom_path_str,
                    custom_path_error,
                });
            }
            Ok(probed) => {
                if fallback_unsupported.is_none() {
                    fallback_unsupported = Some(GitEnvironment {
                        executable: probed.executable,
                        version_raw: probed.version_raw,
                        major: probed.major,
                        minor: probed.minor,
                        patch: probed.patch,
                        supported: false,
                        min_supported: MIN_GIT_VERSION_STR.to_string(),
                        source: GitExecutableSource::Path,
                        custom_path: custom_path_str.clone(),
                        custom_path_error: custom_path_error.clone(),
                    });
                }
            }
            Err(err) => {
                last_error = Some(err);
            }
        }
    }

    for candidate in windows_candidates {
        if !candidate.is_file() {
            continue;
        }
        match probe_git_executable(candidate).await {
            Ok(probed) if probed.supported => {
                return Ok(GitEnvironment {
                    executable: probed.executable,
                    version_raw: probed.version_raw,
                    major: probed.major,
                    minor: probed.minor,
                    patch: probed.patch,
                    supported: true,
                    min_supported: MIN_GIT_VERSION_STR.to_string(),
                    source: GitExecutableSource::WindowsDefault,
                    custom_path: custom_path_str,
                    custom_path_error,
                });
            }
            Ok(probed) => {
                if fallback_unsupported.is_none() {
                    fallback_unsupported = Some(GitEnvironment {
                        executable: probed.executable,
                        version_raw: probed.version_raw,
                        major: probed.major,
                        minor: probed.minor,
                        patch: probed.patch,
                        supported: false,
                        min_supported: MIN_GIT_VERSION_STR.to_string(),
                        source: GitExecutableSource::WindowsDefault,
                        custom_path: custom_path_str.clone(),
                        custom_path_error: custom_path_error.clone(),
                    });
                }
            }
            Err(err) => {
                last_error = Some(err);
            }
        }
    }

    if let Some(env) = custom_unsupported {
        return Ok(env);
    }
    if let Some(env) = fallback_unsupported {
        return Ok(env);
    }

    let detail = match (custom_path_error, last_error) {
        (Some(custom_err), Some(fallback_err)) => {
            format!("{custom_err}; fallback Git detection failed: {fallback_err}")
        }
        (Some(custom_err), None) => custom_err,
        (None, Some(fallback_err)) => fallback_err,
        (None, None) => {
            "git executable not found in PATH or standard installation directories.".to_string()
        }
    };
    Err(GitError::GitNotFound { detail })
}

/// Detects the git executable in priority order:
/// `custom_git_path > system PATH > Windows Git for Windows common paths`,
/// verifying `git >= 2.30.0`.
pub async fn detect_git(custom_executable: Option<&Path>) -> Result<GitEnvironment> {
    let mut path_candidates = collect_git_in_path_env(std::env::var_os("PATH").as_deref());
    if path_candidates.is_empty() {
        path_candidates.push(PathBuf::from("git"));
    }
    let windows_candidates = platform_windows_default_candidates();
    detect_git_with_candidates(custom_executable, &path_candidates, &windows_candidates).await
}

pub fn parse_git_version(raw: &str) -> Option<(u32, u32, u32)> {
    // Handles formats like:
    // "git version 2.43.0"
    // "git version 2.45.2.windows.1"
    // "git version 2.39.3 (Apple Git-146)"
    let token = raw
        .split_whitespace()
        .find(|part| part.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    let mut nums = token.split('.').map(|seg| {
        seg.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
    });
    let major = nums.next()?.parse::<u32>().ok()?;
    let minor = nums.next()?.parse::<u32>().ok()?;
    let patch = nums.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    Some((major, minor, patch))
}

pub(crate) fn classify_stderr(stderr: &str) -> (ErrorCode, bool) {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("index.lock") || lower.contains("unable to create") && lower.contains(".lock")
    {
        (ErrorCode::LockBusy, true)
    } else if lower.contains("returned error: 407")
        || lower.contains("response 407")
        || lower.contains("proxy authentication required")
        || lower.contains("authentication failed")
        || lower.contains("permission denied (publickey)")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
    {
        (ErrorCode::AuthFailed, false)
    } else if lower.contains("not a git repository") {
        (ErrorCode::NotARepo, false)
    } else if lower.contains("conflict") {
        (ErrorCode::Conflict, false)
    } else {
        (ErrorCode::CommandFailed, false)
    }
}

pub(crate) fn format_command_for_log(exe: &Path, args: &[&str]) -> String {
    let exe_name = exe
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| exe.to_string_lossy().into_owned());
    let mut parts = Vec::with_capacity(args.len() + 1);
    parts.push(exe_name);
    let identity_write = args.starts_with(&["config", "--global", "--replace-all", "--"])
        && matches!(args.get(4), Some(&"user.name" | &"user.email"));
    for (index, arg) in args.iter().enumerate() {
        if identity_write && index >= 5 {
            parts.push("<redacted>".into());
            break;
        }
        let sanitized = redact_text(arg);
        if sanitized.contains(' ') {
            parts.push(format!("\"{sanitized}\""));
        } else {
            parts.push(sanitized);
        }
    }
    parts.join(" ")
}

pub use proxy::{redact_text, redact_url_credentials};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_various_git_version_formats() {
        assert_eq!(parse_git_version("git version 2.43.0"), Some((2, 43, 0)));
        assert_eq!(
            parse_git_version("git version 2.45.2.windows.1"),
            Some((2, 45, 2))
        );
        assert_eq!(
            parse_git_version("git version 2.39.3 (Apple Git-146)"),
            Some((2, 39, 3))
        );
        assert_eq!(parse_git_version("git version 2.30"), Some((2, 30, 0)));
        assert_eq!(parse_git_version("not git"), None);
    }

    #[test]
    fn redacts_credentials_in_logged_urls() {
        assert_eq!(
            redact_url_credentials("http.proxy=http://alice:s3cr3t@127.0.0.1:8080"),
            "http.proxy=http://***@127.0.0.1:8080"
        );
        assert_eq!(
            redact_url_credentials("https://github.com/ghost0211/Tine.git"),
            "https://github.com/ghost0211/Tine.git"
        );
    }

    #[test]
    fn rejects_flag_injection() {
        assert!(validate_non_flag_arg("--upload-pack=evil", "branch").is_err());
        assert!(validate_non_flag_arg("", "branch").is_err());
        assert!(validate_non_flag_arg("feature/main", "branch").is_ok());
    }

    #[tokio::test]
    async fn bounded_read_enforces_output_limit() {
        let runner = GitCommandRunner::new(PathBuf::from("git"), Arc::new(CommandLogStore::new()));
        let dir = tempfile::tempdir().unwrap();
        let out = runner
            .run_read_bounded(dir.path(), &["--version"], Some(1024), None)
            .await
            .expect("git --version");
        assert!(String::from_utf8_lossy(&out.stdout).contains("git version"));
        let err = runner
            .run_read_bounded(dir.path(), &["--version"], Some(4), None)
            .await
            .expect_err("output must be bounded");
        assert!(matches!(err, GitError::OutputLimitExceeded { limit: 4 }));
    }

    #[test]
    fn windows_default_candidates_include_common_git_for_windows_paths() {
        let candidates = windows_default_git_candidates_from_env(
            Some(r"C:\Program Files"),
            Some(r"C:\Program Files (x86)"),
            Some(r"C:\Users\dev\AppData\Local"),
            Some(r"C:\Users\dev"),
        );
        let strings: Vec<String> = candidates
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        assert!(
            strings
                .iter()
                .any(|s| s.contains("Program Files") && s.ends_with("git.exe"))
        );
        assert!(
            strings
                .iter()
                .any(|s| s.contains("Programs") && s.ends_with("git.exe"))
        );
        assert!(
            strings
                .iter()
                .any(|s| s.contains("scoop") && s.ends_with("git.exe"))
        );
    }

    #[cfg(unix)]
    fn write_fake_git_script(dir: &Path, name: &str, version_output: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        let script = format!("#!/bin/sh\necho '{version_output}'\n");
        std::fs::write(&path, script).unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&path, perms).unwrap();
        path
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn git_discovery_prioritizes_custom_then_path_then_windows_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let custom_ok = write_fake_git_script(dir.path(), "git-custom", "git version 2.45.1");
        let custom_old = write_fake_git_script(dir.path(), "git-old", "git version 2.25.0");
        let path_ok = write_fake_git_script(dir.path(), "git-path", "git version 2.40.0");
        let win_ok = write_fake_git_script(dir.path(), "git-win", "git version 2.41.0");
        let not_git = write_fake_git_script(dir.path(), "not-git", "rustc 1.98.0");

        // 1. Custom wins over PATH and Windows default
        let env = detect_git_with_candidates(
            Some(&custom_ok),
            std::slice::from_ref(&path_ok),
            std::slice::from_ref(&win_ok),
        )
        .await
        .unwrap();
        assert_eq!(env.source, GitExecutableSource::Custom);
        assert_eq!((env.major, env.minor, env.patch), (2, 45, 1));
        assert!(env.supported);
        assert!(env.custom_path_error.is_none());

        // 2. Broken custom falls back to PATH and records custom_path_error
        let missing = dir.path().join("does-not-exist-git");
        let env_fb = detect_git_with_candidates(
            Some(&missing),
            std::slice::from_ref(&path_ok),
            std::slice::from_ref(&win_ok),
        )
        .await
        .unwrap();
        assert_eq!(env_fb.source, GitExecutableSource::Path);
        assert!(env_fb.supported);
        assert_eq!(env_fb.major, 2);
        assert_eq!(env_fb.minor, 40);
        assert!(env_fb.custom_path_error.is_some());

        // 3. Unsupported custom falls back to Windows default when PATH fails
        let env_win = detect_git_with_candidates(
            Some(&custom_old),
            std::slice::from_ref(&missing),
            std::slice::from_ref(&win_ok),
        )
        .await
        .unwrap();
        assert_eq!(env_win.source, GitExecutableSource::WindowsDefault);
        assert!(env_win.supported);
        assert_eq!(env_win.minor, 41);
        assert!(
            env_win
                .custom_path_error
                .as_deref()
                .unwrap()
                .contains("2.25.0")
        );

        // 4. validate_git_path handles valid, unsupported, non-git, directory, and control chars
        let v_ok = validate_git_path(custom_ok.to_str().unwrap()).await;
        assert!(v_ok.valid && v_ok.supported);
        assert_eq!(v_ok.major, Some(2));
        assert_eq!(v_ok.minor, Some(45));

        let v_old = validate_git_path(custom_old.to_str().unwrap()).await;
        assert!(!v_old.valid && !v_old.supported);
        assert_eq!(v_old.minor, Some(25));
        assert!(v_old.error.as_deref().unwrap().contains("2.30.0"));

        let v_not_git = validate_git_path(not_git.to_str().unwrap()).await;
        assert!(!v_not_git.valid);
        assert!(v_not_git.error.is_some());

        let v_dir = validate_git_path(dir.path().to_str().unwrap()).await;
        assert!(!v_dir.valid);
        assert!(v_dir.error.as_deref().unwrap().contains("directory"));

        let v_ctrl = validate_git_path("/usr/bin/git\0evil").await;
        assert!(!v_ctrl.valid);
        assert!(v_ctrl.error.is_some());

        // 5. Multi-entry PATH skips non-executable entries and falls through outdated git to later supported git
        let dir_non_exec = dir.path().join("bin-non-exec");
        let dir_old = dir.path().join("bin-old");
        let dir_good = dir.path().join("bin-good");
        std::fs::create_dir_all(&dir_non_exec).unwrap();
        std::fs::create_dir_all(&dir_old).unwrap();
        std::fs::create_dir_all(&dir_good).unwrap();
        let non_exec = dir_non_exec.join("git");
        std::fs::write(&non_exec, "#!/bin/sh\necho 'git version 2.49.0'\n").unwrap();
        let old_path_git = write_fake_git_script(&dir_old, "git", "git version 2.25.0");
        let good_path_git = write_fake_git_script(&dir_good, "git", "git version 2.42.0");

        let joined_path = std::env::join_paths([&dir_non_exec, &dir_old, &dir_good]).unwrap();
        let collected = collect_git_in_path_env(Some(joined_path.as_os_str()));
        assert_eq!(collected, vec![old_path_git, good_path_git]);

        let multi_env = detect_git_with_candidates(None, &collected, &[])
            .await
            .unwrap();
        assert_eq!(multi_env.source, GitExecutableSource::Path);
        assert!(multi_env.supported);
        assert_eq!((multi_env.major, multi_env.minor), (2, 42));
    }
}
