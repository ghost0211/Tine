use crate::cli::proxy::{
    PROXY_ENV_VARS, ProxyCommandSpec, ProxyConfig, ProxyConfigResolution, ProxyMode,
    parse_proxy_url, redact_text,
};
use crate::cli::validate_non_flag_arg;
use crate::error::{GitError, Result};

use super::types::{ResolvedSubmoduleProxy, SubmoduleProxyInfo, SubmoduleProxySource};

/// Lookup result for a repository's explicit proxy entry in `repos.json`.
/// Distinguishes "no explicit entry configured" from an explicit `FollowSystem`,
/// `Disabled`, `Custom`, or invalid value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExplicitProxyEntry {
    /// No `repoSettings.<path>.proxy` entry exists (or it is null).
    NotConfigured,
    /// An explicit valid proxy configuration exists for this path.
    Configured(ProxyConfig),
    /// An invalid/unsupported proxy entry exists (must fail closed).
    Invalid { reason: String },
}

/// Resolves the effective proxy policy for a submodule operation initiated from a parent repo.
///
/// Priority:
/// 1. Explicit independent proxy configuration on the submodule's path.
/// 2. Parent repository's proxy configuration (inherited when the submodule has no override).
/// 3. Follow system / Git configuration.
///
/// Invalid configurations NEVER silently fall back to another network path.
pub fn resolve_submodule_proxy(
    submodule_override: &ExplicitProxyEntry,
    parent_resolution: &ProxyConfigResolution,
) -> ResolvedSubmoduleProxy {
    match submodule_override {
        ExplicitProxyEntry::Configured(cfg) => {
            let url_display = cfg.url.as_deref().map(redact_text);
            ResolvedSubmoduleProxy {
                info: SubmoduleProxyInfo {
                    mode: cfg.mode,
                    url_display,
                    source: if cfg.mode == ProxyMode::FollowSystem {
                        SubmoduleProxySource::FollowSystem
                    } else {
                        SubmoduleProxySource::SubmoduleOverride
                    },
                    invalid_reason: None,
                },
                effective: Ok(cfg.clone()),
            }
        }
        ExplicitProxyEntry::Invalid { reason } => ResolvedSubmoduleProxy {
            info: SubmoduleProxyInfo {
                mode: ProxyMode::FollowSystem,
                url_display: None,
                source: SubmoduleProxySource::SubmoduleOverride,
                invalid_reason: Some(redact_text(reason)),
            },
            effective: Err(format!(
                "Cannot perform HTTP(S) submodule network operation because the submodule's saved proxy configuration is invalid or unsupported: {}",
                redact_text(reason)
            )),
        },
        ExplicitProxyEntry::NotConfigured => match parent_resolution {
            ProxyConfigResolution::Invalid { reason } => ResolvedSubmoduleProxy {
                info: SubmoduleProxyInfo {
                    mode: ProxyMode::FollowSystem,
                    url_display: None,
                    source: SubmoduleProxySource::InheritedParent,
                    invalid_reason: Some(redact_text(reason)),
                },
                effective: Err(format!(
                    "Cannot perform HTTP(S) submodule network operation because the parent repository's saved proxy configuration is invalid or unsupported: {}",
                    redact_text(reason)
                )),
            },
            ProxyConfigResolution::Valid(parent_cfg) => {
                let source = if parent_cfg.mode == ProxyMode::FollowSystem {
                    SubmoduleProxySource::FollowSystem
                } else {
                    SubmoduleProxySource::InheritedParent
                };
                ResolvedSubmoduleProxy {
                    info: SubmoduleProxyInfo {
                        mode: parent_cfg.mode,
                        url_display: parent_cfg.url.as_deref().map(redact_text),
                        source,
                        invalid_reason: None,
                    },
                    effective: Ok(parent_cfg.clone()),
                }
            }
        },
    }
}

