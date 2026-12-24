use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use process_wrap::tokio::{CommandWrap, KillOnDrop};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::watch;

use crate::cli::proxy::{
    PROXY_ENV_VARS, ProxyCommandSpec, ProxyConfigResolution, ProxyMode, RemoteTransport,
    build_proxy_command_spec, classify_remote_transport, parse_proxy_url, redact_text,
};
use crate::cli::{GitCommandRunner, format_command_for_log, refs, wait_for_cancel};
use crate::error::{ErrorCode, GitError, Result};
use crate::lfs::capability::parse_lfs_env_output;
use crate::lfs::types::{LfsErrorKind, LfsProgress, LfsProxyInfo, LfsTransferStage, format_bytes};

/// Idle/stall timeout when a transfer stops emitting bytes/progress updates.
/// Steady large-file transfers (e.g. 100 MiB+) keep resetting this deadline.
pub const LFS_STALL_TIMEOUT: Duration = Duration::from_secs(60);
/// Generous absolute ceiling for a single LFS transfer command.
pub const LFS_MAX_TRANSFER_TIMEOUT: Duration = Duration::from_secs(30 * 60);

const MAX_STDERR_BYTES: usize = 64 * 1024;

/// Extracts the `scheme://host[:port]` origin prefix from an HTTP(S) URL.
pub fn http_origin_of(url: &str) -> Option<String> {
    let trimmed = url.trim();
    let (scheme, rest) = trimmed.split_once("://")?;
    let scheme_l = scheme.to_ascii_lowercase();
    if scheme_l != "http" && scheme_l != "https" {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() {
        return None;
    }
    // Never include embedded userinfo in a `-c http.<origin>.proxy` key.
    let host_port = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    Some(format!("{scheme_l}://{host_port}"))
}

/// Resolves a configured remote's URL via `git remote get-url`, returning `None`
/// when `remote` is empty or does not exist (unlike `git ls-remote --get-url`,
/// which echoes the raw remote name back when unconfigured).
async fn resolve_configured_remote_url(
    runner: &GitCommandRunner,
    repo_path: &Path,
    remote: &str,
) -> Option<String> {
    if remote.is_empty() {
        return None;
    }
    let out = runner
        .run_read(repo_path, &["remote", "get-url", "--", remote])
        .await
        .ok()?;
    let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!url.is_empty()).then_some(url)
}

/// Resolves the effective Git LFS endpoint URL for `remote` by checking
/// `remote.<remote>.lfsurl`, `lfs.url`, `.lfsconfig`, `git lfs env`, and the Git fetch URL.
pub async fn resolve_lfs_endpoint(
    runner: &GitCommandRunner,
    repo_path: &Path,
    remote: &str,
) -> (Option<String>, RemoteTransport, String) {
    // 1. Explicit remote.<remote>.lfsurl
    if !remote.is_empty() {
        let key = format!("remote.{remote}.lfsurl");
        if let Ok(out) = runner
            .run_read(repo_path, &["config", "--null", "--get", &key])
            .await
        {
            let val = String::from_utf8_lossy(&out.stdout)
                .trim_end_matches('\0')
                .trim()
                .to_string();
            if !val.is_empty() {
                let transport = classify_remote_transport(&val);
                return (Some(val), transport, key);
            }
        }
    }

    // 2. Global/local lfs.url
    if let Ok(out) = runner
        .run_read(repo_path, &["config", "--null", "--get", "lfs.url"])
        .await
    {
        let val = String::from_utf8_lossy(&out.stdout)
            .trim_end_matches('\0')
            .trim()
            .to_string();
        if !val.is_empty() {
            let transport = classify_remote_transport(&val);
            return (Some(val), transport, "lfs.url".into());
        }
    }

    let configured_remote_url = resolve_configured_remote_url(runner, repo_path, remote).await;

    // 3. `git lfs env` resolves .lfsconfig and default remote URLs accurately.
    if let Ok((Some(0), stdout, _)) = crate::lfs::capability::run_git_lfs_raw(
        runner,
        repo_path,
        &["env"],
        Duration::from_secs(10),
    )
    .await
    {
        let parsed = parse_lfs_env_output(&String::from_utf8_lossy(&stdout));
        if !remote.is_empty()
            && let Some((url, _)) = parsed.remote_endpoints.get(remote)
        {
            let transport = classify_remote_transport(url);
            return (
                Some(url.clone()),
                transport,
                format!("git lfs env ({remote})"),
            );
        }
        if let Some((url, _)) = parsed.default_endpoint {
            // Only use the default endpoint when there's no conflicting specific remote URL.
            if let Some(fetch_url) = configured_remote_url.as_deref() {
                let derived = if fetch_url.contains("://") {
                    format!("{}/info/lfs", fetch_url.trim_end_matches('/'))
                } else {
                    fetch_url.to_string()
                };
                if url.starts_with(derived.split('?').next().unwrap_or(&derived))
                    || remote == "origin"
                    || remote.is_empty()
                {
                    let transport = classify_remote_transport(&url);
                    return (Some(url), transport, "git lfs env".into());
                }
            } else {
                let transport = classify_remote_transport(&url);
                return (Some(url), transport, "git lfs env".into());
            }
        }
    }

    // 4. .lfsconfig fallback (works when Git LFS is not installed).
    let (_, lfsconfig_url, _) = crate::lfs::capability::read_lfsconfig_url(Some(repo_path));
    if let Some(url) = lfsconfig_url {
        let transport = classify_remote_transport(&url);
        return (Some(url), transport, ".lfsconfig".into());
    }

    // 5. Derive from configured Git remote URL (never echo an unconfigured remote name).
    if let Some(fetch_url) = configured_remote_url {
        let derived = if fetch_url.contains("://") {
            format!("{}/info/lfs", fetch_url.trim_end_matches('/'))
        } else {
            fetch_url
        };
        let transport = classify_remote_transport(&derived);
        return (Some(derived), transport, format!("remote.{remote}.url"));
    }

    (None, RemoteTransport::Other, "none".into())
}

