use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;
use tokio::time::timeout;

use crate::cli::GitCommandRunner;
use crate::cli::proxy::{classify_remote_transport, redact_text};
use crate::error::Result;
use crate::lfs::types::{
    LfsCapabilities, LfsCapabilityState, LfsConfigScope, LfsEndpointInfo, LfsEnvironment,
    LfsHookState, LfsInstallGuidance, MIN_LFS_MAJOR, MIN_LFS_MINOR, MIN_LFS_VERSION_STR,
};

const LFS_DETECT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_HOOK_READ_BYTES: u64 = 64 * 1024;
const MAX_LFSCONFIG_BYTES: u64 = 64 * 1024;

/// Cached result of `git lfs version` for a specific Git executable path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LfsVersionProbe {
    pub installed: bool,
    pub state: LfsCapabilityState,
    pub version_raw: Option<String>,
    pub major: Option<u32>,
    pub minor: Option<u32>,
    pub patch: Option<u32>,
    pub supported: bool,
    pub capabilities: LfsCapabilities,
    pub diagnostic: Option<String>,
}

impl LfsVersionProbe {
    pub fn not_installed(diagnostic: impl Into<String>) -> Self {
        Self {
            installed: false,
            state: LfsCapabilityState::NotInstalled,
            version_raw: None,
            major: None,
            minor: None,
            patch: None,
            supported: false,
            capabilities: LfsCapabilities::default(),
            diagnostic: Some(diagnostic.into()),
        }
    }
}

/// Parses a `git lfs version` output line such as
/// `git-lfs/3.4.1 (GitHub; linux amd64; go 1.22.2)` into `(major, minor, patch)`.
pub fn parse_lfs_version(raw: &str) -> Option<(u32, u32, u32)> {
    let first_line = raw.lines().next()?.trim();
    let token = first_line
        .strip_prefix("git-lfs/")
        .or_else(|| first_line.split("git-lfs/").nth(1))
        .unwrap_or(first_line)
        .split(|c: char| c.is_whitespace() || c == '(' || c == '-')
        .next()?;
    let mut parts = token.split('.').map(|seg| {
        seg.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u32>()
            .ok()
    });
    let major = parts.next()??;
    let minor = parts.next()??;
    let patch = parts.next().flatten().unwrap_or(0);
    Some((major, minor, patch))
}

/// Infers conservative baseline capabilities from a Git LFS version tuple.
/// Runtime callers still gracefully fall back when a subcommand rejects a flag.
pub fn capabilities_for_version(major: u32, minor: u32, patch: u32) -> LfsCapabilities {
    let v = (major, minor, patch);
    LfsCapabilities {
        supports_ls_files_json: v >= (3, 0, 0),
        supports_status_json: v >= (2, 13, 0),
        supports_track_filename: v >= (2, 7, 0),
        supports_track_dry_run: v >= (2, 7, 0),
        supports_install_local: v >= (2, 0, 0),
        supports_install_skip_repo: v >= (2, 0, 0),
        supports_checkout_conflict_to: v >= (2, 11, 0),
        supports_fetch_include_exclude: v >= (2, 0, 0),
    }
}

pub(crate) async fn run_git_lfs_raw(
    runner: &GitCommandRunner,
    cwd: &Path,
    args: &[&str],
    cmd_timeout: Duration,
) -> std::result::Result<(Option<i32>, Vec<u8>, String), String> {
    let mut cmd = Command::new(runner.executable());
    cmd.current_dir(cwd)
        .arg("lfs")
        .args(args)
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = match timeout(cmd_timeout, cmd.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(err)) => return Err(redact_text(&err.to_string())),
        Err(_) => {
            return Err(format!(
                "git lfs {} timed out after {}s",
                args.join(" "),
                cmd_timeout.as_secs()
            ));
        }
    };
    let stderr = redact_text(&String::from_utf8_lossy(&output.stderr));
    Ok((output.status.code(), output.stdout, stderr))
}

fn looks_like_not_installed(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("is not a git command")
        || lower.contains("cannot find")
        || lower.contains("not found")
        || lower.contains("no such file or directory")
        || lower.contains("cannot run git-lfs")
        || lower.contains("unknown subcommand")
}

/// Probes `git lfs version` via the configured Git executable without modifying any config.
pub async fn detect_lfs_version(runner: &GitCommandRunner, cwd: &Path) -> LfsVersionProbe {
    let run_cwd = if cwd.is_dir() { cwd } else { Path::new(".") };
    match run_git_lfs_raw(runner, run_cwd, &["version"], LFS_DETECT_TIMEOUT).await {
        Ok((Some(0), stdout, _stderr)) => {
            let raw = String::from_utf8_lossy(&stdout).trim().to_string();
            match parse_lfs_version(&raw) {
                Some((major, minor, patch)) => {
                    let supported = (major, minor) >= (MIN_LFS_MAJOR, MIN_LFS_MINOR);
                    LfsVersionProbe {
                        installed: true,
                        state: if supported {
                            LfsCapabilityState::Available
                        } else {
                            LfsCapabilityState::UnsupportedVersion
                        },
                        version_raw: Some(raw),
                        major: Some(major),
                        minor: Some(minor),
                        patch: Some(patch),
                        supported,
                        capabilities: capabilities_for_version(major, minor, patch),
                        diagnostic: if supported {
                            None
                        } else {
                            Some(format!(
                                "Detected Git LFS {major}.{minor}.{patch}, which is older than the minimum supported version {MIN_LFS_VERSION_STR}."
                            ))
                        },
                    }
                }
                None => LfsVersionProbe {
                    installed: true,
                    state: LfsCapabilityState::CheckFailed,
                    version_raw: Some(redact_text(&raw)),
                    major: None,
                    minor: None,
                    patch: None,
                    supported: false,
                    capabilities: LfsCapabilities::default(),
                    diagnostic: Some("Could not parse the Git LFS version output.".into()),
                },
            }
        }
        Ok((code, stdout, stderr)) => {
            let combined = format!(
                "{}\n{}",
                String::from_utf8_lossy(&stdout).trim(),
                stderr.trim()
            );
            if looks_like_not_installed(&combined) {
                LfsVersionProbe::not_installed(
                    "Git LFS is not installed or not available on Git's PATH.",
                )
            } else {
                LfsVersionProbe {
                    installed: false,
                    state: LfsCapabilityState::CheckFailed,
                    version_raw: None,
                    major: None,
                    minor: None,
                    patch: None,
                    supported: false,
                    capabilities: LfsCapabilities::default(),
                    diagnostic: Some(format!(
                        "Failed to run `git lfs version` (exit {code:?}): {}",
                        redact_text(combined.trim())
                    )),
                }
            }
        }
        Err(err) => LfsVersionProbe {
            installed: false,
            state: LfsCapabilityState::CheckFailed,
            version_raw: None,
            major: None,
            minor: None,
            patch: None,
            supported: false,
            capabilities: LfsCapabilities::default(),
            diagnostic: Some(format!("Failed to invoke Git LFS: {err}")),
        },
    }
}

