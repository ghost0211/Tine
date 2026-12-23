use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use process_wrap::tokio::{CommandWrap, KillOnDrop};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::{oneshot, watch};

use super::proxy::{
    ProxyCommandSpec, ProxyConfig, ProxyConfigResolution, ProxyMode, ProxyUrlParts,
    RemoteTransport, build_proxy_command_spec, classify_remote_transport, redact_text,
    redact_url_credentials,
};
use super::{GitCommandRunner, classify_stderr, format_command_for_log, refs, wait_for_cancel};
use crate::error::{ErrorCode, GitError, Result};

/// Default timeout for read-only `git ls-remote` proxy connection tests.
pub const PROXY_TEST_TIMEOUT: Duration = Duration::from_secs(15);

const MAX_TEST_STDERR_BYTES: usize = 64 * 1024;

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SyncAction {
    Fetch {
        remote: String,
    },
    Pull {
        remote: String,
        local: String,
        branch: String,
    },
    Push {
        remote: String,
        local: String,
        branch: String,
        set_upstream: bool,
    },
}

impl SyncAction {
    pub fn remote_name(&self) -> &str {
        match self {
            Self::Fetch { remote } | Self::Pull { remote, .. } | Self::Push { remote, .. } => {
                remote
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub message: String,
    pub percent: Option<u8>,
}

/// Request payload for testing a draft or saved proxy configuration via `git ls-remote`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestRequest {
    pub remote: String,
    pub proxy: ProxyConfig,
}

/// Classified network error category returned by proxy connection tests and network diagnostics.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NetworkErrorKind {
    InvalidProxyUrl,
    ProxyConnectionFailed,
    ProxyAuthFailed,
    DnsResolutionFailed,
    Timeout,
    TlsError,
    AuthFailed,
    PermissionDenied,
    RepositoryNotFound,
    Cancelled,
    Unknown,
}

/// Read-only connection test outcome. Never includes raw remote ref listings or secrets.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub remote: String,
    pub remote_url_display: String,
    pub transport: RemoteTransport,
    pub effective_mode: ProxyMode,
    pub proxy_applied: bool,
    pub proxy_url_display: Option<String>,
    pub elapsed_ms: u64,
    pub empty_repository: bool,
    pub message: String,
    pub note: Option<String>,
    pub error_kind: Option<NetworkErrorKind>,
    pub command: Option<String>,
    pub stderr: Option<String>,
}

fn invalid(message: &str) -> GitError {
    GitError::InvalidInput {
        message: message.into(),
    }
}

fn display_url(url: &str) -> String {
    let base = url.split(['?', '#']).next().unwrap_or_default();
    let clean = redact_url_credentials(base);
    if base.len() != url.len() {
        format!("{clean}?…")
    } else {
        clean
    }
}

async fn ensure_configured_remote(
    runner: &GitCommandRunner,
    repo: &Path,
    remote: &str,
) -> Result<()> {
    refs::check_name(runner, repo, "remotes", remote).await?;
    if !refs::list_remotes(runner, repo)
        .await?
        .iter()
        .any(|item| item.name == remote)
    {
        return Err(invalid("Select a configured remote."));
    }
    Ok(())
}

/// Resolves the effective fetch URL for a configured remote (including `url.<base>.insteadOf`).
pub async fn resolve_fetch_url(
    runner: &GitCommandRunner,
    repo: &Path,
    remote: &str,
) -> Result<String> {
    let out = runner
        .run_read(repo, &["ls-remote", "--get-url", "--", remote])
        .await?;
    let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if url.is_empty() {
        return Err(invalid("The selected remote does not have a valid URL."));
    }
    Ok(url)
}

/// Resolves all effective push URLs for a configured remote (including `pushInsteadOf`).
pub async fn resolve_push_urls(
    runner: &GitCommandRunner,
    repo: &Path,
    remote: &str,
) -> Result<Vec<String>> {
    let out = runner
        .run_read(
            repo,
            &["remote", "get-url", "--push", "--all", "--", remote],
        )
        .await?;
    let urls: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect();
    if urls.is_empty() {
        return Err(invalid(
            "The selected remote does not have a valid push URL.",
        ));
    }
    Ok(urls)
}