/// Builds a human-safe `LfsProxyInfo` describing the effective proxy mode, endpoint, and limits.
pub fn describe_lfs_proxy_info(
    proxy_resolution: &ProxyConfigResolution,
    endpoint: Option<&str>,
    transport: RemoteTransport,
) -> LfsProxyInfo {
    let endpoint_display = endpoint.map(redact_text);
    let limitation = if endpoint.is_none() {
        None
    } else {
        match transport {
            RemoteTransport::Http | RemoteTransport::Https => None,
            RemoteTransport::Ssh => {
                Some("SSH LFS transfers bypass HTTP/HTTPS proxy settings.".into())
            }
            RemoteTransport::File | RemoteTransport::Local => {
                Some("Local/file:// LFS transfers do not use HTTP/HTTPS proxies.".into())
            }
            _ => Some(
                "Non-HTTP(S) LFS transfers do not support repository HTTP/HTTPS proxy overrides."
                    .into(),
            ),
        }
    };
    match proxy_resolution {
        ProxyConfigResolution::Valid(cfg) => LfsProxyInfo {
            mode: cfg.mode,
            source: match cfg.mode {
                ProxyMode::FollowSystem => "Follow system / Git config".into(),
                ProxyMode::Disabled => "Repository direct connection".into(),
                ProxyMode::Custom => "Repository custom proxy".into(),
            },
            url_display: cfg.url.as_deref().map(redact_text),
            endpoint_display,
            transport: Some(transport),
            invalid_reason: None,
            limitation,
        },
        ProxyConfigResolution::Invalid { reason } => LfsProxyInfo {
            mode: ProxyMode::FollowSystem,
            source: "Invalid saved configuration".into(),
            url_display: None,
            endpoint_display,
            transport: Some(transport),
            invalid_reason: Some(redact_text(reason)),
            limitation,
        },
    }
}