/// Builds per-process Git `-c` proxy arguments and env removals for a submodule
/// operation whose effective transport URL is HTTP(S).
///
/// In addition to `http.proxy` and `remote.<name>.proxy`, this also injects
/// `http.<effective_url>.proxy` when the URL is safe so nested `git clone`/`git fetch`
/// calls cannot be overridden by ambient `http.<url>.proxy`, `http.proxy`,
/// `remote.origin.proxy`, `HTTP_PROXY`, or `NO_PROXY` rules.
pub fn build_submodule_proxy_command_spec(
    resolved: &ResolvedSubmoduleProxy,
    remote_name: &str,
    effective_url: &str,
    is_http: bool,
) -> Result<ProxyCommandSpec> {
    if !is_http {
        return Ok(ProxyCommandSpec::default());
    }
    let config = resolved
        .effective
        .as_ref()
        .map_err(|reason| GitError::InvalidInput {
            message: reason.clone(),
        })?;
    if config.mode == ProxyMode::FollowSystem {
        return Ok(ProxyCommandSpec::default());
    }
    let remote = if remote_name.is_empty() {
        "origin"
    } else {
        remote_name
    };
    validate_non_flag_arg(remote, "remote")?;
    if remote.chars().any(char::is_control) || remote.contains(['=', '\n', '\r']) {
        return Err(GitError::InvalidInput {
            message: "Invalid remote name for submodule proxy override.".into(),
        });
    }
    let trimmed_url = effective_url.trim();
    let include_url_key = !trimmed_url.is_empty()
        && !trimmed_url.chars().any(char::is_control)
        && !trimmed_url.contains(['=', '\n', '\r']);
    match config.mode {
        ProxyMode::FollowSystem => Ok(ProxyCommandSpec::default()),
        ProxyMode::Disabled => {
            let mut config_args = vec![
                "-c".to_string(),
                "http.proxy=".to_string(),
                "-c".to_string(),
                format!("remote.{remote}.proxy="),
            ];
            if remote != "origin" {
                config_args.push("-c".to_string());
                config_args.push("remote.origin.proxy=".to_string());
            }
            if include_url_key {
                config_args.push("-c".to_string());
                config_args.push(format!("http.{trimmed_url}.proxy="));
            }
            Ok(ProxyCommandSpec {
                config_args,
                env_remove: PROXY_ENV_VARS.to_vec(),
                proxy_applied: true,
                custom_proxy: None,
            })
        }
        ProxyMode::Custom => {
            let mut parts = parse_proxy_url(config.url.as_deref().unwrap_or(""))?;
            if parts.port.is_none() {
                let port = parts.effective_port();
                parts.normalized.push_str(&format!(":{port}"));
                parts.port = Some(port);
            }
            let mut config_args = vec![
                "-c".to_string(),
                format!("http.proxy={}", parts.normalized),
                "-c".to_string(),
                format!("remote.{remote}.proxy={}", parts.normalized),
            ];
            if remote != "origin" {
                config_args.push("-c".to_string());
                config_args.push(format!("remote.origin.proxy={}", parts.normalized));
            }
            if include_url_key {
                config_args.push("-c".to_string());
                config_args.push(format!("http.{trimmed_url}.proxy={}", parts.normalized));
            }
            Ok(ProxyCommandSpec {
                config_args,
                env_remove: PROXY_ENV_VARS.to_vec(),
                proxy_applied: true,
                custom_proxy: Some(parts),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_priority_handles_override_inherit_follow_and_invalid_fail_closed() {
        let parent_proxy =
            ProxyConfigResolution::Valid(ProxyConfig::custom("http://127.0.0.1:7890"));
        let parent_direct = ProxyConfigResolution::Valid(ProxyConfig::disabled());
        let parent_follow = ProxyConfigResolution::Valid(ProxyConfig::follow_system());
        let parent_invalid = ProxyConfigResolution::Invalid {
            reason: "bad parent".into(),
        };

        // 1. Submodule override beats parent proxy (custom -> disabled)
        let r1 = resolve_submodule_proxy(
            &ExplicitProxyEntry::Configured(ProxyConfig::disabled()),
            &parent_proxy,
        );
        assert_eq!(r1.info.source, SubmoduleProxySource::SubmoduleOverride);
        assert_eq!(r1.effective.unwrap().mode, ProxyMode::Disabled);

        // 2. Submodule override beats parent direct (disabled -> custom)
        let r2 = resolve_submodule_proxy(
            &ExplicitProxyEntry::Configured(ProxyConfig::custom("http://127.0.0.1:8888")),
            &parent_direct,
        );
        assert_eq!(r2.info.source, SubmoduleProxySource::SubmoduleOverride);
        assert_eq!(
            r2.effective.unwrap().url.as_deref(),
            Some("http://127.0.0.1:8888")
        );

        // 3. No override inherits parent proxy
        let r3 = resolve_submodule_proxy(&ExplicitProxyEntry::NotConfigured, &parent_proxy);
        assert_eq!(r3.info.source, SubmoduleProxySource::InheritedParent);
        assert_eq!(
            r3.effective.unwrap().url.as_deref(),
            Some("http://127.0.0.1:7890")
        );

        // 4. Follow system when neither configured
        let r4 = resolve_submodule_proxy(&ExplicitProxyEntry::NotConfigured, &parent_follow);
        assert_eq!(r4.info.source, SubmoduleProxySource::FollowSystem);
        assert_eq!(r4.effective.unwrap().mode, ProxyMode::FollowSystem);

        // 5. Invalid submodule override fails closed even when parent is valid
        let r5 = resolve_submodule_proxy(
            &ExplicitProxyEntry::Invalid {
                reason: "future mode".into(),
            },
            &parent_proxy,
        );
        assert_eq!(r5.info.source, SubmoduleProxySource::SubmoduleOverride);
        assert!(r5.effective.is_err());

        // 6. Invalid parent fails closed when submodule has no override
        let r6 = resolve_submodule_proxy(&ExplicitProxyEntry::NotConfigured, &parent_invalid);
        assert_eq!(r6.info.source, SubmoduleProxySource::InheritedParent);
        assert!(r6.effective.is_err());

        // 7. Valid submodule override works even if parent config is invalid
        let r7 = resolve_submodule_proxy(
            &ExplicitProxyEntry::Configured(ProxyConfig::disabled()),
            &parent_invalid,
        );
        assert_eq!(r7.info.source, SubmoduleProxySource::SubmoduleOverride);
        assert_eq!(r7.effective.unwrap().mode, ProxyMode::Disabled);
    }

    #[test]
    fn builds_submodule_proxy_spec_for_http_and_skips_non_http() {
        let resolved = resolve_submodule_proxy(
            &ExplicitProxyEntry::NotConfigured,
            &ProxyConfigResolution::Valid(ProxyConfig::custom("http://127.0.0.1")),
        );
        let spec = build_submodule_proxy_command_spec(
            &resolved,
            "upstream",
            "http://example.com/sub.git",
            true,
        )
        .unwrap();
        assert!(spec.proxy_applied);
        assert!(
            spec.config_args
                .contains(&"http.proxy=http://127.0.0.1:80".to_string())
        );
        assert!(
            spec.config_args
                .contains(&"remote.upstream.proxy=http://127.0.0.1:80".to_string())
        );
        assert!(
            spec.config_args
                .contains(&"remote.origin.proxy=http://127.0.0.1:80".to_string())
        );
        assert!(
            spec.config_args
                .contains(&"http.http://example.com/sub.git.proxy=http://127.0.0.1:80".to_string())
        );
        assert_eq!(spec.env_remove, PROXY_ENV_VARS);

        let ssh = build_submodule_proxy_command_spec(
            &resolved,
            "origin",
            "git@github.com:org/sub.git",
            false,
        )
        .unwrap();
        assert!(!ssh.proxy_applied);
        assert!(ssh.config_args.is_empty());
        assert!(ssh.env_remove.is_empty());
    }
}