impl SyncAction {
    async fn arguments(&self, runner: &GitCommandRunner, repo: &Path) -> Result<Vec<String>> {
        let remote = self.remote_name();
        ensure_configured_remote(runner, repo, remote).await?;
        let (local, branch) = match self {
            Self::Fetch { .. } => {
                return Ok(vec![
                    "fetch".into(),
                    "--progress".into(),
                    "--".into(),
                    remote.to_owned(),
                ]);
            }
            Self::Pull { local, branch, .. } | Self::Push { local, branch, .. } => (local, branch),
        };
        for name in [local, branch] {
            refs::check_name(runner, repo, "heads", name).await?;
        }
        let head = runner
            .run_read(repo, &["symbolic-ref", "--quiet", "HEAD"])
            .await?;
        let source = format!("refs/heads/{local}");
        if String::from_utf8_lossy(&head.stdout).trim() != source {
            return Err(invalid(
                "The current branch changed. Refresh and try again.",
            ));
        }
        let dest = format!("refs/heads/{branch}");
        if let Self::Push { set_upstream, .. } = self {
            let mut args = vec![
                "push".into(),
                "--progress".into(),
                "--no-follow-tags".into(),
            ];
            if *set_upstream {
                args.push("--set-upstream".into());
            }
            args.extend(["--".into(), remote.to_owned(), format!("{source}:{dest}")]);
            Ok(args)
        } else {
            Ok(vec![
                "pull".into(),
                "--progress".into(),
                "--ff-only".into(),
                "--no-rebase".into(),
                "--no-autostash".into(),
                "--".into(),
                remote.to_owned(),
                dest,
            ])
        }
    }
}

fn parse_progress(message: &str) -> Progress {
    let percent = message
        .split_once('%')
        .and_then(|(s, _)| {
            s.rsplit(|c: char| !c.is_ascii_digit())
                .next()?
                .parse::<u8>()
                .ok()
        })
        .filter(|n| *n <= 100);
    Progress {
        message: message.chars().take(512).collect(),
        percent,
    }
}

// Git overwrites progress lines with CR. Keep diagnostics while bounding IPC traffic and memory.
pub(crate) async fn read_progress(
    mut stream: impl AsyncRead + Unpin,
    mut report: impl FnMut(Progress),
) -> std::io::Result<String> {
    let mut buf = [0; 8192];
    let mut line = Vec::new();
    let mut diagnostics = String::new();
    let mut oversized = false;
    let mut last = None::<Instant>;
    loop {
        let n = stream.read(&mut buf).await?;
        for &b in buf[..n].iter().chain((n == 0).then_some(&b'\n')) {
            if !matches!(b, b'\r' | b'\n') {
                if line.len() < 16384 {
                    line.push(b);
                } else {
                    oversized = true;
                }
                continue;
            }
            // The trailing @host may be outside the retained prefix.
            let text = if std::mem::take(&mut oversized) {
                "[oversized Git progress line omitted]".to_owned()
            } else {
                redact_text(String::from_utf8_lossy(&line).trim())
            };
            line.clear();
            if text.is_empty() {
                continue;
            }
            let event = parse_progress(&text);
            if last.is_none_or(|at| at.elapsed() >= Duration::from_millis(80))
                || event.percent == Some(100)
            {
                report(event);
                last = Some(Instant::now());
            }
            if b == b'\n' || !text.contains('%') {
                diagnostics.push_str(&text);
                diagnostics.push('\n');
                if diagnostics.len() > 65536 {
                    diagnostics.drain(..diagnostics.ceil_char_boundary(16384));
                }
            }
        }
        if n == 0 {
            return Ok(diagnostics);
        }
    }
}

async fn read_stdout_has_content(mut stream: impl AsyncRead + Unpin) -> std::io::Result<bool> {
    let mut buf = [0u8; 8192];
    let mut has_content = false;
    loop {
        let n = stream.read(&mut buf).await?;
        if n == 0 {
            return Ok(has_content);
        }
        if !has_content && buf[..n].iter().any(|b| !b.is_ascii_whitespace()) {
            has_content = true;
        }
    }
}

async fn read_bounded_stderr(mut stream: impl AsyncRead + Unpin) -> std::io::Result<String> {
    let mut buf = [0u8; 8192];
    let mut collected = Vec::new();
    let mut truncated = false;
    loop {
        let n = stream.read(&mut buf).await?;
        if n == 0 {
            if truncated {
                let end = collected.iter().rposition(|b| matches!(*b, b'\r' | b'\n'));
                collected.truncate(end.map_or(0, |index| index + 1));
                collected.extend_from_slice(b"[truncated Git diagnostics]");
            }
            return Ok(redact_text(&String::from_utf8_lossy(&collected)));
        }
        truncated |= collected.len() + n > MAX_TEST_STDERR_BYTES;
        if collected.len() < MAX_TEST_STDERR_BYTES {
            let remaining = MAX_TEST_STDERR_BYTES - collected.len();
            collected.extend_from_slice(&buf[..n.min(remaining)]);
        }
    }
}