/// Builds a per-process proxy override specification for Git LFS commands.
///
/// Injects `-c http.proxy=...`, `-c remote.<remote>.proxy=...`, and matching
/// `-c http.<url>.proxy=...` keys (for both the LFS endpoint and the Git remote URL
/// plus their origins), and strips all HTTP/HTTPS/ALL/NO_PROXY env vars in `Disabled`
/// and `Custom` modes. Fails closed when the saved proxy config is invalid.
pub fn build_lfs_proxy_command_spec(
    proxy_resolution: &ProxyConfigResolution,
    remote: &str,
    git_remote_url: Option<&str>,
    lfs_endpoint_url: Option<&str>,
) -> Result<(ProxyCommandSpec, RemoteTransport)> {
    let effective_url = lfs_endpoint_url.or(git_remote_url).unwrap_or("");
    let transport = classify_remote_transport(effective_url);
    let git_is_http = git_remote_url.is_some_and(|u| classify_remote_transport(u).is_http());
    let lfs_is_http = transport.is_http();
    if !lfs_is_http && !git_is_http {
        return Ok((ProxyCommandSpec::default(), transport));
    }

    let config = match proxy_resolution {
        ProxyConfigResolution::Valid(cfg) => cfg,
        ProxyConfigResolution::Invalid { reason } => {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Cannot run HTTP(S) Git LFS operation because the saved proxy configuration is invalid or unsupported: {}. Open Network / Proxy Settings to update or reset it.",
                    redact_text(reason)
                ),
            });
        }
    };
    if config.mode == ProxyMode::FollowSystem {
        return Ok((ProxyCommandSpec::default(), transport));
    }

    let base_remote = if remote.is_empty() { "origin" } else { remote };
    let mut spec = build_proxy_command_spec(config, base_remote, true)?;

    let proxy_value = match config.mode {
        ProxyMode::Disabled => String::new(),
        ProxyMode::Custom => {
            let mut parts = parse_proxy_url(config.url.as_deref().unwrap_or(""))?;
            if parts.port.is_none() {
                let port = parts.effective_port();
                parts.normalized.push_str(&format!(":{port}"));
            }
            parts.normalized
        }
        ProxyMode::FollowSystem => return Ok((ProxyCommandSpec::default(), transport)),
    };

    let mut url_keys = BTreeSet::new();
    for url in [lfs_endpoint_url, git_remote_url].into_iter().flatten() {
        let base = url.split(['?', '#']).next().unwrap_or(url).trim();
        // Strip embedded userinfo before building config key.
        let safe_url = if let Some((scheme, rest)) = base.split_once("://") {
            let authority_end = rest.find('/').unwrap_or(rest.len());
            let authority = &rest[..authority_end];
            let path = &rest[authority_end..];
            if let Some((_, host)) = authority.rsplit_once('@') {
                format!("{scheme}://{host}{path}")
            } else {
                base.to_string()
            }
        } else {
            continue;
        };
        if !safe_url.chars().any(char::is_control) && !safe_url.contains('=') {
            url_keys.insert(safe_url.clone());
            url_keys.insert(safe_url.trim_end_matches('/').to_string());
            if let Some(origin) = http_origin_of(&safe_url) {
                url_keys.insert(origin);
            }
        }
    }
    for key_url in url_keys {
        if key_url.starts_with("http://") || key_url.starts_with("https://") {
            spec.config_args.push("-c".to_string());
            spec.config_args
                .push(format!("http.{key_url}.proxy={proxy_value}"));
        }
    }
    spec.env_remove = PROXY_ENV_VARS.to_vec();
    Ok((spec, transport))
}

/// Parses a single line written to `GIT_LFS_PROGRESS`:
/// `<direction> <files_done>/<files_total> <bytes_done>/<bytes_total> <path>`
pub fn parse_lfs_progress_file_line(task_id: &str, line: &str) -> Option<LfsProgress> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut parts = trimmed.splitn(4, ' ');
    let direction = parts.next()?;
    let files_part = parts.next()?;
    let bytes_part = parts.next()?;
    let path_part = parts.next().unwrap_or("");
    let stage = match direction {
        "download" => LfsTransferStage::Fetching,
        "upload" => LfsTransferStage::Fetching,
        "checkout" => LfsTransferStage::CheckingOut,
        _ => return None,
    };
    let (files_done, files_total) = files_part.split_once('/')?;
    let (bytes_done, bytes_total) = bytes_part.split_once('/')?;
    let files_done = files_done.parse::<u64>().ok()?;
    let files_total = files_total.parse::<u64>().ok()?;
    let bytes_done = bytes_done.parse::<u64>().ok()?;
    let bytes_total = bytes_total.parse::<u64>().ok()?;
    let percent = bytes_done
        .saturating_mul(100)
        .checked_div(bytes_total)
        .or_else(|| files_done.saturating_mul(100).checked_div(files_total))
        .map(|p| p.min(100) as u8);
    let label = if direction == "checkout" {
        "Checking out"
    } else if direction == "upload" {
        "Uploading"
    } else {
        "Downloading"
    };
    let message = if path_part.is_empty() {
        format!(
            "{label} {files_done}/{files_total} ({} / {})",
            format_bytes(bytes_done),
            format_bytes(bytes_total)
        )
    } else {
        format!(
            "{label} {files_done}/{files_total}: {} ({} / {})",
            redact_text(path_part),
            format_bytes(bytes_done),
            format_bytes(bytes_total)
        )
    };
    Some(LfsProgress {
        task_id: task_id.to_string(),
        stage,
        message: message.chars().take(512).collect(),
        files_done: Some(files_done),
        files_total: Some(files_total),
        bytes_done: Some(bytes_done),
        bytes_total: Some(bytes_total),
        speed_bytes_per_sec: None,
        percent,
    })
}