#[derive(Debug, Default)]
pub struct ParsedLfsEnv {
    pub local_working_dir: Option<String>,
    pub local_git_dir: Option<String>,
    pub local_git_storage_dir: Option<String>,
    pub local_media_dir: Option<String>,
    pub lfs_storage_dir: Option<String>,
    pub temp_dir: Option<String>,
    pub download_transfers: Vec<String>,
    pub upload_transfers: Vec<String>,
    pub default_endpoint: Option<(String, Option<String>)>,
    pub remote_endpoints: BTreeMap<String, (String, Option<String>)>,
    pub filter_clean: Option<String>,
    pub filter_smudge: Option<String>,
    pub filter_process: Option<String>,
}

fn parse_endpoint_value(value: &str) -> (String, Option<String>) {
    let trimmed = value.trim();
    if let Some((url, rest)) = trimmed.rsplit_once(" (auth=")
        && let Some(auth) = rest.strip_suffix(')')
    {
        return (redact_text(url.trim()), Some(auth.trim().to_string()));
    }
    (redact_text(trimmed), None)
}

fn non_empty_opt(value: &str) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn parse_csv_list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// Parses `git lfs env` output safely and redacts endpoint credentials/queries.
pub fn parse_lfs_env_output(raw: &str) -> ParsedLfsEnv {
    let mut parsed = ParsedLfsEnv::default();
    for line in raw.lines() {
        let line = line.trim_end_matches('\r');
        if let Some(rest) = line.strip_prefix("git config ")
            && let Some((key, val)) = rest.split_once('=')
        {
            let key = key.trim();
            let val = val.trim().trim_matches('"');
            let val_opt = non_empty_opt(val);
            match key {
                "filter.lfs.clean" => parsed.filter_clean = val_opt,
                "filter.lfs.smudge" => parsed.filter_smudge = val_opt,
                "filter.lfs.process" => parsed.filter_process = val_opt,
                _ => {}
            }
            continue;
        }
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let val = val.trim();
        match key {
            "LocalWorkingDir" => parsed.local_working_dir = non_empty_opt(val),
            "LocalGitDir" => parsed.local_git_dir = non_empty_opt(val),
            "LocalGitStorageDir" => parsed.local_git_storage_dir = non_empty_opt(val),
            "LocalMediaDir" => parsed.local_media_dir = non_empty_opt(val),
            "LfsStorageDir" => parsed.lfs_storage_dir = non_empty_opt(val),
            "TempDir" => parsed.temp_dir = non_empty_opt(val),
            "DownloadTransfers" => parsed.download_transfers = parse_csv_list(val),
            "UploadTransfers" => parsed.upload_transfers = parse_csv_list(val),
            "Endpoint" => {
                if !val.is_empty() {
                    parsed.default_endpoint = Some(parse_endpoint_value(val));
                }
            }
            other => {
                if let Some(remote_name) = other
                    .strip_prefix("Endpoint (")
                    .and_then(|s| s.strip_suffix(')'))
                    && !val.is_empty()
                {
                    parsed
                        .remote_endpoints
                        .insert(remote_name.trim().to_string(), parse_endpoint_value(val));
                }
            }
        }
    }
    parsed
}

/// Builds endpoint metadata describing transport and proxy support limits.
pub fn build_endpoint_info(
    remote: Option<String>,
    raw_url: &str,
    auth_mode: Option<String>,
    source: impl Into<String>,
) -> LfsEndpointInfo {
    let redacted = redact_text(raw_url.trim());
    let transport = classify_remote_transport(raw_url);
    let proxy_supported = transport.is_http();
    let limitation = match transport {
        crate::cli::proxy::RemoteTransport::Http | crate::cli::proxy::RemoteTransport::Https => {
            None
        }
        crate::cli::proxy::RemoteTransport::Ssh => Some(
            "SSH LFS transfers bypass HTTP/HTTPS proxy settings; configure SSH proxy options externally if needed."
                .into(),
        ),
        crate::cli::proxy::RemoteTransport::File | crate::cli::proxy::RemoteTransport::Local => {
            Some("Local/standalone file LFS transfers do not use HTTP/HTTPS proxies.".into())
        }
        _ => Some(
            "This LFS transfer endpoint does not use HTTP/HTTPS, so repository HTTP proxy rules cannot be applied reliably."
                .into(),
        ),
    };
    LfsEndpointInfo {
        remote,
        endpoint_display: redacted,
        auth_mode,
        transport,
        source: source.into(),
        proxy_supported,
        limitation,
    }
}

#[derive(Debug, Default)]
struct FilterConfigProbe {
    clean: Option<String>,
    smudge: Option<String>,
    process: Option<String>,
    required: Option<bool>,
    scope: LfsConfigScope,
    raw_lines: Vec<String>,
}