fn error_mentions_proxy(lower_stderr: &str, custom_proxy: Option<&ProxyUrlParts>) -> bool {
    let Some(proxy) = custom_proxy else {
        return false;
    };
    let host_lower = proxy.host.to_ascii_lowercase();
    let port_str = format!("port {}", proxy.effective_port());
    lower_stderr.contains(&host_lower) && lower_stderr.contains(&port_str)
}

/// Classifies a Git network failure using multiple signals from stderr, exit context, and proxy target.
pub fn classify_network_error(
    stderr: &str,
    timed_out: bool,
    cancelled: bool,
    custom_proxy: Option<&ProxyUrlParts>,
) -> (NetworkErrorKind, ErrorCode, String) {
    if cancelled {
        return (
            NetworkErrorKind::Cancelled,
            ErrorCode::Cancelled,
            "Connection test cancelled.".into(),
        );
    }
    if timed_out {
        return (
            NetworkErrorKind::Timeout,
            ErrorCode::CommandFailed,
            "Network request timed out before the remote responded.".into(),
        );
    }
    let lower = stderr.to_ascii_lowercase();

    // 407 Proxy Authentication Required
    if lower.contains("returned error: 407")
        || lower.contains("response 407")
        || lower.contains("proxy authentication required")
        || lower.contains("http 407")
        || lower.contains("407 proxy")
    {
        return (
            NetworkErrorKind::ProxyAuthFailed,
            ErrorCode::AuthFailed,
            "Proxy authentication failed (HTTP 407). If your network uses NTLM, point Tine at a credential-less local forwarding proxy.".into(),
        );
    }

    // DNS failure resolving the proxy host itself
    if lower.contains("could not resolve proxy") || lower.contains("couldn't resolve proxy") {
        return (
            NetworkErrorKind::DnsResolutionFailed,
            ErrorCode::CommandFailed,
            "Could not resolve the proxy hostname (DNS failure). Check the proxy address.".into(),
        );
    }

    // Proxy connection or CONNECT tunnel failure
    let proxy_targeted = error_mentions_proxy(&lower, custom_proxy);
    if (proxy_targeted
        && (lower.contains("failed to connect")
            || lower.contains("couldn't connect")
            || lower.contains("connection refused")
            || lower.contains("connection reset")))
        || lower.contains("connect tunnel failed")
        || lower.contains("proxy connect aborted")
        || lower.contains("failed to receive connect response")
        || lower.contains("received http code 502 from proxy")
        || lower.contains("received http code 503 from proxy")
        || lower.contains("received http code 504 from proxy")
    {
        return (
            NetworkErrorKind::ProxyConnectionFailed,
            ErrorCode::CommandFailed,
            "Could not connect through the HTTP/HTTPS proxy. Verify the proxy is running and reachable.".into(),
        );
    }

    // DNS failure resolving remote host
    if lower.contains("could not resolve host")
        || lower.contains("couldn't resolve host")
        || lower.contains("name or service not known")
        || lower.contains("temporary failure in name resolution")
        || lower.contains("no such host")
    {
        return (
            NetworkErrorKind::DnsResolutionFailed,
            ErrorCode::CommandFailed,
            "Could not resolve the remote hostname (DNS failure).".into(),
        );
    }

    // Timeout reported by curl/git/ssh
    if lower.contains("operation timed out")
        || lower.contains("connection timed out")
        || lower.contains("timed out after")
    {
        return (
            NetworkErrorKind::Timeout,
            ErrorCode::CommandFailed,
            "Network request timed out before the remote responded.".into(),
        );
    }

    // TLS / certificate errors
    if lower.contains("ssl certificate problem")
        || lower.contains("certificate verify failed")
        || lower.contains("self signed certificate")
        || lower.contains("self-signed certificate")
        || lower.contains("unable to get local issuer certificate")
        || lower.contains("server certificate verification failed")
        || lower.contains("gnutls_handshake")
        || (lower.contains("schannel:")
            && (lower.contains("cert") || lower.contains("trust") || lower.contains("sec_e_")))
        || (lower.contains("tls") && lower.contains("handshake"))
    {
        return (
            NetworkErrorKind::TlsError,
            ErrorCode::CommandFailed,
            "TLS certificate verification failed. Tine never disables certificate verification; check your system trust store or Git sslCAInfo configuration.".into(),
        );
    }

    // Repository not found (404 or missing path)
    if (lower.contains("repository") && lower.contains("not found"))
        || lower.contains("returned error: 404")
        || lower.contains("does not appear to be a git repository")
    {
        return (
            NetworkErrorKind::RepositoryNotFound,
            ErrorCode::CommandFailed,
            "Remote repository was not found (HTTP 404 or invalid path).".into(),
        );
    }

    // Permission denied / forbidden (403)
    if lower.contains("returned error: 403")
        || lower.contains("you are not allowed")
        || lower.contains("forbidden")
        || (lower.contains("access denied") && !lower.contains("http basic"))
    {
        return (
            NetworkErrorKind::PermissionDenied,
            ErrorCode::AuthFailed,
            "Access to the remote repository was denied (HTTP 403 or insufficient permissions)."
                .into(),
        );
    }

    // Remote authentication failure (401 / credentials / SSH publickey)
    if lower.contains("authentication failed")
        || lower.contains("returned error: 401")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("terminal prompts disabled")
        || lower.contains("permission denied (publickey")
        || lower.contains("invalid username or password")
        || lower.contains("http basic: access denied")
    {
        return (
            NetworkErrorKind::AuthFailed,
            ErrorCode::AuthFailed,
            "Remote authentication failed. Configure your system Git Credential Manager or SSH agent.".into(),
        );
    }

    // Generic proxy-side connect failure when a custom proxy was active
    if custom_proxy.is_some()
        && (lower.contains("failed to connect") || lower.contains("couldn't connect to server"))
    {
        return (
            NetworkErrorKind::ProxyConnectionFailed,
            ErrorCode::CommandFailed,
            "Could not connect through the configured proxy. Verify the proxy host, port, and status.".into(),
        );
    }

    let first_line = stderr
        .lines()
        .find(|line| line.starts_with("fatal:") || line.starts_with("error:"))
        .or_else(|| stderr.lines().find(|line| !line.trim().is_empty()))
        .unwrap_or("Git network operation failed.")
        .trim()
        .to_owned();
    let (code, _) = classify_stderr(stderr);
    (NetworkErrorKind::Unknown, code, redact_text(&first_line))
}