/// Parses a human-readable `git lfs` stderr progress line such as
/// `Downloading LFS objects:  50% (1/2), 50 MB | 12 MB/s`.
pub fn parse_lfs_stderr_progress(task_id: &str, line: &str) -> Option<LfsProgress> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let stage = if trimmed.starts_with("Checking out LFS objects") {
        LfsTransferStage::CheckingOut
    } else if trimmed.starts_with("Downloading LFS objects")
        || trimmed.starts_with("Uploading LFS objects")
    {
        LfsTransferStage::Fetching
    } else {
        return None;
    };
    let percent = trimmed.split_once('%').and_then(|(left, _)| {
        left.rsplit(|c: char| !c.is_ascii_digit())
            .next()?
            .parse::<u8>()
            .ok()
    });
    let (files_done, files_total) = trimmed
        .split_once('(')
        .and_then(|(_, rest)| rest.split_once(')'))
        .and_then(|(inner, _)| inner.split_once('/'))
        .map(|(a, b)| (a.trim().parse::<u64>().ok(), b.trim().parse::<u64>().ok()))
        .unwrap_or((None, None));
    Some(LfsProgress {
        task_id: task_id.to_string(),
        stage,
        message: redact_text(trimmed).chars().take(512).collect(),
        files_done,
        files_total,
        bytes_done: None,
        bytes_total: None,
        speed_bytes_per_sec: None,
        percent: percent.map(|p| p.min(100)),
    })
}