fn parse_scope_token(scope: &str) -> LfsConfigScope {
    match scope.trim().to_ascii_lowercase().as_str() {
        "local" => LfsConfigScope::Local,
        "worktree" => LfsConfigScope::Worktree,
        "global" => LfsConfigScope::Global,
        "system" => LfsConfigScope::System,
        _ => LfsConfigScope::Unknown,
    }
}

fn parse_filter_lfs_config_output(stdout: &[u8]) -> FilterConfigProbe {
    let mut probe = FilterConfigProbe::default();
    let mut key_scopes: BTreeMap<String, LfsConfigScope> = BTreeMap::new();
    let mut parts = stdout.split(|b| *b == 0);
    while let Some(scope_bytes) = parts.next() {
        if scope_bytes.is_empty() {
            continue;
        }
        let (Some(origin_bytes), Some(kv_bytes)) = (parts.next(), parts.next()) else {
            break;
        };
        let scope_str = String::from_utf8_lossy(scope_bytes);
        let _origin_str = String::from_utf8_lossy(origin_bytes);
        let kv = String::from_utf8_lossy(kv_bytes);
        let (key, val) = match kv.split_once('\n') {
            Some((k, v)) => (k.trim(), v.trim()),
            None => match kv.split_once(' ') {
                Some((k, v)) => (k.trim(), v.trim()),
                None => continue,
            },
        };
        let parsed_scope = parse_scope_token(&scope_str);
        let lower_key = key.to_ascii_lowercase();
        key_scopes.insert(lower_key.clone(), parsed_scope);
        probe
            .raw_lines
            .push(format!("[{scope_str}] {key} = {}", redact_text(val)));
        match lower_key.as_str() {
            "filter.lfs.clean" => probe.clean = non_empty_opt(val),
            "filter.lfs.smudge" => probe.smudge = non_empty_opt(val),
            "filter.lfs.process" => probe.process = non_empty_opt(val),
            "filter.lfs.required" => {
                probe.required = match val.to_ascii_lowercase().as_str() {
                    "true" | "yes" | "on" | "1" => Some(true),
                    "false" | "no" | "off" | "0" => Some(false),
                    _ => None,
                }
            }
            _ => {}
        }
    }
    let mut unique_scopes = key_scopes.into_values();
    if let Some(first) = unique_scopes.next() {
        probe.scope = if unique_scopes.all(|s| s == first) {
            first
        } else {
            LfsConfigScope::Mixed
        };
    }
    probe
}

async fn probe_filter_lfs_config(runner: &GitCommandRunner, repo_path: &Path) -> FilterConfigProbe {
    let Ok(out) = runner
        .run_read(
            repo_path,
            &[
                "config",
                "--show-origin",
                "--show-scope",
                "--null",
                "--get-regexp",
                r"^filter\.lfs\.",
            ],
        )
        .await
    else {
        return FilterConfigProbe::default();
    };
    parse_filter_lfs_config_output(&out.stdout)
}

fn is_standard_lfs_pre_push_hook(content: &str) -> bool {
    let lower = content.to_ascii_lowercase();
    if !lower.contains("git lfs pre-push") && !lower.contains("git-lfs pre-push") {
        return false;
    }
    // Check that non-comment, non-blank lines only contain the standard git-lfs wrapper logic.
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let allowed = trimmed.starts_with("command -v git-lfs")
            || trimmed.starts_with("echo >&2")
            || trimmed.starts_with("echo ")
                && (trimmed.contains("git-lfs") || trimmed.contains("Git LFS"))
            || trimmed == "exit 2"
            || trimmed == "exit 0"
            || trimmed == "fi"
            || trimmed.starts_with("git lfs pre-push")
            || trimmed.starts_with("git-lfs pre-push")
            || trimmed.starts_with("exec git lfs pre-push")
            || trimmed.starts_with("if ! command -v git-lfs")
            || trimmed.starts_with("then")
            || trimmed.starts_with("else")
            || trimmed == "cat <<'EOF'"
            || trimmed.starts_with("PATH=");
        if !allowed {
            return false;
        }
    }
    true
}

pub(crate) struct HookProbe {
    pub state: LfsHookState,
    pub effective_hooks_dir: Option<String>,
    pub pre_push_hook_path: Option<String>,
    pub hooks_path_configured: bool,
    pub hooks_path_is_shared: bool,
    pub warning: Option<String>,
}