pub(crate) fn spawn_network_command(
    runner: &GitCommandRunner,
    repo: &Path,
    proxy_spec: &ProxyCommandSpec,
    subcommand_args: &[String],
    extra_envs: &[(&str, &str)],
    capture_stdout: bool,
) -> (Vec<String>, CommandWrap) {
    let mut full_args = Vec::with_capacity(proxy_spec.config_args.len() + subcommand_args.len());
    full_args.extend(proxy_spec.config_args.iter().cloned());
    full_args.extend(subcommand_args.iter().cloned());

    let mut cmd = CommandWrap::with_new(runner.executable(), |cmd| {
        cmd.current_dir(repo)
            .args(&full_args)
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .env("GIT_TERMINAL_PROMPT", "0");
        for (key, value) in extra_envs {
            cmd.env(key, value);
        }
        for key in &proxy_spec.env_remove {
            cmd.env_remove(key);
        }
        cmd.stdin(Stdio::null())
            .stdout(if capture_stdout {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stderr(Stdio::piped());
    });
    cmd.wrap(KillOnDrop);
    #[cfg(unix)]
    cmd.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    cmd.wrap(process_wrap::tokio::CreationFlags(0x0800_0000))
        .wrap(process_wrap::tokio::JobObject);

    (full_args, cmd)
}

/// Runs Fetch, Pull, or Push using the repository's default `FollowSystem` proxy mode.
pub async fn sync(
    runner: &GitCommandRunner,
    repo: &Path,
    action: &SyncAction,
    cancel: oneshot::Receiver<()>,
    report: impl FnMut(Progress),
) -> Result<()> {
    let resolution = ProxyConfigResolution::Valid(ProxyConfig::follow_system());
    sync_with_proxy(runner, repo, action, &resolution, cancel, report).await
}

/// Runs Fetch, Pull, or Push with an explicit snapshot of the repository's proxy configuration.
pub async fn sync_with_proxy(
    runner: &GitCommandRunner,
    repo: &Path,
    action: &SyncAction,
    proxy_resolution: &ProxyConfigResolution,
    mut cancel: oneshot::Receiver<()>,
    report: impl FnMut(Progress),
) -> Result<()> {
    let (args, is_http, git_urls, lfs_endpoint) = tokio::select! {
        biased;
        _ = &mut cancel => return Err(GitError::Cancelled),
        prepared = async {
            let args = action.arguments(runner, repo).await?;
            let remote = action.remote_name();
            let git_urls = match action {
                SyncAction::Push { .. } => resolve_push_urls(runner, repo, remote).await?,
                SyncAction::Fetch { .. } | SyncAction::Pull { .. } => {
                    vec![resolve_fetch_url(runner, repo, remote).await?]
                }
            };
            let is_http = git_urls
                .iter()
                .any(|url| classify_remote_transport(url).is_http());
            let (lfs_ep, lfs_transport, _) =
                crate::lfs::network::resolve_lfs_endpoint(runner, repo, remote).await;
            let lfs_http = lfs_transport.is_http();
            Ok::<_, GitError>((args, is_http || lfs_http, git_urls, lfs_ep))
        } => prepared?,
    };

    let proxy_spec = if is_http {
        match proxy_resolution {
            ProxyConfigResolution::Valid(config) => {
                let mut spec = build_proxy_command_spec(config, action.remote_name(), true)?;
                if config.mode != ProxyMode::FollowSystem {
                    let proxy_val = spec
                        .custom_proxy
                        .as_ref()
                        .map(|p| p.normalized.clone())
                        .unwrap_or_default();
                    let mut url_keys = std::collections::BTreeSet::new();
                    for u in git_urls
                        .iter()
                        .map(String::as_str)
                        .chain(lfs_endpoint.as_deref())
                    {
                        let base = u.split(['?', '#']).next().unwrap_or(u).trim();
                        if !base.starts_with("http://") && !base.starts_with("https://") {
                            continue;
                        }
                        if base.chars().any(char::is_control) || base.contains('=') {
                            continue;
                        }
                        // Strip any embedded userinfo before constructing `-c http.<url>.proxy`.
                        if let Some((scheme, rest)) = base.split_once("://") {
                            let auth_end = rest.find('/').unwrap_or(rest.len());
                            let auth = &rest[..auth_end];
                            let tail = &rest[auth_end..];
                            let clean_auth = auth.rsplit_once('@').map_or(auth, |(_, h)| h);
                            let safe = format!("{scheme}://{clean_auth}{tail}");
                            url_keys.insert(safe.trim_end_matches('/').to_string());
                            url_keys.insert(safe);
                            if let Some(origin) = crate::lfs::network::http_origin_of(base) {
                                url_keys.insert(origin);
                            }
                        }
                    }
                    for key_url in url_keys {
                        spec.config_args.push("-c".to_string());
                        spec.config_args
                            .push(format!("http.{key_url}.proxy={proxy_val}"));
                    }
                }
                spec
            }
            ProxyConfigResolution::Invalid { reason } => {
                return Err(GitError::InvalidInput {
                    message: format!(
                        "Cannot run HTTP(S) network operation because the saved proxy configuration is invalid or unsupported: {reason} Open Network / Proxy Settings to update or reset it."
                    ),
                });
            }
        }
    } else {
        ProxyCommandSpec::default()
    };

    let (full_args, mut cmd) = spawn_network_command(runner, repo, &proxy_spec, &args, &[], false);
    let display = format_command_for_log(
        runner.executable(),
        &full_args.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    let start = Instant::now();
    let outcome = async {
        let mut child = cmd.spawn()?;
        let stderr = child
            .stderr()
            .take()
            .ok_or_else(|| GitError::Internal("Missing git stderr".into()))?;
        tokio::select! {
            result = async { tokio::try_join!(child.wait(), read_progress(stderr, report)) } => Ok(result?),
            _ = cancel => {
                let _ = Box::into_pin(child.kill()).await;
                Err(GitError::Cancelled)
            }
        }
    }
    .await;
    let (status, stderr) = match outcome {
        Ok(value) => value,
        Err(err) => {
            runner.log_store().record(
                Some(repo),
                display,
                None,
                start.elapsed(),
                &err.to_string(),
                false,
            );
            return Err(err);
        }
    };
    let redacted_stderr = redact_text(&stderr);
    runner.log_store().record(
        Some(repo),
        display.clone(),
        status.code(),
        start.elapsed(),
        &redacted_stderr,
        status.success(),
    );
    if status.success() {
        return Ok(());
    }
    let (kind, code, classified_message) = classify_network_error(
        &redacted_stderr,
        false,
        false,
        proxy_spec.custom_proxy.as_ref(),
    );
    let (_, fallback_retryable) = classify_stderr(&redacted_stderr);
    let retryable = fallback_retryable
        || matches!(
            kind,
            NetworkErrorKind::Timeout | NetworkErrorKind::ProxyConnectionFailed
        );
    Err(GitError::CommandFailed {
        code,
        message: classified_message,
        command: display,
        exit_code: status.code(),
        stderr: redacted_stderr,
        retryable,
    })
}

/// Tests connectivity to a configured remote using read-only `git ls-remote` with the default timeout.
pub async fn test_proxy_connection(
    runner: &GitCommandRunner,
    repo: &Path,
    request: &ProxyTestRequest,
    cancel: Option<watch::Receiver<bool>>,
) -> Result<ProxyTestResult> {
    test_proxy_connection_with_timeout(runner, repo, request, PROXY_TEST_TIMEOUT, cancel).await
}

/// Tests connectivity to a configured remote using read-only `git ls-remote` and an explicit timeout.
pub async fn test_proxy_connection_with_timeout(
    runner: &GitCommandRunner,
    repo: &Path,
    request: &ProxyTestRequest,
    test_timeout: Duration,
    mut cancel: Option<watch::Receiver<bool>>,
) -> Result<ProxyTestResult> {
    let started = Instant::now();
    let effective_url = tokio::select! {
        biased;
        _ = wait_for_cancel(&mut cancel) => return Err(GitError::Cancelled),
        _ = tokio::time::sleep(test_timeout) => return Err(GitError::Io(
            std::io::Error::new(std::io::ErrorKind::TimedOut, "Connection test timed out resolving the remote.")
        )),
        url = async {
            ensure_configured_remote(runner, repo, &request.remote).await?;
            resolve_fetch_url(runner, repo, &request.remote).await
        } => url?,
    };
    let remote_url_display = display_url(&effective_url);
    let transport = classify_remote_transport(&effective_url);
    let (proxy_spec, note) = if transport.is_http() {
        match build_proxy_command_spec(&request.proxy, &request.remote, true) {
            Ok(spec) => (spec, None),
            Err(err) => {
                return Ok(ProxyTestResult {
                    ok: false,
                    remote: request.remote.clone(),
                    remote_url_display,
                    transport,
                    effective_mode: request.proxy.mode,
                    proxy_applied: false,
                    proxy_url_display: None,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                    empty_repository: false,
                    message: redact_text(&err.to_string()),
                    note: None,
                    error_kind: Some(NetworkErrorKind::InvalidProxyUrl),
                    command: None,
                    stderr: None,
                });
            }
        }
    } else {
        (
            ProxyCommandSpec::default(),
            Some(format!(
                "HTTP/HTTPS proxy settings do not apply to {} remotes. Tested using Git's default transport without proxy injection.",
                transport.display_name()
            )),
        )
    };

    let proxy_url_display = proxy_spec
        .custom_proxy
        .as_ref()
        .map(|parts| parts.normalized.clone());
    let subcommand_args = vec!["ls-remote".into(), "--".into(), request.remote.clone()];
    let (full_args, mut cmd) = spawn_network_command(
        runner,
        repo,
        &proxy_spec,
        &subcommand_args,
        &[("GIT_OPTIONAL_LOCKS", "0"), ("GCM_INTERACTIVE", "never")],
        true,
    );
    let display = format_command_for_log(
        runner.executable(),
        &full_args.iter().map(String::as_str).collect::<Vec<_>>(),
    );

    enum WaitOutcome {
        Finished(std::io::Result<(std::process::ExitStatus, bool, String)>),
        TimedOut,
        Cancelled,
    }

    let mut child = cmd.spawn().map_err(|err| {
        let err_str = redact_text(&err.to_string());
        runner.log_store().record(
            Some(repo),
            display.clone(),
            None,
            started.elapsed(),
            &err_str,
            false,
        );
        if err.kind() == std::io::ErrorKind::NotFound {
            GitError::GitNotFound { detail: err_str }
        } else {
            GitError::Io(err)
        }
    })?;

    let stdout = child
        .stdout()
        .take()
        .ok_or_else(|| GitError::Internal("Missing git stdout".into()))?;
    let stderr = child
        .stderr()
        .take()
        .ok_or_else(|| GitError::Internal("Missing git stderr".into()))?;

    let wait_outcome = tokio::select! {
        result = async {
            tokio::try_join!(
                child.wait(),
                read_stdout_has_content(stdout),
                read_bounded_stderr(stderr),
            )
        } => WaitOutcome::Finished(result),
        _ = tokio::time::sleep(test_timeout.saturating_sub(started.elapsed())) => WaitOutcome::TimedOut,
        _ = wait_for_cancel(&mut cancel) => WaitOutcome::Cancelled,
    };

    let elapsed_ms = started.elapsed().as_millis() as u64;
    match wait_outcome {
        WaitOutcome::TimedOut => {
            let _ = Box::into_pin(child.kill()).await;
            let (kind, _, message) =
                classify_network_error("", true, false, proxy_spec.custom_proxy.as_ref());
            let detail = format!(
                "Connection test timed out after {}s",
                test_timeout.as_secs()
            );
            runner.log_store().record(
                Some(repo),
                display.clone(),
                None,
                started.elapsed(),
                &detail,
                false,
            );
            Ok(ProxyTestResult {
                ok: false,
                remote: request.remote.clone(),
                remote_url_display,
                transport,
                effective_mode: request.proxy.mode,
                proxy_applied: proxy_spec.proxy_applied,
                proxy_url_display,
                elapsed_ms,
                empty_repository: false,
                message,
                note,
                error_kind: Some(kind),
                command: Some(display),
                stderr: Some(detail),
            })
        }
        WaitOutcome::Cancelled => {
            let _ = Box::into_pin(child.kill()).await;
            let (kind, _, message) =
                classify_network_error("", false, true, proxy_spec.custom_proxy.as_ref());
            runner.log_store().record(
                Some(repo),
                display.clone(),
                None,
                started.elapsed(),
                &message,
                false,
            );
            Ok(ProxyTestResult {
                ok: false,
                remote: request.remote.clone(),
                remote_url_display,
                transport,
                effective_mode: request.proxy.mode,
                proxy_applied: proxy_spec.proxy_applied,
                proxy_url_display,
                elapsed_ms,
                empty_repository: false,
                message,
                note,
                error_kind: Some(kind),
                command: Some(display),
                stderr: None,
            })
        }
        WaitOutcome::Finished(Err(err)) => {
            let detail = redact_text(&err.to_string());
            runner.log_store().record(
                Some(repo),
                display.clone(),
                None,
                started.elapsed(),
                &detail,
                false,
            );
            Err(GitError::Io(err))
        }
        WaitOutcome::Finished(Ok((status, has_refs, raw_stderr))) => {
            let redacted_stderr = redact_text(&raw_stderr);
            let succeeded = status.success();
            runner.log_store().record(
                Some(repo),
                display.clone(),
                status.code(),
                started.elapsed(),
                if succeeded { "" } else { &redacted_stderr },
                succeeded,
            );
            if succeeded {
                let empty_repository = !has_refs;
                let message = if empty_repository {
                    "Connection succeeded (remote repository is empty).".into()
                } else {
                    "Connection succeeded.".into()
                };
                return Ok(ProxyTestResult {
                    ok: true,
                    remote: request.remote.clone(),
                    remote_url_display,
                    transport,
                    effective_mode: request.proxy.mode,
                    proxy_applied: proxy_spec.proxy_applied,
                    proxy_url_display,
                    elapsed_ms,
                    empty_repository,
                    message,
                    note,
                    error_kind: None,
                    command: Some(display),
                    stderr: None,
                });
            }
            let (kind, _, message) = classify_network_error(
                &redacted_stderr,
                false,
                false,
                proxy_spec.custom_proxy.as_ref(),
            );
            Ok(ProxyTestResult {
                ok: false,
                remote: request.remote.clone(),
                remote_url_display,
                transport,
                effective_mode: request.proxy.mode,
                proxy_applied: proxy_spec.proxy_applied,
                proxy_url_display,
                elapsed_ms,
                empty_repository: false,
                message,
                note,
                error_kind: Some(kind),
                command: Some(display),
                stderr: if redacted_stderr.trim().is_empty() {
                    None
                } else {
                    Some(redacted_stderr)
                },
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::proxy::parse_proxy_url;

    #[tokio::test]
    async fn progress_handles_cr_lf_secrets_and_partial_final_line() {
        let mut events = vec![];
        let text = read_progress(
            &b"Receiving objects:  32% (8/25)\rReceiving objects: 100% (25/25)\r\nfatal: https://me:secret@host/repo?token=private\r\nlast line"[..],
            |p| events.push(p),
        )
        .await
        .unwrap();
        assert_eq!(events[0].percent, Some(32));
        assert_eq!(events[1].percent, Some(100));
        assert!(!text.contains("secret") && !text.contains("private"));
        assert!(text.contains("fatal:") && text.contains("last line"));
    }

    #[tokio::test]
    async fn diagnostic_limits_never_return_a_partial_credential() {
        let oversized = format!(
            "http://user:TOPSECRET{}@host",
            "a".repeat(MAX_TEST_STDERR_BYTES)
        );
        let mut events = vec![];
        let progress = read_progress(oversized.as_bytes(), |p| events.push(p))
            .await
            .unwrap();
        assert!(!events[0].message.contains("TOPSECRET"));
        assert!(!progress.contains("TOPSECRET"));
        let stderr = read_bounded_stderr(oversized.as_bytes()).await.unwrap();
        assert!(!stderr.contains("TOPSECRET"));
    }

    #[test]
    fn classifies_all_network_error_categories() {
        let proxy = parse_proxy_url("http://127.0.0.1:7890").unwrap();

        let (k, code, _) = classify_network_error(
            "fatal: unable to access 'http://x/r.git/': The requested URL returned error: 407",
            false,
            false,
            Some(&proxy),
        );
        assert_eq!(k, NetworkErrorKind::ProxyAuthFailed);
        assert_eq!(code, ErrorCode::AuthFailed);

        let (k, _, _) = classify_network_error(
            "fatal: unable to access 'https://x/r.git/': CONNECT tunnel failed, response 407",
            false,
            false,
            Some(&proxy),
        );
        assert_eq!(k, NetworkErrorKind::ProxyAuthFailed);

        let (k, _, _) = classify_network_error(
            "fatal: unable to access 'https://x/r.git/': Failed to connect to 127.0.0.1 port 7890 after 0 ms: Couldn't connect to server",
            false,
            false,
            Some(&proxy),
        );
        assert_eq!(k, NetworkErrorKind::ProxyConnectionFailed);

        let (k, _, _) = classify_network_error(
            "fatal: unable to access 'https://x/r.git/': Could not resolve proxy: proxy.invalid",
            false,
            false,
            Some(&proxy),
        );
        assert_eq!(k, NetworkErrorKind::DnsResolutionFailed);

        let (k, _, _) = classify_network_error(
            "fatal: unable to access 'https://x/r.git/': Could not resolve host: repo.invalid",
            false,
            false,
            None,
        );
        assert_eq!(k, NetworkErrorKind::DnsResolutionFailed);

        let (k, _, _) = classify_network_error("", true, false, Some(&proxy));
        assert_eq!(k, NetworkErrorKind::Timeout);

        let (k, _, _) = classify_network_error(
            "fatal: unable to access 'https://x/r.git/': SSL certificate problem: self-signed certificate",
            false,
            false,
            None,
        );
        assert_eq!(k, NetworkErrorKind::TlsError);

        let (k, code, _) = classify_network_error(
            "fatal: Authentication failed for 'https://x/r.git/'",
            false,
            false,
            None,
        );
        assert_eq!(k, NetworkErrorKind::AuthFailed);
        assert_eq!(code, ErrorCode::AuthFailed);

        let (k, _, _) = classify_network_error(
            "remote: Forbidden\nfatal: unable to access 'https://x/r.git/': The requested URL returned error: 403",
            false,
            false,
            None,
        );
        assert_eq!(k, NetworkErrorKind::PermissionDenied);

        let (k, _, _) = classify_network_error(
            "fatal: repository 'https://x/missing.git/' not found",
            false,
            false,
            None,
        );
        assert_eq!(k, NetworkErrorKind::RepositoryNotFound);

        let (k, code, _) = classify_network_error("", false, true, None);
        assert_eq!(k, NetworkErrorKind::Cancelled);
        assert_eq!(code, ErrorCode::Cancelled);
    }

    #[tokio::test]
    async fn stdout_helper_detects_empty_vs_non_empty_without_buffering() {
        assert!(!read_stdout_has_content(&b""[..]).await.unwrap());
        assert!(!read_stdout_has_content(&b"  \n\t "[..]).await.unwrap());
        assert!(
            read_stdout_has_content(&b"abc\trefs/heads/main\n"[..])
                .await
                .unwrap()
        );
    }
}
