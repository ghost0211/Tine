pub mod diff;
pub mod network;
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
    CommandLogEntry, GitEnvironment, MIN_GIT_MAJOR, MIN_GIT_MINOR, MIN_GIT_VERSION_STR,
};

const MAX_COMMAND_LOG_ENTRIES: usize = 500;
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
        let stderr_preview = {
            let trimmed = stderr.trim();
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
            command,
            exit_code,
            duration_ms: duration.as_millis() as u64,
            stderr_preview,
            succeeded,
        };
        if let Ok(mut guard) = self.entries.lock() {
            if guard.len() >= MAX_COMMAND_LOG_ENTRIES {
                guard.pop_front();
            }
            guard.push_back((entry, stderr.to_owned()));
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
        let mut cmd = Command::new(&self.executable);
        cmd.current_dir(repo_path)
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
                self.log_store.record(
                    Some(repo_path),
                    display_cmd,
                    None,
                    duration,
                    &err_str,
                    false,
                );
                if err.kind() == std::io::ErrorKind::NotFound {
                    return Err(GitError::GitNotFound { detail: err_str });
                }
                return Err(GitError::Io(err));
            }
            Err(_) => {
                let msg = format!("Command timed out after {}s", cmd_timeout.as_secs());
                self.log_store.record(
                    Some(repo_path),
                    display_cmd.clone(),
                    None,
                    duration,
                    &msg,
                    false,
                );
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
            Some(repo_path),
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

async fn wait_for_cancel(cancel: &mut Option<watch::Receiver<bool>>) {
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

/// Detects the git executable and validates minimum supported version (>= 2.30.0).
pub async fn detect_git(custom_executable: Option<&Path>) -> Result<GitEnvironment> {
    let candidate = custom_executable
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("git"));

    let mut cmd = Command::new(&candidate);
    cmd.arg("--version")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd.output().await.map_err(|err| GitError::GitNotFound {
        detail: format!("{} ({err})", candidate.display()),
    })?;

    if !output.status.success() {
        return Err(GitError::GitNotFound {
            detail: String::from_utf8_lossy(&output.stderr).trim().to_string(),
        });
    }

    let version_raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let (major, minor, patch) =
        parse_git_version(&version_raw).ok_or_else(|| GitError::GitNotFound {
            detail: format!("could not parse git version from '{version_raw}'"),
        })?;

    let supported = (major, minor) >= (MIN_GIT_MAJOR, MIN_GIT_MINOR);

    Ok(GitEnvironment {
        executable: candidate.to_string_lossy().into_owned(),
        version_raw,
        major,
        minor,
        patch,
        supported,
        min_supported: MIN_GIT_VERSION_STR.to_string(),
    })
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
    } else if lower.contains("authentication failed")
        || lower.contains("permission denied (publickey)")
        || lower.contains("could not read username")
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
    for arg in args {
        let sanitized = redact_url_credentials(arg);
        if sanitized.contains(' ') {
            parts.push(format!("\"{sanitized}\""));
        } else {
            parts.push(sanitized);
        }
    }
    parts.join(" ")
}

pub(crate) fn redact_text(text: &str) -> String {
    text.split_inclusive(char::is_whitespace)
        .map(|part| {
            if part.contains("://")
                && let Some((url, _)) = part.split_once(['?', '#'])
            {
                return format!(
                    "{}?…{}",
                    redact_url_credentials(url),
                    &part[part.trim_end().len()..]
                );
            }
            redact_url_credentials(part)
        })
        .collect()
}

fn redact_url_credentials(arg: &str) -> String {
    // Redact patterns like https://user:pass@host -> https://***@host
    if let Some(scheme_end) = arg.find("://") {
        let after_scheme = &arg[scheme_end + 3..];
        let authority = after_scheme
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default();
        if let Some(at_pos) = authority.rfind('@') {
            return format!(
                "{}://***@{}",
                &arg[..scheme_end],
                &after_scheme[at_pos + 1..]
            );
        }
    }
    arg.to_string()
}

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
}