async fn probe_pre_push_hook(
    runner: &GitCommandRunner,
    repo_path: &Path,
    common_dir: &Path,
    is_bare: bool,
) -> HookProbe {
    let hooks_path_raw = runner
        .run_read(repo_path, &["config", "--null", "--get", "core.hooksPath"])
        .await
        .ok()
        .and_then(|out| {
            let s = String::from_utf8_lossy(&out.stdout)
                .trim_end_matches('\0')
                .trim()
                .to_string();
            (!s.is_empty()).then_some(s)
        });
    let hooks_path_configured = hooks_path_raw.is_some();

    let resolved_hook_path = match runner
        .run_read(repo_path, &["rev-parse", "--git-path", "hooks/pre-push"])
        .await
    {
        Ok(out) => {
            let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if raw.is_empty() {
                common_dir.join("hooks").join("pre-push")
            } else {
                let p = PathBuf::from(&raw);
                if p.is_absolute() {
                    p
                } else {
                    repo_path.join(p)
                }
            }
        }
        Err(_) => {
            if let Some(ref custom_dir) = hooks_path_raw {
                let p = PathBuf::from(custom_dir);
                let base = if p.is_absolute() {
                    p
                } else {
                    repo_path.join(p)
                };
                base.join("pre-push")
            } else {
                common_dir.join("hooks").join("pre-push")
            }
        }
    };

    let effective_hooks_dir = resolved_hook_path.parent().map(Path::to_path_buf);
    let canonical_common =
        fs::canonicalize(common_dir).unwrap_or_else(|_| common_dir.to_path_buf());
    let hooks_dir_norm = effective_hooks_dir.as_deref().map(|d| {
        crate::worktree::normalize_existing_or_parent(d).unwrap_or_else(|_| d.to_path_buf())
    });
    let hooks_path_is_shared = hooks_path_configured
        && hooks_dir_norm
            .as_deref()
            .is_some_and(|dir| !dir.starts_with(&canonical_common) && !dir.starts_with(common_dir));

    let pre_push_display = resolved_hook_path.to_string_lossy().into_owned();
    let hooks_dir_display = effective_hooks_dir
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned());

    if is_bare {
        return HookProbe {
            state: LfsHookState::NotApplicable,
            effective_hooks_dir: hooks_dir_display,
            pre_push_hook_path: Some(pre_push_display),
            hooks_path_configured,
            hooks_path_is_shared,
            warning: Some(
                "Bare repositories do not push from a working tree; pre-push hook installation is skipped."
                    .into(),
            ),
        };
    }

    match fs::symlink_metadata(&resolved_hook_path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if hooks_path_is_shared {
                HookProbe {
                    state: LfsHookState::SharedHooksDir,
                    effective_hooks_dir: hooks_dir_display,
                    pre_push_hook_path: Some(pre_push_display),
                    hooks_path_configured,
                    hooks_path_is_shared: true,
                    warning: Some(
                        "core.hooksPath points outside this repository's Git directory and may be shared across repositories."
                            .into(),
                    ),
                }
            } else {
                HookProbe {
                    state: LfsHookState::Missing,
                    effective_hooks_dir: hooks_dir_display,
                    pre_push_hook_path: Some(pre_push_display),
                    hooks_path_configured,
                    hooks_path_is_shared: false,
                    warning: None,
                }
            }
        }
        Err(err) => HookProbe {
            state: LfsHookState::Unreadable,
            effective_hooks_dir: hooks_dir_display,
            pre_push_hook_path: Some(pre_push_display),
            hooks_path_configured,
            hooks_path_is_shared,
            warning: Some(format!("Cannot inspect pre-push hook: {err}")),
        },
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return HookProbe {
                    state: LfsHookState::Unreadable,
                    effective_hooks_dir: hooks_dir_display,
                    pre_push_hook_path: Some(pre_push_display),
                    hooks_path_configured,
                    hooks_path_is_shared,
                    warning: Some(
                        "pre-push hook is a symbolic link and will not be modified automatically."
                            .into(),
                    ),
                };
            }
            if !meta.file_type().is_file() || meta.len() > MAX_HOOK_READ_BYTES {
                return HookProbe {
                    state: LfsHookState::Unreadable,
                    effective_hooks_dir: hooks_dir_display,
                    pre_push_hook_path: Some(pre_push_display),
                    hooks_path_configured,
                    hooks_path_is_shared,
                    warning: Some("pre-push hook is not a standard readable script file.".into()),
                };
            }
            let Ok(file) = fs::File::open(&resolved_hook_path) else {
                return HookProbe {
                    state: LfsHookState::Unreadable,
                    effective_hooks_dir: hooks_dir_display,
                    pre_push_hook_path: Some(pre_push_display),
                    hooks_path_configured,
                    hooks_path_is_shared,
                    warning: Some("pre-push hook is not readable.".into()),
                };
            };
            let mut bytes = Vec::new();
            if file
                .take(MAX_HOOK_READ_BYTES + 1)
                .read_to_end(&mut bytes)
                .is_err()
            {
                return HookProbe {
                    state: LfsHookState::Unreadable,
                    effective_hooks_dir: hooks_dir_display,
                    pre_push_hook_path: Some(pre_push_display),
                    hooks_path_configured,
                    hooks_path_is_shared,
                    warning: Some("Could not read pre-push hook contents.".into()),
                };
            }
            let content = String::from_utf8_lossy(&bytes);
            if is_standard_lfs_pre_push_hook(&content) {
                HookProbe {
                    state: LfsHookState::LfsManaged,
                    effective_hooks_dir: hooks_dir_display,
                    pre_push_hook_path: Some(pre_push_display),
                    hooks_path_configured,
                    hooks_path_is_shared,
                    warning: if hooks_path_is_shared {
                        Some(
                            "Git LFS hook is installed in a shared core.hooksPath directory."
                                .into(),
                        )
                    } else {
                        None
                    },
                }
            } else {
                HookProbe {
                    state: LfsHookState::CustomHook,
                    effective_hooks_dir: hooks_dir_display,
                    pre_push_hook_path: Some(pre_push_display),
                    hooks_path_configured,
                    hooks_path_is_shared,
                    warning: Some(
                        "An existing custom pre-push hook was detected. Tine will never overwrite or rewrite user hooks."
                            .into(),
                    ),
                }
            }
        }
    }
}

fn check_config_writable(common_dir: &Path) -> bool {
    let cfg = common_dir.join("config");
    match fs::metadata(&cfg) {
        Ok(meta) => {
            if meta.permissions().readonly() {
                return false;
            }
            OpenOptions::new().write(true).open(&cfg).is_ok()
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => fs::metadata(common_dir)
            .map(|m| !m.permissions().readonly())
            .unwrap_or(false),
        Err(_) => false,
    }
}

pub(crate) fn read_lfsconfig_url(workdir: Option<&Path>) -> (bool, Option<String>, Option<String>) {
    let Some(wd) = workdir else {
        return (false, None, None);
    };
    let path = wd.join(".lfsconfig");
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(_) => return (false, None, None),
    };
    if meta.file_type().is_symlink()
        || !meta.file_type().is_file()
        || meta.len() > MAX_LFSCONFIG_BYTES
    {
        return (
            true,
            None,
            Some(".lfsconfig is a symlink, special file, or exceeds the 64 KiB read limit.".into()),
        );
    }
    let Ok(text) = fs::read_to_string(&path) else {
        return (true, None, Some("Could not read .lfsconfig.".into()));
    };
    let mut in_lfs = false;
    let mut url = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') {
            continue;
        }
        if let Some(sec) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            in_lfs = sec.trim().eq_ignore_ascii_case("lfs");
            continue;
        }
        if in_lfs
            && let Some((k, v)) = trimmed.split_once('=')
            && k.trim().eq_ignore_ascii_case("url")
        {
            let cleaned = v.trim().trim_matches('"');
            if !cleaned.is_empty() {
                url = Some(cleaned.to_string());
            }
        }
    }
    (true, url, None)
}