/// Classifies Git LFS error diagnostics into structured categories.
pub fn classify_lfs_error(
    stderr: &str,
    timed_out: bool,
    cancelled: bool,
) -> (LfsErrorKind, ErrorCode, String) {
    if cancelled {
        return (
            LfsErrorKind::TransferCancelled,
            ErrorCode::Cancelled,
            "Git LFS operation cancelled.".into(),
        );
    }
    if timed_out {
        return (
            LfsErrorKind::NetworkTimeout,
            ErrorCode::CommandFailed,
            "Git LFS transfer timed out while waiting for the server.".into(),
        );
    }
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("is not a git command") || lower.contains("cannot run git-lfs") {
        return (
            LfsErrorKind::GitLfsNotInstalled,
            ErrorCode::GitLfsNotInstalled,
            "Git LFS is not installed or unavailable on PATH.".into(),
        );
    }
    if lower.contains("no space left on device")
        || lower.contains("enospc")
        || lower.contains("disk full")
        || lower.contains("not enough space")
    {
        return (
            LfsErrorKind::DiskFull,
            ErrorCode::CommandFailed,
            "Insufficient disk space to complete the Git LFS transfer.".into(),
        );
    }
    if lower.contains("quota")
        || lower.contains("bandwidth")
        || lower.contains("storage limit")
        || lower.contains("exceeded its lfs budget")
        || lower.contains("insufficient storage")
        || lower.contains("status 507")
        || lower.contains("http 507")
    {
        return (
            LfsErrorKind::QuotaExceeded,
            ErrorCode::CommandFailed,
            "Git LFS storage or bandwidth quota exceeded on the remote server.".into(),
        );
    }
    if lower.contains("returned error: 407")
        || lower.contains("response 407")
        || lower.contains("http 407")
        || lower.contains("status 407")
        || lower.contains("proxy authentication required")
    {
        return (
            LfsErrorKind::ProxyAuthFailed,
            ErrorCode::AuthFailed,
            "Proxy authentication failed (HTTP 407). Configure a credential-less local forwarding proxy for NTLM environments.".into(),
        );
    }
    if lower.contains("proxyconnect")
        || lower.contains("connect tunnel failed")
        || lower.contains("could not resolve proxy")
        || (lower.contains("connection refused") && lower.contains("proxy"))
        || lower.contains("502 bad gateway")
        || lower.contains("503 service unavailable")
        || lower.contains("504 gateway timeout")
    {
        return (
            LfsErrorKind::ProxyConnectionFailed,
            ErrorCode::CommandFailed,
            "Could not connect through the configured HTTP/HTTPS proxy.".into(),
        );
    }
    if lower.contains("http 401")
        || lower.contains("status 401")
        || lower.contains("returned error: 401")
        || lower.contains("401 unauthorized")
        || lower.contains("http 403")
        || lower.contains("status 403")
        || lower.contains("returned error: 403")
        || lower.contains("403 forbidden")
        || lower.contains("authorization failed")
        || lower.contains("authentication failed")
        || lower.contains("forbidden")
        || lower.contains("access denied")
        || lower.contains("terminal prompts disabled")
        || lower.contains("could not read username")
        || lower.contains("invalid credentials")
    {
        return (
            LfsErrorKind::AuthenticationFailed,
            ErrorCode::AuthFailed,
            "Git LFS authentication or authorization failed. Verify credentials with your system Credential Manager or SSH agent.".into(),
        );
    }
    if lower.contains("object does not exist")
        || lower.contains("lfs object not found")
        || lower.contains("http 404")
        || lower.contains("status 404")
        || lower.contains("returned error: 404")
        || lower.contains("404 not found")
        || lower.contains("not found on server")
        || lower.contains("missing object")
    {
        let missing_local = lower.contains("does not exist in") || lower.contains("missing local");
        return if missing_local {
            (
                LfsErrorKind::ObjectMissing,
                ErrorCode::ObjectMissing,
                "Required Git LFS object is missing from the local cache.".into(),
            )
        } else {
            (
                LfsErrorKind::RemoteObjectNotFound,
                ErrorCode::ObjectMissing,
                "Required Git LFS object was not found on the remote server (HTTP 404).".into(),
            )
        };
    }
    if lower.contains("pointer")
        && (lower.contains("invalid") || lower.contains("corrupt") || lower.contains("parse"))
    {
        return (
            LfsErrorKind::InvalidPointer,
            ErrorCode::InvalidInput,
            "Encountered an invalid or corrupt Git LFS pointer.".into(),
        );
    }
    if lower.contains("hook") && (lower.contains("missing") || lower.contains("not found")) {
        return (
            LfsErrorKind::GitLfsNotConfigured,
            ErrorCode::GitLfsNotConfigured,
            "Git LFS pre-push hook is missing or not configured.".into(),
        );
    }
    if lower.contains("client.timeout")
        || lower.contains("deadline exceeded")
        || lower.contains("timed out")
        || lower.contains("i/o timeout")
    {
        return (
            LfsErrorKind::NetworkTimeout,
            ErrorCode::CommandFailed,
            "Git LFS network request timed out.".into(),
        );
    }
    if lower.contains("local changes") || lower.contains("would be overwritten") {
        return (
            LfsErrorKind::LocalChangesWouldBeOverwritten,
            ErrorCode::Conflict,
            "Local modifications prevent overwriting the working tree file.".into(),
        );
    }
    let first_line = stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("Git LFS command failed.");
    (
        LfsErrorKind::CommandFailed,
        ErrorCode::CommandFailed,
        redact_text(first_line),
    )
}

pub(crate) struct LfsCommandResult {
    pub success: bool,
    pub stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
}

