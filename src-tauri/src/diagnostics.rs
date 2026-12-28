use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tine_git::cli::proxy::{
    ProxyConfigResolution, ProxyMode, parse_proxy_config_value, redact_text,
};
use tine_git::error::{GitError, Result};
use tine_git::types::{CommandLogEntry, GitEnvironment};

use crate::config::{RepoConfig, atomic_write};
use crate::logging::{LogFileInfo, list_log_files, read_latest_log_tail};
use crate::settings::{
    AppSettingsState, AppearanceSettings, DiffSettings, GeneralSettings, LanguageSettings,
    UpdateSettings,
};

pub const DIAGNOSTIC_BUNDLE_SCHEMA_VERSION: u32 = 1;
pub const MAX_LOG_TAIL_BYTES: usize = 256 * 1024;
pub const MAX_DIAGNOSTIC_COMMAND_LOGS: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LfsDiagnosticStatus {
    pub installed: bool,
    pub supported: bool,
    pub version_raw: Option<String>,
    pub diagnostic: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsInfo {
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub os_family: String,
    pub git_env: Option<GitEnvironment>,
    pub git_error: Option<String>,
    pub lfs_status: LfsDiagnosticStatus,
    pub config_dir: Option<String>,
    pub log_dir: Option<String>,
    pub logging_active: bool,
    pub log_files: Vec<LogFileInfo>,
    pub open_repo_count: usize,
    pub command_log_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportDiagnosticBundleResult {
    pub path: String,
    pub size_bytes: u64,
    pub included_log_file: Option<String>,
    pub log_tail_truncated: bool,
    pub command_log_entries: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticAppInfo {
    name: String,
    version: String,
    os: String,
    arch: String,
    os_family: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RedactedGitSummary {
    detected: bool,
    executable_name: Option<String>,
    version_raw: Option<String>,
    supported: bool,
    source: Option<String>,
    has_custom_path: bool,
    custom_path_error: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RedactedSettingsSummary {
    version: u32,
    can_save: bool,
    has_notice: bool,
    appearance: AppearanceSettings,
    language: LanguageSettings,
    general: GeneralSettings,
    diff: DiffSettings,
    updates: UpdateSettings,
    has_custom_git_path: bool,
    shortcut_override_count: usize,
    unknown_top_level_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RedactedReposSummary {
    version: u32,
    restore_workspace: bool,
    recent_count: usize,
    favorite_count: usize,
    group_count: usize,
    open_tab_count: usize,
    workspace_count: usize,
    repo_settings_count: usize,
    proxy_modes: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RedactedCommandLogEntry {
    id: u64,
    timestamp_ms: u64,
    has_repo_path: bool,
    command: String,
    exit_code: Option<i32>,
    duration_ms: u64,
    stderr_preview: Option<String>,
    succeeded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RedactedLogTail {
    file_name: String,
    total_bytes: u64,
    truncated: bool,
    content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticRuntimeSummary {
    open_repo_count: usize,
    command_log_count: usize,
    logging_active: bool,
    log_files: Vec<LogFileInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticBundle {
    schema_version: u32,
    exported_at_ms: u64,
    app: DiagnosticAppInfo,
    git: RedactedGitSummary,
    lfs: LfsDiagnosticStatus,
    runtime: DiagnosticRuntimeSummary,
    settings_summary: Option<RedactedSettingsSummary>,
    repos_summary: Option<RedactedReposSummary>,
    recent_command_log: Vec<RedactedCommandLogEntry>,
    latest_log_tail: Option<RedactedLogTail>,
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn redact_diagnostic_text_with_homes(raw: &str, homes: &[&str]) -> String {
    let mut text = redact_text(raw);
    for home in homes {
        let trimmed = home.trim();
        if trimmed.len() >= 3 {
            text = text.replace(trimmed, "~");
            let normalized = trimmed.replace('\\', "/");
            if normalized != trimmed {
                text = text.replace(&normalized, "~");
            }
        }
    }
    text
}

/// Redacts URL credentials, auth tokens, and local user home directory paths in diagnostic strings.
pub fn redact_diagnostic_text(raw: &str) -> String {
    let homes: Vec<String> = ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .collect();
    let home_refs: Vec<&str> = homes.iter().map(String::as_str).collect();
    redact_diagnostic_text_with_homes(raw, &home_refs)
}

fn summarize_settings(state: &AppSettingsState) -> RedactedSettingsSummary {
    let mut appearance = state.settings.appearance.clone();
    appearance.extra.clear();
    let mut language = state.settings.language.clone();
    language.extra.clear();
    let mut general = state.settings.general.clone();
    general.extra.clear();
    let mut diff = state.settings.diff.clone();
    diff.extra.clear();
    let mut updates = state.settings.updates.clone();
    updates.extra.clear();

    RedactedSettingsSummary {
        version: state.settings.version,
        can_save: state.can_save,
        has_notice: state.notice.is_some(),
        appearance,
        language,
        general,
        diff,
        updates,
        has_custom_git_path: state.settings.git.custom_git_path.is_some(),
        shortcut_override_count: state.settings.shortcuts.bindings.len(),
        unknown_top_level_keys: state.settings.extra.keys().cloned().collect(),
    }
}

fn summarize_repos(config: &RepoConfig) -> RedactedReposSummary {
    let mut proxy_modes: BTreeMap<String, usize> = BTreeMap::new();
    for settings in config.repo_settings.values() {
        let label = match parse_proxy_config_value(settings.proxy.as_ref()) {
            ProxyConfigResolution::Valid(cfg) => match cfg.mode {
                ProxyMode::FollowSystem => "followSystem",
                ProxyMode::Disabled => "disabled",
                ProxyMode::Custom => "custom",
            },
            ProxyConfigResolution::Invalid { .. } => "invalid",
        };
        *proxy_modes.entry(label.to_string()).or_insert(0) += 1;
    }

    RedactedReposSummary {
        version: config.version,
        restore_workspace: config.restore_workspace,
        recent_count: config.recent.len(),
        favorite_count: config.favorites.len(),
        group_count: config.groups.len(),
        open_tab_count: config.open_tabs.len(),
        workspace_count: config.workspaces.len(),
        repo_settings_count: config.repo_settings.len(),
        proxy_modes,
    }
}

fn redact_command_entries(entries: &[CommandLogEntry]) -> Vec<RedactedCommandLogEntry> {
    entries
        .iter()
        .take(MAX_DIAGNOSTIC_COMMAND_LOGS)
        .map(|entry| {
            // Also protect logs produced by older runners, including quoted names.
            let identity = entry.command.contains("config --global")
                && (entry.command.contains("user.name") || entry.command.contains("user.email"));
            RedactedCommandLogEntry {
                id: entry.id,
                timestamp_ms: entry.timestamp_ms,
                has_repo_path: entry.repo_path.is_some(),
                command: if identity {
                    "git config --global <identity>".into()
                } else {
                    redact_diagnostic_text(&entry.command)
                },
                exit_code: entry.exit_code,
                duration_ms: entry.duration_ms,
                stderr_preview: if identity {
                    None
                } else {
                    entry.stderr_preview.as_deref().map(redact_diagnostic_text)
                },
                succeeded: entry.succeeded,
            }
        })
        .collect()
}

pub struct DiagnosticBundleInput {
    pub app_version: String,
    pub git_env: Option<GitEnvironment>,
    pub git_error: Option<String>,
    pub lfs_status: LfsDiagnosticStatus,
    pub log_dir: Option<PathBuf>,
    pub logging_active: bool,
    pub open_repo_count: usize,
    pub command_log_entries: Vec<CommandLogEntry>,
    pub settings_state: Option<AppSettingsState>,
    pub repo_config: Option<RepoConfig>,
}

/// Validates that `destination_path` is a safe regular file destination (rejecting empty paths,
/// control/NUL chars, existing symlinks, and directories).
pub fn validate_export_destination(destination_path: &str) -> Result<PathBuf> {
    if destination_path
        .chars()
        .any(|c| c.is_control() || c == '\0')
    {
        return Err(GitError::InvalidInput {
            message: "Export path cannot contain control or NUL characters.".into(),
        });
    }
    let trimmed = destination_path.trim();
    if trimmed.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Export destination path cannot be empty.".into(),
        });
    }
    let dest = PathBuf::from(trimmed);
    if dest.file_name().is_none() {
        return Err(GitError::InvalidInput {
            message: "Export destination must be a file path, not a directory.".into(),
        });
    }
    match fs::symlink_metadata(&dest) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(GitError::InvalidInput {
                    message: "Refusing to export diagnostics to a symbolic link.".into(),
                });
            }
            if meta.is_dir() {
                return Err(GitError::InvalidInput {
                    message: "Export destination must be a file path, not a directory.".into(),
                });
            }
            if !meta.file_type().is_file() {
                return Err(GitError::InvalidInput {
                    message: "Export destination must be a regular file.".into(),
                });
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(GitError::Io(err)),
    }
    let Some(parent) = dest.parent().filter(|p| !p.as_os_str().is_empty()) else {
        return Err(GitError::InvalidInput {
            message: "Export destination must include a parent directory.".into(),
        });
    };
    if parent.exists() {
        let parent_meta = fs::metadata(parent)?;
        if !parent_meta.is_dir() {
            return Err(GitError::InvalidInput {
                message: "Export destination parent is not a directory.".into(),
            });
        }
    }
    Ok(dest)
}

/// Builds and atomically writes a sanitized JSON diagnostic report to `destination_path`.
pub fn export_diagnostic_bundle_to_path(
    destination_path: &str,
    input: DiagnosticBundleInput,
) -> Result<ExportDiagnosticBundleResult> {
    let dest = validate_export_destination(destination_path)?;
    let parent = dest.parent().ok_or_else(|| GitError::InvalidInput {
        message: "Export destination must include a parent directory.".into(),
    })?;

    let log_files = input
        .log_dir
        .as_deref()
        .map(list_log_files)
        .unwrap_or_default();
    let latest_log_tail = input
        .log_dir
        .as_deref()
        .and_then(|dir| read_latest_log_tail(dir, MAX_LOG_TAIL_BYTES))
        .map(|tail| RedactedLogTail {
            file_name: tail.file_name,
            total_bytes: tail.total_bytes,
            truncated: tail.truncated,
            content: redact_diagnostic_text(&tail.content),
        });

    let git_summary = match input.git_env {
        Some(env) => {
            let exe_name = Path::new(&env.executable)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| redact_diagnostic_text(&env.executable));
            RedactedGitSummary {
                detected: true,
                executable_name: Some(exe_name),
                version_raw: Some(redact_diagnostic_text(&env.version_raw)),
                supported: env.supported,
                source: serde_json::to_value(env.source)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_string)),
                has_custom_path: env.custom_path.is_some(),
                custom_path_error: env.custom_path_error.as_deref().map(redact_diagnostic_text),
                error: None,
            }
        }
        None => RedactedGitSummary {
            detected: false,
            executable_name: None,
            version_raw: None,
            supported: false,
            source: None,
            has_custom_path: false,
            custom_path_error: None,
            error: input.git_error.as_deref().map(redact_diagnostic_text),
        },
    };

    let lfs = LfsDiagnosticStatus {
        installed: input.lfs_status.installed,
        supported: input.lfs_status.supported,
        version_raw: input
            .lfs_status
            .version_raw
            .as_deref()
            .map(redact_diagnostic_text),
        diagnostic: input
            .lfs_status
            .diagnostic
            .as_deref()
            .map(redact_diagnostic_text),
    };

    let recent_command_log = redact_command_entries(&input.command_log_entries);
    let command_log_entries = recent_command_log.len();
    let included_log_file = latest_log_tail.as_ref().map(|t| t.file_name.clone());
    let log_tail_truncated = latest_log_tail.as_ref().is_some_and(|t| t.truncated);

    let bundle = DiagnosticBundle {
        schema_version: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
        exported_at_ms: now_millis(),
        app: DiagnosticAppInfo {
            name: "Tine".to_string(),
            version: input.app_version,
            os: std::env::consts::OS.to_string(),
            arch: std::env::consts::ARCH.to_string(),
            os_family: std::env::consts::FAMILY.to_string(),
        },
        git: git_summary,
        lfs,
        runtime: DiagnosticRuntimeSummary {
            open_repo_count: input.open_repo_count,
            command_log_count: input.command_log_entries.len(),
            logging_active: input.logging_active,
            log_files,
        },
        settings_summary: input.settings_state.as_ref().map(summarize_settings),
        repos_summary: input.repo_config.as_ref().map(summarize_repos),
        recent_command_log,
        latest_log_tail,
    };

    let mut json = serde_json::to_string_pretty(&bundle).map_err(|err| {
        GitError::Internal(format!("Failed to serialize diagnostic bundle: {err}"))
    })?;
    json.push('\n');

    atomic_write(parent, &dest, json.as_bytes()).map_err(GitError::Io)?;

    Ok(ExportDiagnosticBundleResult {
        path: dest.to_string_lossy().into_owned(),
        size_bytes: json.len() as u64,
        included_log_file,
        log_tail_truncated,
        command_log_entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{RecentRepo, RepoSettings};
    use crate::settings::AppSettings;
    use serde_json::Value;
    use tine_git::types::GitExecutableSource;

    fn sample_input(log_dir: PathBuf) -> DiagnosticBundleInput {
        let mut repo_cfg = RepoConfig::default();
        repo_cfg.recent.push(RecentRepo {
            path: "/secret/corp/payroll-repo".into(),
            name: Some("payroll-repo".into()),
            last_opened_at: Some(1234),
        });
        repo_cfg.repo_settings.insert(
            "/secret/corp/payroll-repo".into(),
            RepoSettings {
                proxy: Some(serde_json::json!({
                    "mode": "custom",
                    "url": "http://10.9.8.7:3128"
                })),
                extra: BTreeMap::new(),
            },
        );

        let mut settings = AppSettings::default();
        settings.git.custom_git_path = Some("/opt/private/bin/git".into());
        settings.extra.insert(
            "secretPlugin".into(),
            serde_json::json!({ "token": "TOP_SECRET_TOKEN" }),
        );

        DiagnosticBundleInput {
            app_version: "0.1.0".into(),
            git_env: Some(GitEnvironment {
                executable: "/usr/bin/git".into(),
                version_raw: "git version 2.43.0".into(),
                major: 2,
                minor: 43,
                patch: 0,
                supported: true,
                min_supported: "2.30.0".into(),
                source: GitExecutableSource::Path,
                custom_path: None,
                custom_path_error: None,
            }),
            git_error: None,
            lfs_status: LfsDiagnosticStatus {
                installed: false,
                supported: false,
                version_raw: None,
                diagnostic: Some("Git LFS not installed".into()),
            },
            log_dir: Some(log_dir),
            logging_active: true,
            open_repo_count: 2,
            command_log_entries: vec![CommandLogEntry {
                id: 1,
                timestamp_ms: 1000,
                repo_path: Some("/secret/corp/payroll-repo".into()),
                command: "git fetch https://alice:s3cr3t@git.corp.local/repo.git?token=abc".into(),
                exit_code: Some(128),
                duration_ms: 42,
                stderr_preview: Some("Authorization: Bearer super_secret_jwt_123".into()),
                succeeded: false,
            }],
            settings_state: Some(AppSettingsState {
                settings,
                revision: 1,
                last_client_seq: 1,
                can_save: true,
                save_disabled_reason: None,
                notice: None,
                system_theme: None,
            }),
            repo_config: Some(repo_cfg),
        }
    }

    #[test]
    fn export_diagnostic_bundle_redacts_secrets_paths_and_bounds_log_tail() {
        let dir = tempfile::tempdir().unwrap();
        let log_dir = dir.path().join("logs");
        fs::create_dir_all(&log_dir).unwrap();
        // Write > 300 KiB log file containing sensitive tokens near the end
        let mut log_content = "INFO filler log line padding 0123456789abcdef\n".repeat(7500);
        log_content
            .push_str("ERROR fetch failed https://bob:hunter2@proxy.internal/repo?api_key=xyz\n");
        log_content.push_str("WARN Proxy-Authorization: Basic dXNlcjpwYXNz\n");
        fs::write(log_dir.join("tine.2026-12-27.log"), &log_content).unwrap();

        let dest = dir.path().join("diagnostics.json");
        let res = export_diagnostic_bundle_to_path(dest.to_str().unwrap(), sample_input(log_dir))
            .unwrap();
        assert!(dest.is_file());
        assert_eq!(
            res.included_log_file.as_deref(),
            Some("tine.2026-12-27.log")
        );
        assert!(res.log_tail_truncated);
        assert_eq!(res.command_log_entries, 1);

        let raw = fs::read_to_string(&dest).unwrap();
        // No secrets, tokens, proxy URLs, or private repo paths leaked!
        for forbidden in [
            "s3cr3t",
            "super_secret_jwt_123",
            "hunter2",
            "dXNlcjpwYXNz",
            "api_key=xyz",
            "TOP_SECRET_TOKEN",
            "payroll-repo",
            "10.9.8.7",
            "/opt/private/bin/git",
        ] {
            assert!(
                !raw.contains(forbidden),
                "Diagnostic bundle leaked forbidden string '{forbidden}'"
            );
        }

        let parsed: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed["schemaVersion"], 1);
        assert_eq!(parsed["app"]["version"], "0.1.0");
        assert_eq!(parsed["reposSummary"]["recentCount"], 1);
        assert_eq!(parsed["reposSummary"]["proxyModes"]["custom"], 1);
        assert_eq!(parsed["settingsSummary"]["hasCustomGitPath"], true);
        assert_eq!(parsed["latestLogTail"]["truncated"], true);
        assert!(parsed["latestLogTail"]["content"].as_str().unwrap().len() <= MAX_LOG_TAIL_BYTES);
    }

    #[test]
    fn identity_arguments_and_diagnostics_are_not_exported() {
        let mut logs = sample_input(PathBuf::new()).command_log_entries;
        logs[0].command = "git config --global --replace-all -- user.name Private Name".into();
        logs[0].stderr_preview = Some("Private Mail".into());
        let json = serde_json::to_string(&redact_command_entries(&logs)).unwrap();
        assert!(!json.contains("Private"));
    }

    #[test]
    fn export_rejects_directories_and_symlinks() {
        let dir = tempfile::tempdir().unwrap();

        // Directory rejected
        assert!(
            export_diagnostic_bundle_to_path(
                dir.path().to_str().unwrap(),
                sample_input(dir.path().join("logs"))
            )
            .is_err()
        );

        // Symlink rejected
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let real = dir.path().join("real.txt");
            fs::write(&real, b"keep").unwrap();
            let link = dir.path().join("link.json");
            symlink(&real, &link).unwrap();
            let err = export_diagnostic_bundle_to_path(
                link.to_str().unwrap(),
                sample_input(dir.path().join("logs")),
            )
            .unwrap_err();
            assert!(err.to_string().contains("symbolic link"));
            assert_eq!(fs::read_to_string(&real).unwrap(), "keep");
        }
    }

    #[test]
    fn redacts_windows_backslash_and_forward_slash_home_paths() {
        let input = r"fatal: cannot open C:\Users\alice\repo and C:/Users/alice/other";
        let redacted = redact_diagnostic_text_with_homes(input, &[r"C:\Users\alice"]);
        assert_eq!(redacted, r"fatal: cannot open ~\repo and ~/other");
        assert!(!redacted.contains("alice"));
    }
}