/// Resolves the effective LFS objects (`media`) directory honoring `lfs.storage`
/// and linked worktree common directories without invoking `git-lfs`.
pub async fn resolve_lfs_media_dir(
    runner: &GitCommandRunner,
    repo_path: &Path,
    common_dir: &Path,
) -> PathBuf {
    let (_, media, _) = probe_offline_storage(runner, repo_path, common_dir).await;
    media
        .map(PathBuf::from)
        .unwrap_or_else(|| common_dir.join("lfs").join("objects"))
}

async fn probe_offline_storage(
    runner: &GitCommandRunner,
    repo_path: &Path,
    common_dir: &Path,
) -> (Option<String>, Option<String>, bool) {
    let custom = runner
        .run_read(repo_path, &["config", "--null", "--get", "lfs.storage"])
        .await
        .ok()
        .and_then(|out| {
            let s = String::from_utf8_lossy(&out.stdout)
                .trim_end_matches('\0')
                .trim()
                .to_string();
            (!s.is_empty()).then_some(s)
        });
    if let Some(raw) = custom {
        let pb = PathBuf::from(&raw);
        let resolved = if pb.is_absolute() {
            pb
        } else {
            repo_path.join(pb)
        };
        let storage_str = resolved.to_string_lossy().into_owned();
        let media_str = resolved.join("objects").to_string_lossy().into_owned();
        return (Some(storage_str), Some(media_str), true);
    }
    let storage = common_dir.join("lfs");
    let media = storage.join("objects");
    (
        Some(storage.to_string_lossy().into_owned()),
        Some(media.to_string_lossy().into_owned()),
        false,
    )
}

async fn probe_offline_endpoints(
    runner: &GitCommandRunner,
    repo_path: &Path,
    lfsconfig_url: Option<&str>,
) -> (Option<LfsEndpointInfo>, Vec<LfsEndpointInfo>) {
    let lfs_url_cfg = runner
        .run_read(repo_path, &["config", "--null", "--get", "lfs.url"])
        .await
        .ok()
        .and_then(|out| {
            let s = String::from_utf8_lossy(&out.stdout)
                .trim_end_matches('\0')
                .trim()
                .to_string();
            (!s.is_empty()).then_some(s)
        });

    let mut default_endpoint = if let Some(url) = lfs_url_cfg.as_deref() {
        Some(build_endpoint_info(None, url, None, "lfs.url"))
    } else {
        lfsconfig_url.map(|url| build_endpoint_info(None, url, None, ".lfsconfig"))
    };

    let mut remote_endpoints = Vec::new();
    let remotes = crate::cli::refs::list_remotes(runner, repo_path)
        .await
        .unwrap_or_default();
    for remote in remotes {
        let key = format!("remote.{}.lfsurl", remote.name);
        let remote_lfs_url = runner
            .run_read(repo_path, &["config", "--null", "--get", &key])
            .await
            .ok()
            .and_then(|out| {
                let s = String::from_utf8_lossy(&out.stdout)
                    .trim_end_matches('\0')
                    .trim()
                    .to_string();
                (!s.is_empty()).then_some(s)
            });
        if let Some(url) = remote_lfs_url {
            let info = build_endpoint_info(Some(remote.name.clone()), &url, None, key);
            if default_endpoint.is_none() && remote.name == "origin" {
                default_endpoint = Some(info.clone());
            }
            remote_endpoints.push(info);
        } else if !remote.fetch_url.is_empty() {
            let fetch_url = remote.fetch_url.as_str();
            let derived = if fetch_url.contains("://") {
                format!("{}/info/lfs", fetch_url.trim_end_matches('/'))
            } else {
                fetch_url.to_string()
            };
            let info = build_endpoint_info(
                Some(remote.name.clone()),
                &derived,
                None,
                format!("remote.{}.url", remote.name),
            );
            if default_endpoint.is_none() && remote.name == "origin" {
                default_endpoint = Some(info.clone());
            }
            remote_endpoints.push(info);
        }
    }
    if default_endpoint.is_none() {
        default_endpoint = remote_endpoints.first().cloned();
    }
    (default_endpoint, remote_endpoints)
}

async fn has_lfs_pointers_quick(
    runner: &GitCommandRunner,
    repo_path: &Path,
    handle: &crate::read::GixRepoHandle,
) -> bool {
    let Ok(out) = runner
        .run_read(repo_path, &["ls-files", "--stage", "-z"])
        .await
    else {
        return false;
    };
    let repo = handle.open_local();
    for rec in out.stdout.split(|b| *b == 0) {
        if rec.is_empty() {
            continue;
        }
        let Some(tab) = rec.iter().position(|b| *b == b'\t') else {
            continue;
        };
        let meta = &rec[..tab];
        let meta_str = String::from_utf8_lossy(meta);
        let mut parts = meta_str.split_whitespace();
        let (Some(mode), Some(oid_hex)) = (parts.next(), parts.next()) else {
            continue;
        };
        if mode != "100644" && mode != "100755" {
            continue;
        }
        let Ok(oid) = gix::hash::ObjectId::from_hex(oid_hex.as_bytes()) else {
            continue;
        };
        let Ok(header) = repo.find_header(oid) else {
            continue;
        };
        if header.kind() != gix::objs::Kind::Blob
            || header.size() > crate::lfs::MAX_LFS_POINTER_BYTES as u64
        {
            continue;
        }
        if let Ok(blob) = repo.find_blob(oid)
            && crate::lfs::pointer::parse_pointer_bytes(&blob.data).status
                == crate::lfs::types::LfsPointerStatus::Valid
        {
            return true;
        }
    }
    false
}