async fn read_bounded_and_report(
    mut stream: impl AsyncRead + Unpin,
    task_id: &str,
    last_activity: &std::sync::Arc<std::sync::Mutex<Instant>>,
    mut report: impl FnMut(LfsProgress),
) -> std::io::Result<String> {
    let mut buf = [0u8; 8192];
    let mut line = Vec::new();
    let mut diagnostics = String::new();
    let mut oversized = false;
    let mut last_report = None::<Instant>;

    loop {
        let n = stream.read(&mut buf).await?;
        if n > 0
            && let Ok(mut at) = last_activity.lock()
        {
            *at = Instant::now();
        }
        for &b in buf[..n].iter().chain((n == 0).then_some(&b'\n')) {
            if !matches!(b, b'\r' | b'\n') {
                if line.len() < 16384 {
                    line.push(b);
                } else {
                    oversized = true;
                }
                continue;
            }
            let text = if std::mem::take(&mut oversized) {
                "[oversized Git LFS progress line omitted]".to_owned()
            } else {
                redact_text(String::from_utf8_lossy(&line).trim())
            };
            line.clear();
            if text.is_empty() {
                continue;
            }
            if let Some(ev) = parse_lfs_stderr_progress(task_id, &text) {
                let is_done = ev.percent == Some(100);
                if is_done || last_report.is_none_or(|t| t.elapsed() >= Duration::from_millis(80)) {
                    report(ev);
                    last_report = Some(Instant::now());
                }
            }
            if b == b'\n' || !text.contains('%') {
                diagnostics.push_str(&text);
                diagnostics.push('\n');
                if diagnostics.len() > MAX_STDERR_BYTES {
                    diagnostics.drain(..diagnostics.ceil_char_boundary(16384));
                }
            }
        }
        if n == 0 {
            return Ok(diagnostics);
        }
    }
}

struct TempProgressFile(std::path::PathBuf);

impl Drop for TempProgressFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Runs a Git LFS subcommand with proxy injection, `GIT_LFS_PROGRESS` monitoring,
/// stall + max timeouts, cancellation, and full process-tree cleanup.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_lfs_transfer_command(
    runner: &GitCommandRunner,
    repo_path: &Path,
    proxy_spec: &ProxyCommandSpec,
    lfs_args: &[String],
    extra_stdin: Option<&[u8]>,
    task_id: &str,
    stage: LfsTransferStage,
    stall_timeout: Duration,
    mut cancel: Option<watch::Receiver<bool>>,
    mut report: impl FnMut(LfsProgress) + Send,
) -> Result<LfsCommandResult> {
    if cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
        return Ok(LfsCommandResult {
            success: false,
            stderr: String::new(),
            timed_out: false,
            cancelled: true,
        });
    }

    let progress_guard = TempProgressFile(
        std::env::temp_dir().join(format!("tine-lfs-progress-{}.log", uuid::Uuid::new_v4())),
    );
    let progress_path = progress_guard.0.as_path();
    let _ = fs::write(progress_path, b"");
    let progress_path_str = progress_path.to_string_lossy().into_owned();

    let mut full_args = Vec::with_capacity(proxy_spec.config_args.len() + 1 + lfs_args.len());
    full_args.extend(proxy_spec.config_args.iter().cloned());
    full_args.push("lfs".into());
    full_args.extend(lfs_args.iter().cloned());

    let mut cmd = CommandWrap::with_new(runner.executable(), |cmd| {
        cmd.current_dir(repo_path)
            .args(&full_args)
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "never")
            .env("GIT_LFS_PROGRESS", &progress_path_str);
        for key in &proxy_spec.env_remove {
            cmd.env_remove(key);
        }
        cmd.stdin(if extra_stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    });
    cmd.wrap(KillOnDrop);
    #[cfg(unix)]
    cmd.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    cmd.wrap(process_wrap::tokio::CreationFlags(0x0800_0000))
        .wrap(process_wrap::tokio::JobObject);

    let display = format_command_for_log(
        runner.executable(),
        &full_args.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    let started = Instant::now();
    report(LfsProgress {
        task_id: task_id.to_string(),
        stage,
        message: "Starting Git LFS operation…".into(),
        files_done: None,
        files_total: None,
        bytes_done: None,
        bytes_total: None,
        speed_bytes_per_sec: None,
        percent: None,
    });

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            let msg = redact_text(&err.to_string());
            runner.log_store().record(
                Some(repo_path),
                display,
                None,
                started.elapsed(),
                &msg,
                false,
            );
            return Err(GitError::Io(err));
        }
    };

    if let Some(payload) = extra_stdin
        && let Some(mut stdin) = child.stdin().take()
    {
        use tokio::io::AsyncWriteExt;
        let _ = stdin.write_all(payload).await;
        let _ = stdin.shutdown().await;
    }

    let stderr = child
        .stderr()
        .take()
        .ok_or_else(|| GitError::Internal("Missing Git LFS stderr pipe".into()))?;
    let last_activity = std::sync::Arc::new(std::sync::Mutex::new(Instant::now()));
    let stderr_activity = std::sync::Arc::clone(&last_activity);
    let task_id_owned = task_id.to_string();

    let (prog_tx, mut prog_rx) = tokio::sync::mpsc::channel::<LfsProgress>(64);
    let stderr_prog_tx = prog_tx.clone();
    let stderr_task = tokio::spawn(async move {
        read_bounded_and_report(stderr, &task_id_owned, &stderr_activity, |ev| {
            let _ = stderr_prog_tx.try_send(ev);
        })
        .await
        .unwrap_or_default()
    });

    let mut file_offset = 0usize;
    let mut last_bytes: u64 = 0;
    let mut last_speed_at = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_millis(120));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    let mut timed_out = false;
    let mut cancelled = false;
    let mut exit_status = None;

    loop {
        tokio::select! {
            _ = wait_for_cancel(&mut cancel) => {
                cancelled = true;
                let _ = Box::into_pin(child.kill()).await;
                break;
            }
            Some(ev) = prog_rx.recv() => {
                report(ev);
            }
            status = child.wait() => {
                exit_status = status.ok();
                break;
            }
            _ = tick.tick() => {
                // Drain new lines written to GIT_LFS_PROGRESS
                if let Ok(bytes) = fs::read(progress_path)
                    && bytes.len() > file_offset
                {
                    let slice = &bytes[file_offset..];
                    if let Some(last_nl) = slice.iter().rposition(|b| *b == b'\n') {
                        let complete = &slice[..=last_nl];
                        file_offset += last_nl + 1;
                        if let Ok(mut at) = last_activity.lock() {
                            *at = Instant::now();
                        }
                        let chunk_text = String::from_utf8_lossy(complete);
                        if let Some(last_line) = chunk_text.lines().rev().find(|l| !l.trim().is_empty())
                            && let Some(mut ev) = parse_lfs_progress_file_line(task_id, last_line)
                        {
                            let elapsed_ms = last_speed_at.elapsed().as_millis() as u64;
                            if elapsed_ms >= 200
                                && let Some(done) = ev.bytes_done
                                && done >= last_bytes
                            {
                                ev.speed_bytes_per_sec = Some(((done - last_bytes) * 1000) / elapsed_ms);
                                last_bytes = done;
                                last_speed_at = Instant::now();
                            }
                            report(ev);
                        }
                    }
                }
                let idle = last_activity
                    .lock()
                    .map(|t| t.elapsed())
                    .unwrap_or(Duration::ZERO);
                if idle >= stall_timeout || started.elapsed() >= LFS_MAX_TRANSFER_TIMEOUT {
                    timed_out = true;
                    let _ = Box::into_pin(child.kill()).await;
                    break;
                }
            }
        }
    }

    drop(prog_tx);
    while let Ok(ev) = prog_rx.try_recv() {
        report(ev);
    }
    let stderr_text = match tokio::time::timeout(Duration::from_secs(2), stderr_task).await {
        Ok(Ok(s)) => redact_text(&s),
        _ => String::new(),
    };
    drop(progress_guard);

    let success = !cancelled && !timed_out && exit_status.is_some_and(|s| s.success());
    let exit_code = exit_status.and_then(|s| s.code());
    runner.log_store().record(
        Some(repo_path),
        display,
        exit_code,
        started.elapsed(),
        if cancelled {
            "Cancelled"
        } else if timed_out {
            "Timed out"
        } else {
            &stderr_text
        },
        success,
    );

    Ok(LfsCommandResult {
        success,
        stderr: stderr_text,
        timed_out,
        cancelled,
    })
}