/// Inspects the full Git LFS environment for a repository without modifying any files or configs.
#[allow(clippy::too_many_arguments)]
pub async fn inspect_lfs_env(
    runner: &GitCommandRunner,
    handle: &crate::read::GixRepoHandle,
    repo_path: &Path,
    git_dir: &Path,
    common_dir: &Path,
    is_bare: bool,
    is_unborn: bool,
    is_linked_worktree: bool,
    version_probe: LfsVersionProbe,
) -> Result<LfsEnvironment> {
    let workdir = if is_bare { None } else { Some(repo_path) };
    let filter_probe = probe_filter_lfs_config(runner, repo_path).await;
    let lfs_format_version = runner
        .run_read(
            repo_path,
            &["config", "--null", "--get", "lfs.repositoryformatversion"],
        )
        .await
        .ok()
        .and_then(|out| {
            let s = String::from_utf8_lossy(&out.stdout)
                .trim_end_matches('\0')
                .trim()
                .to_string();
            (!s.is_empty()).then_some(s)
        });
    let hook_probe = probe_pre_push_hook(runner, repo_path, common_dir, is_bare).await;
    let writable_config = check_config_writable(common_dir);
    let is_read_only_config = !writable_config;

    let (has_lfs_config_file, lfsconfig_url, lfsconfig_warning) = read_lfsconfig_url(workdir);
    let rules_snapshot =
        crate::lfs::attributes::list_lfs_rules(runner, workdir, git_dir, common_dir).await;
    let has_track_rules = rules_snapshot.as_ref().is_ok_and(|snap| {
        snap.rules
            .iter()
            .any(|r| !r.is_excluded && r.filter.as_deref() == Some("lfs"))
    });

    let mut warnings = Vec::new();
    let mut diagnostics = Vec::new();
    if let Some(d) = &version_probe.diagnostic {
        diagnostics.push(d.clone());
    }
    if let Some(w) = lfsconfig_warning {
        warnings.push(w);
    }
    if let Some(w) = &hook_probe.warning {
        warnings.push(w.clone());
    }
    if let Ok(snap) = &rules_snapshot {
        warnings.extend(snap.warnings.clone());
    }

    let (
        local_working_dir,
        local_git_dir,
        local_git_storage_dir,
        local_media_dir,
        lfs_storage_dir,
        temp_dir,
        custom_storage_configured,
        default_endpoint,
        remote_endpoints,
        download_transfers,
        upload_transfers,
        env_filter_clean,
        env_filter_smudge,
        env_filter_process,
    ) = if version_probe.installed {
        let env_out = run_git_lfs_raw(runner, repo_path, &["env"], LFS_DETECT_TIMEOUT).await;
        match env_out {
            Ok((Some(0), stdout, _)) => {
                let parsed = parse_lfs_env_output(&String::from_utf8_lossy(&stdout));
                let custom_storage = runner
                    .run_read(repo_path, &["config", "--null", "--get", "lfs.storage"])
                    .await
                    .ok()
                    .is_some_and(|out| {
                        !String::from_utf8_lossy(&out.stdout)
                            .trim_end_matches('\0')
                            .trim()
                            .is_empty()
                    });
                let default_ep = parsed
                    .default_endpoint
                    .as_ref()
                    .map(|(url, auth)| build_endpoint_info(None, url, auth.clone(), "git lfs env"));
                let mut remote_eps: Vec<LfsEndpointInfo> = parsed
                    .remote_endpoints
                    .iter()
                    .map(|(name, (url, auth))| {
                        build_endpoint_info(Some(name.clone()), url, auth.clone(), "git lfs env")
                    })
                    .collect();
                if remote_eps.is_empty()
                    && let Some(ep) = &default_ep
                {
                    remote_eps.push(ep.clone());
                }
                let (offline_storage, offline_media, offline_custom) =
                    if parsed.local_media_dir.is_none() || parsed.lfs_storage_dir.is_none() {
                        probe_offline_storage(runner, repo_path, common_dir).await
                    } else {
                        (None, None, false)
                    };
                (
                    parsed.local_working_dir,
                    parsed
                        .local_git_dir
                        .or_else(|| Some(git_dir.to_string_lossy().into_owned())),
                    parsed
                        .local_git_storage_dir
                        .or_else(|| Some(common_dir.to_string_lossy().into_owned())),
                    parsed.local_media_dir.or(offline_media),
                    parsed.lfs_storage_dir.or(offline_storage),
                    parsed.temp_dir,
                    custom_storage || offline_custom,
                    default_ep,
                    remote_eps,
                    parsed.download_transfers,
                    parsed.upload_transfers,
                    parsed.filter_clean,
                    parsed.filter_smudge,
                    parsed.filter_process,
                )
            }
            Ok((code, _, stderr)) => {
                warnings.push(format!(
                    "`git lfs env` exited with {code:?}: {}",
                    redact_text(stderr.trim())
                ));
                let (storage, media, custom_storage) =
                    probe_offline_storage(runner, repo_path, common_dir).await;
                let (default_ep, remote_eps) =
                    probe_offline_endpoints(runner, repo_path, lfsconfig_url.as_deref()).await;
                (
                    workdir.map(|p| p.to_string_lossy().into_owned()),
                    Some(git_dir.to_string_lossy().into_owned()),
                    Some(common_dir.to_string_lossy().into_owned()),
                    media,
                    storage,
                    None,
                    custom_storage,
                    default_ep,
                    remote_eps,
                    Vec::new(),
                    Vec::new(),
                    None,
                    None,
                    None,
                )
            }
            Err(err) => {
                warnings.push(format!("Could not run `git lfs env`: {err}"));
                let (storage, media, custom_storage) =
                    probe_offline_storage(runner, repo_path, common_dir).await;
                let (default_ep, remote_eps) =
                    probe_offline_endpoints(runner, repo_path, lfsconfig_url.as_deref()).await;
                (
                    workdir.map(|p| p.to_string_lossy().into_owned()),
                    Some(git_dir.to_string_lossy().into_owned()),
                    Some(common_dir.to_string_lossy().into_owned()),
                    media,
                    storage,
                    None,
                    custom_storage,
                    default_ep,
                    remote_eps,
                    Vec::new(),
                    Vec::new(),
                    None,
                    None,
                    None,
                )
            }
        }
    } else {
        let (storage, media, custom_storage) =
            probe_offline_storage(runner, repo_path, common_dir).await;
        let (default_ep, remote_eps) =
            probe_offline_endpoints(runner, repo_path, lfsconfig_url.as_deref()).await;
        (
            workdir.map(|p| p.to_string_lossy().into_owned()),
            Some(git_dir.to_string_lossy().into_owned()),
            Some(common_dir.to_string_lossy().into_owned()),
            media,
            storage,
            None,
            custom_storage,
            default_ep,
            remote_eps,
            Vec::new(),
            Vec::new(),
            None,
            None,
            None,
        )
    };

    let has_lfs_pointers = if is_unborn {
        false
    } else if version_probe.installed {
        // Prefer fast `git lfs ls-files --name-only` when installed, fallback to index scan.
        match run_git_lfs_raw(
            runner,
            repo_path,
            &["ls-files", "--name-only"],
            LFS_DETECT_TIMEOUT,
        )
        .await
        {
            Ok((Some(0), stdout, _)) => !stdout.iter().all(|b| b.is_ascii_whitespace()),
            _ => has_lfs_pointers_quick(runner, repo_path, handle).await,
        }
    } else {
        has_lfs_pointers_quick(runner, repo_path, handle).await
    };

    let filter_clean = filter_probe.clean.or(env_filter_clean);
    let filter_smudge = filter_probe.smudge.or(env_filter_smudge);
    let filter_process = filter_probe.process.or(env_filter_process);
    let filter_configured = filter_clean.is_some() && filter_smudge.is_some();
    let repo_uses_lfs = has_track_rules || has_lfs_pointers || has_lfs_config_file;

    let configured_ok = version_probe.installed
        && version_probe.supported
        && filter_configured
        && matches!(
            hook_probe.state,
            LfsHookState::LfsManaged | LfsHookState::NotApplicable
        );

    if repo_uses_lfs && !version_probe.installed {
        warnings.push(
            "This repository uses Git LFS, but Git LFS is not installed on this machine.".into(),
        );
    } else if repo_uses_lfs && version_probe.installed && !filter_configured {
        warnings.push(
            "This repository uses Git LFS, but Git LFS clean/smudge filters are not configured."
                .into(),
        );
    }
    if is_read_only_config {
        warnings.push("The repository Git config appears to be read-only.".into());
    }
    if let Some(ep) = &default_endpoint
        && let Some(limitation) = &ep.limitation
    {
        warnings.push(limitation.clone());
    }

    let can_init_config_only = version_probe.installed
        && version_probe.supported
        && version_probe.capabilities.supports_install_skip_repo
        && !is_read_only_config;
    let (can_auto_init_local, auto_init_block_reason) = if !version_probe.installed {
        (
            false,
            Some("Git LFS is not installed. Install it first, then click Re-detect.".into()),
        )
    } else if !version_probe.supported {
        (
            false,
            Some(format!(
                "Git LFS version is older than {MIN_LFS_VERSION_STR}."
            )),
        )
    } else if is_bare {
        (
            false,
            Some("Automatic hook installation is skipped for bare repositories. Use config-only setup if needed.".into()),
        )
    } else if is_read_only_config {
        (
            false,
            Some("Repository Git configuration is read-only.".into()),
        )
    } else if hook_probe.state == LfsHookState::CustomHook {
        (
            false,
            Some("A custom pre-push hook already exists. Configure filters only (--skip-repo) or integrate Git LFS into your hook manually.".into()),
        )
    } else if hook_probe.state == LfsHookState::SharedHooksDir || hook_probe.hooks_path_is_shared {
        (
            false,
            Some("core.hooksPath points to a directory outside this repository that may be shared. Configure filters only (--skip-repo) or update the shared hook manually.".into()),
        )
    } else if hook_probe.state == LfsHookState::Unreadable {
        (
            false,
            Some(
                "The existing pre-push hook cannot be inspected safely (symlink or unreadable)."
                    .into(),
            ),
        )
    } else {
        (true, None)
    };

    Ok(LfsEnvironment {
        installed: version_probe.installed,
        state: version_probe.state,
        version_raw: version_probe.version_raw,
        major: version_probe.major,
        minor: version_probe.minor,
        patch: version_probe.patch,
        min_supported: MIN_LFS_VERSION_STR.to_string(),
        supported: version_probe.supported,
        capabilities: version_probe.capabilities,
        filter_configured,
        filter_clean,
        filter_smudge,
        filter_process,
        filter_required: filter_probe.required,
        filter_scope: filter_probe.scope,
        lfs_format_version,
        has_track_rules,
        has_lfs_pointers,
        repo_uses_lfs,
        configured_ok,
        hook_state: hook_probe.state,
        effective_hooks_dir: hook_probe.effective_hooks_dir,
        pre_push_hook_path: hook_probe.pre_push_hook_path,
        hooks_path_configured: hook_probe.hooks_path_configured,
        hooks_path_is_shared: hook_probe.hooks_path_is_shared,
        hook_warning: hook_probe.warning,
        local_working_dir,
        local_git_dir,
        local_git_storage_dir,
        local_media_dir,
        lfs_storage_dir,
        temp_dir,
        custom_storage_configured,
        default_endpoint,
        remote_endpoints,
        download_transfers,
        upload_transfers,
        has_lfs_config_file,
        is_bare,
        is_unborn,
        is_linked_worktree,
        is_read_only_config,
        can_auto_init_local,
        auto_init_block_reason,
        can_init_config_only,
        diagnostics,
        warnings,
        install_guidance: LfsInstallGuidance::default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_git_lfs_versions_and_capabilities() {
        assert_eq!(
            parse_lfs_version("git-lfs/3.4.1 (GitHub; linux amd64; go 1.22.2)"),
            Some((3, 4, 1))
        );
        assert_eq!(parse_lfs_version("git-lfs/2.13.3"), Some((2, 13, 3)));
        assert_eq!(
            parse_lfs_version("git-lfs/1.5.6 (Windows)"),
            Some((1, 5, 6))
        );
        assert_eq!(parse_lfs_version("not lfs output"), None);

        let v3 = capabilities_for_version(3, 4, 1);
        assert!(v3.supports_ls_files_json);
        assert!(v3.supports_status_json);
        assert!(v3.supports_track_filename);

        let v2_6 = capabilities_for_version(2, 6, 1);
        assert!(!v2_6.supports_ls_files_json);
        assert!(!v2_6.supports_status_json);
        assert!(!v2_6.supports_track_filename);
    }

    #[test]
    fn parses_lfs_env_and_redacts_endpoints() {
        let raw = r#"
git-lfs/3.4.1 (GitHub; linux amd64; go 1.22.2)
Endpoint=https://alice:s3cr3t@example.com/repo.git/info/lfs?token=xyz (auth=basic)
Endpoint (backup)=http://127.0.0.1:9000/lfs (auth=none)
LocalWorkingDir=/tmp/repo
LocalGitDir=/tmp/repo/.git
LocalGitStorageDir=/tmp/repo/.git
LocalMediaDir=/tmp/custom/objects
LfsStorageDir=/tmp/custom
TempDir=/tmp/custom/tmp
DownloadTransfers=basic,lfs-standalone-file,ssh
UploadTransfers=basic,ssh
git config filter.lfs.process = "git-lfs filter-process"
git config filter.lfs.smudge = "git-lfs smudge -- %f"
git config filter.lfs.clean = "git-lfs clean -- %f"
"#;
        let parsed = parse_lfs_env_output(raw);
        let (ep, auth) = parsed.default_endpoint.unwrap();
        assert!(!ep.contains("s3cr3t"));
        assert!(!ep.contains("xyz"));
        assert!(ep.contains("example.com/repo.git/info/lfs"));
        assert_eq!(auth.as_deref(), Some("basic"));
        assert_eq!(parsed.remote_endpoints.len(), 1);
        assert_eq!(
            parsed.local_media_dir.as_deref(),
            Some("/tmp/custom/objects")
        );
        assert_eq!(
            parsed.download_transfers,
            vec!["basic", "lfs-standalone-file", "ssh"]
        );
        assert_eq!(parsed.filter_clean.as_deref(), Some("git-lfs clean -- %f"));
    }

    #[test]
    fn classifies_standard_vs_custom_hooks() {
        let standard = r#"#!/bin/sh
command -v git-lfs >/dev/null 2>&1 || { echo >&2 "\nThis repository is configured for Git LFS but 'git-lfs' was not found on your path."; exit 2; }
git lfs pre-push "$@"
"#;
        assert!(is_standard_lfs_pre_push_hook(standard));

        let custom = "#!/bin/sh\necho custom check\nexit 0\n";
        assert!(!is_standard_lfs_pre_push_hook(custom));

        let hybrid = "#!/bin/sh\n./my-validator.sh\ngit lfs pre-push \"$@\"\n";
        assert!(!is_standard_lfs_pre_push_hook(hybrid));
    }

    #[test]
    fn parses_git_config_show_origin_show_scope_null_output() {
        let local_raw = b"local\0file:.git/config\0filter.lfs.clean\ngit-lfs clean -- %f\0\
local\0file:.git/config\0filter.lfs.smudge\ngit-lfs smudge -- %f\0\
local\0file:.git/config\0filter.lfs.process\ngit-lfs filter-process\0\
local\0file:.git/config\0filter.lfs.required\ntrue\0";
        let local_probe = parse_filter_lfs_config_output(local_raw);
        assert_eq!(local_probe.scope, LfsConfigScope::Local);
        assert_eq!(local_probe.clean.as_deref(), Some("git-lfs clean -- %f"));
        assert_eq!(local_probe.smudge.as_deref(), Some("git-lfs smudge -- %f"));
        assert_eq!(
            local_probe.process.as_deref(),
            Some("git-lfs filter-process")
        );
        assert_eq!(local_probe.required, Some(true));

        let global_raw =
            b"global\0file:/home/u/.gitconfig\0filter.lfs.clean\ngit-lfs clean -- %f\0\
global\0file:/home/u/.gitconfig\0filter.lfs.smudge\ngit-lfs smudge -- %f\0";
        assert_eq!(
            parse_filter_lfs_config_output(global_raw).scope,
            LfsConfigScope::Global
        );

        let overridden_raw = b"global\0file:/home/u/.gitconfig\0filter.lfs.clean\nglobal-clean\0\
local\0file:.git/config\0filter.lfs.clean\ngit-lfs clean -- %f\0";
        let overridden = parse_filter_lfs_config_output(overridden_raw);
        assert_eq!(overridden.scope, LfsConfigScope::Local);
        assert_eq!(overridden.clean.as_deref(), Some("git-lfs clean -- %f"));

        let mixed_raw =
            b"global\0file:/home/u/.gitconfig\0filter.lfs.process\ngit-lfs filter-process\0\
local\0file:.git/config\0filter.lfs.clean\ngit-lfs clean -- %f\0";
        assert_eq!(
            parse_filter_lfs_config_output(mixed_raw).scope,
            LfsConfigScope::Mixed
        );

        assert_eq!(
            parse_filter_lfs_config_output(b"").scope,
            LfsConfigScope::None
        );
    }
}