/// Validates a remote name for LFS operations.
pub(crate) async fn ensure_lfs_remote(
    runner: &GitCommandRunner,
    repo_path: &Path,
    remote: &str,
) -> Result<()> {
    refs::check_name(runner, repo_path, "remotes", remote).await?;
    if !refs::list_remotes(runner, repo_path)
        .await?
        .iter()
        .any(|r| r.name == remote)
    {
        return Err(GitError::InvalidInput {
            message: format!("Remote '{remote}' is not configured in this repository."),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lfs_progress_file_and_stderr_lines() {
        let ev = parse_lfs_progress_file_line("t1", "download 1/3 524288/1048576 assets/big.bin")
            .unwrap();
        assert_eq!(ev.stage, LfsTransferStage::Fetching);
        assert_eq!(ev.files_done, Some(1));
        assert_eq!(ev.files_total, Some(3));
        assert_eq!(ev.bytes_done, Some(524_288));
        assert_eq!(ev.bytes_total, Some(1_048_576));
        assert_eq!(ev.percent, Some(50));

        let ev2 = parse_lfs_stderr_progress(
            "t2",
            "Checking out LFS objects:  75% (3/4), 3.0 MB | 2 MB/s",
        )
        .unwrap();
        assert_eq!(ev2.stage, LfsTransferStage::CheckingOut);
        assert_eq!(ev2.percent, Some(75));
        assert_eq!(ev2.files_done, Some(3));
        assert_eq!(ev2.files_total, Some(4));
    }

    #[test]
    fn classifies_lfs_error_categories_and_redacts_secrets() {
        assert_eq!(
            classify_lfs_error(
                "error: HTTP 407 Proxy Authentication Required",
                false,
                false
            )
            .0,
            LfsErrorKind::ProxyAuthFailed
        );
        assert_eq!(
            classify_lfs_error(
                "proxyconnect tcp: dial tcp 127.0.0.1:7890: refused",
                false,
                false
            )
            .0,
            LfsErrorKind::ProxyConnectionFailed
        );
        assert_eq!(
            classify_lfs_error("batch response: HTTP 401 Unauthorized", false, false).0,
            LfsErrorKind::AuthenticationFailed
        );
        assert_eq!(
            classify_lfs_error(
                "batch response: Repository exceeded its LFS budget",
                false,
                false
            )
            .0,
            LfsErrorKind::QuotaExceeded
        );
        assert_eq!(
            classify_lfs_error("write error: no space left on device", false, false).0,
            LfsErrorKind::DiskFull
        );
        assert_eq!(
            classify_lfs_error("Object does not exist on the server (404)", false, false).0,
            LfsErrorKind::RemoteObjectNotFound
        );
        assert_eq!(
            classify_lfs_error("", true, false).0,
            LfsErrorKind::NetworkTimeout
        );
        assert_eq!(
            classify_lfs_error("", false, true).0,
            LfsErrorKind::TransferCancelled
        );

        let (_, _, msg) = classify_lfs_error(
            "failed fetching https://user:supersecret@cdn.example.com/obj?X-Amz-Signature=deadbeef",
            false,
            false,
        );
        assert!(!msg.contains("supersecret"));
        assert!(!msg.contains("deadbeef"));
    }

    #[test]
    fn builds_lfs_proxy_spec_with_endpoint_and_remote_origins() {
        let res = ProxyConfigResolution::Valid(crate::cli::proxy::ProxyConfig::custom(
            "http://127.0.0.1:7890",
        ));
        let (spec, transport) = build_lfs_proxy_command_spec(
            &res,
            "origin",
            Some("http://127.0.0.1:8080/repo.git"),
            Some("http://127.0.0.1:9090/lfs/batch"),
        )
        .unwrap();
        assert_eq!(transport, RemoteTransport::Http);
        assert!(spec.proxy_applied);
        assert!(
            spec.config_args
                .contains(&"http.proxy=http://127.0.0.1:7890".to_string())
        );
        assert!(
            spec.config_args
                .contains(&"http.http://127.0.0.1:9090.proxy=http://127.0.0.1:7890".to_string())
        );
        assert!(
            spec.config_args
                .contains(&"http.http://127.0.0.1:8080.proxy=http://127.0.0.1:7890".to_string())
        );
        assert_eq!(spec.env_remove, PROXY_ENV_VARS);

        let invalid = ProxyConfigResolution::Invalid {
            reason: "bad".into(),
        };
        assert!(
            build_lfs_proxy_command_spec(
                &invalid,
                "origin",
                Some("http://127.0.0.1:8080/repo.git"),
                None,
            )
            .is_err()
        );

        let (ssh_spec, ssh_transport) = build_lfs_proxy_command_spec(
            &invalid,
            "origin",
            Some("git@github.com:org/repo.git"),
            Some("ssh://git@github.com/org/repo.git"),
        )
        .unwrap();
        assert_eq!(ssh_transport, RemoteTransport::Ssh);
        assert!(!ssh_spec.proxy_applied);
    }

    #[test]
    fn extracts_http_origin_without_userinfo() {
        assert_eq!(
            http_origin_of("https://user:pass@cdn.example.com:8443/path?sig=1").as_deref(),
            Some("https://cdn.example.com:8443")
        );
        assert_eq!(http_origin_of("ssh://git@github.com/a/b"), None);
    }
}
