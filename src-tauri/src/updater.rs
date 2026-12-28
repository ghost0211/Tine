use std::time::{SystemTime, UNIX_EPOCH};

use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::settings::UpdateChannel;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterConfigStatus {
    pub configured: bool,
    pub current_version: String,
    pub channel: UpdateChannel,
    pub auto_check: bool,
    pub skipped_version: Option<String>,
    pub endpoints_configured: bool,
    pub pubkey_configured: bool,
    pub endpoints: Vec<String>,
    pub unconfigured_reason: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum UpdateCheckStatus {
    Unconfigured,
    UpToDate,
    Available,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdateInfo {
    pub check_id: Option<String>,
    pub version: String,
    pub current_version: String,
    pub date: Option<String>,
    pub notes: Option<String>,
    pub channel: UpdateChannel,
    pub is_prerelease: bool,
    pub skipped: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub status: UpdateCheckStatus,
    pub current_version: String,
    pub channel: UpdateChannel,
    pub available: Option<AvailableUpdateInfo>,
    pub message: Option<String>,
    pub checked_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum UpdateProgressEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        version: String,
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        chunk_length: usize,
        downloaded_bytes: u64,
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Finished {
        version: String,
        downloaded_bytes: u64,
    },
    #[serde(rename_all = "camelCase")]
    Installing { version: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallResult {
    pub version: String,
    pub installed: bool,
    pub restart_required: bool,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSelection {
    pub check_id: String,
    pub version: String,
    pub channel: UpdateChannel,
}

impl UpdateSelection {
    fn accepts(&self, requested: &Self, channel: UpdateChannel, generation: Option<&str>) -> bool {
        self == requested && self.channel == channel && generation == Some(&self.check_id)
    }
}

#[derive(Default)]
pub(crate) struct UpdateSlot {
    pub generation: Option<String>,
    pub pending: Option<(UpdateSelection, tauri_plugin_updater::Update)>,
    pub verified: Option<Vec<u8>>,
}

impl UpdateSlot {
    pub fn begin(&mut self, id: &str) {
        *self = Self {
            generation: Some(id.to_owned()),
            ..Self::default()
        };
    }

    pub fn matches(&self, selection: &UpdateSelection, channel: UpdateChannel) -> bool {
        self.pending.as_ref().is_some_and(|(ticket, update)| {
            ticket.accepts(selection, channel, self.generation.as_deref())
                && update.version == selection.version
        })
    }
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
}

fn newest_manifest(releases: &[Release]) -> Option<(Version, String)> {
    releases
        .iter()
        .filter(|r| !r.draft && r.assets.iter().any(|a| a.name == "latest.json"))
        .filter_map(|r| {
            let tag = &r.tag_name;
            let version = Version::parse(tag.strip_prefix('v')?).ok()?;
            Some((
                version,
                format!("https://github.com/ghost0211/Tine/releases/download/{tag}/latest.json"),
            ))
        })
        .max_by(|a, b| a.0.cmp_precedence(&b.0))
}

/// GitHub's /latest excludes RCs. Discover only public version tags with a
/// manifest, then let the updater verify downloads against the embedded key.
pub async fn preview_manifest() -> Result<(Version, String), String> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // Match the provider enabled by tauri-plugin-updater for its own HTTPS client.
        #[allow(
            deprecated,
            reason = "Tauri updater 2.14 uses rustls ring with rustls-no-provider"
        )]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let releases = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent(concat!("Tine/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?
        .get("https://api.github.com/repos/ghost0211/Tine/releases?per_page=100")
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?
        .json::<Vec<Release>>()
        .await
        .map_err(|e| e.to_string())?;
    newest_manifest(&releases).ok_or_else(|| "No published update manifest found.".into())
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Parses a semantic version string, allowing an optional leading `v` or `V`.
pub fn parse_semver(raw: &str) -> Result<Version, String> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    Version::parse(stripped).map_err(|err| format!("Invalid semantic version '{trimmed}': {err}"))
}

/// Returns true if `candidate` should be offered as an update from `current` on `channel`.
/// - `Stable` channel ignores any candidate with a non-empty pre-release identifier.
/// - `Prerelease` channel accepts both newer stable and newer pre-release builds.
pub fn should_offer_update(current: &Version, candidate: &Version, channel: UpdateChannel) -> bool {
    if !candidate.cmp_precedence(current).is_gt() {
        return false;
    }
    if channel == UpdateChannel::Stable && !candidate.pre.is_empty() {
        return false;
    }
    true
}

/// Returns true if `candidate` matches the user's configured `skipped_version`.
pub fn is_version_skipped(candidate: &Version, skipped_version: Option<&str>) -> bool {
    let Some(raw) = skipped_version else {
        return false;
    };
    match parse_semver(raw) {
        Ok(skipped) => *candidate == skipped,
        Err(_) => candidate.to_string() == raw.trim().trim_start_matches(['v', 'V']),
    }
}

/// Evaluates whether a configured Tauri updater public key looks like a real
/// base64-encoded minisign public key (non-empty and not a placeholder).
pub fn is_valid_updater_pubkey(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.len() < 40 {
        return false;
    }
    let upper = trimmed.to_ascii_uppercase();
    if upper.contains("REPLACE") || upper.contains("PLACEHOLDER") || upper.contains("YOUR_") {
        return false;
    }
    // Minisign public keys in Tauri are standard base64 with no whitespace/control chars.
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return false;
    }
    decode_base64_str(trimmed).is_some_and(|decoded| {
        let mut lines = decoded.lines().filter(|line| !line.trim().is_empty());
        let first = lines.next().unwrap_or("");
        let second = lines.next().unwrap_or("");
        first.starts_with("untrusted comment:") && second.len() >= 40
    })
}

fn decode_base64_str(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }
    let (chunks, remainder) = bytes.as_chunks::<4>();
    if !remainder.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(chunks.len() * 3);
    for chunk in chunks {
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (idx, &b) in chunk.iter().enumerate() {
            if b == b'=' {
                if idx < 2 {
                    return None;
                }
                pad += 1;
                vals[idx] = 0;
            } else {
                if pad > 0 {
                    return None;
                }
                vals[idx] = match b {
                    b'A'..=b'Z' => b - b'A',
                    b'a'..=b'z' => b - b'a' + 26,
                    b'0'..=b'9' => b - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return None,
                };
            }
        }
        out.push((vals[0] << 2) | (vals[1] >> 4));
        if pad < 2 {
            out.push((vals[1] << 4) | (vals[2] >> 2));
        }
        if pad == 0 {
            out.push((vals[2] << 6) | vals[3]);
        }
    }
    String::from_utf8(out).ok()
}

/// Extracts updater endpoints and pubkey from the Tauri `plugins.updater` JSON config value.
pub fn inspect_updater_plugin_config(
    plugin_value: Option<&Value>,
    current_version: String,
    channel: UpdateChannel,
    auto_check: bool,
    skipped_version: Option<String>,
) -> UpdaterConfigStatus {
    let endpoints: Vec<String> = plugin_value
        .and_then(|v| v.get("endpoints"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let pubkey_raw = plugin_value
        .and_then(|v| v.get("pubkey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");

    let endpoints_configured = !endpoints.is_empty();
    let pubkey_configured = is_valid_updater_pubkey(pubkey_raw);
    let configured = endpoints_configured && pubkey_configured;

    let unconfigured_reason = if configured {
        None
    } else if !endpoints_configured && !pubkey_configured {
        Some(
            "Auto-updater endpoints and signing public key are not configured in this build."
                .into(),
        )
    } else if !endpoints_configured {
        Some("Auto-updater endpoints are not configured in this build.".into())
    } else {
        Some(
            "Auto-updater signing public key is not configured in this build. Local/dev builds do not check for signed updates."
                .into(),
        )
    };

    UpdaterConfigStatus {
        configured,
        current_version,
        channel,
        auto_check,
        skipped_version,
        endpoints_configured,
        pubkey_configured,
        endpoints,
        unconfigured_reason,
    }
}

/// Pure evaluation helper used by both runtime checks and unit tests to classify a candidate release.
pub fn evaluate_release_candidate(
    current_version: &str,
    candidate_version: &str,
    date: Option<String>,
    notes: Option<String>,
    channel: UpdateChannel,
    skipped_version: Option<&str>,
) -> UpdateCheckResult {
    let checked_at_ms = now_millis();
    let current = match parse_semver(current_version) {
        Ok(v) => v,
        Err(err) => {
            return UpdateCheckResult {
                status: UpdateCheckStatus::Error,
                current_version: current_version.to_string(),
                channel,
                available: None,
                message: Some(err),
                checked_at_ms,
            };
        }
    };
    let candidate = match parse_semver(candidate_version) {
        Ok(v) => v,
        Err(err) => {
            return UpdateCheckResult {
                status: UpdateCheckStatus::Error,
                current_version: current.to_string(),
                channel,
                available: None,
                message: Some(err),
                checked_at_ms,
            };
        }
    };

    if !should_offer_update(&current, &candidate, channel) {
        return UpdateCheckResult {
            status: UpdateCheckStatus::UpToDate,
            current_version: current.to_string(),
            channel,
            available: None,
            message: None,
            checked_at_ms,
        };
    }

    let skipped = is_version_skipped(&candidate, skipped_version);
    UpdateCheckResult {
        status: UpdateCheckStatus::Available,
        current_version: current.to_string(),
        channel,
        available: Some(AvailableUpdateInfo {
            check_id: None,
            version: candidate.to_string(),
            current_version: current.to_string(),
            date,
            notes,
            channel,
            is_prerelease: !candidate.pre.is_empty(),
            skipped,
        }),
        message: None,
        checked_at_ms,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn expired_or_mismatched_install_tickets_are_rejected() {
        let ticket = UpdateSelection {
            check_id: "one".into(),
            channel: UpdateChannel::Stable,
            version: "1.1.0".into(),
        };
        let mut slot = UpdateSlot::default();
        slot.begin("one");
        let accepts =
            |s: &UpdateSelection, channel| ticket.accepts(s, channel, slot.generation.as_deref());
        assert!(accepts(&ticket, UpdateChannel::Stable));
        assert!(!accepts(&ticket, UpdateChannel::Prerelease));
        assert!(!accepts(
            &UpdateSelection {
                version: "1.1.1".into(),
                ..ticket.clone()
            },
            UpdateChannel::Stable
        ));
        slot.verified = Some(vec![1]);
        slot.begin("two");
        assert!(!ticket.accepts(&ticket, UpdateChannel::Stable, slot.generation.as_deref()));
        assert!(slot.verified.is_none());
    }

    #[test]
    fn preview_includes_rc_and_newer_stable_but_not_drafts_or_unsigned_releases() {
        let published = |tag: &str| Release {
            tag_name: tag.into(),
            draft: false,
            assets: vec![Asset {
                name: "latest.json".into(),
            }],
        };
        let mut releases = vec![
            published("v1.0.0"),
            published("v1.1.0-rc.1"),
            published("v2.0.0"),
            published("v3.0.0"),
        ];
        releases[2].draft = true;
        releases[3].assets.clear();
        let (version, url) = newest_manifest(&releases).unwrap();
        assert!(url.ends_with("/v1.1.0-rc.1/latest.json"));
        assert!(!should_offer_update(
            &Version::new(1, 0, 0),
            &version,
            UpdateChannel::Stable
        ));
        releases.push(published("v1.1.0"));
        assert_eq!(newest_manifest(&releases).unwrap().0, Version::new(1, 1, 0));
    }

    use super::*;

    fn encode_base64(input: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        let mut i = 0;
        while i < input.len() {
            let b0 = input[i];
            let b1 = if i + 1 < input.len() { input[i + 1] } else { 0 };
            let b2 = if i + 2 < input.len() { input[i + 2] } else { 0 };
            out.push(TABLE[(b0 >> 2) as usize] as char);
            out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
            if i + 1 < input.len() {
                out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
            } else {
                out.push('=');
            }
            if i + 2 < input.len() {
                out.push(TABLE[(b2 & 0x3f) as usize] as char);
            } else {
                out.push('=');
            }
            i += 3;
        }
        out
    }

    #[test]
    fn semver_and_channel_filtering_work_correctly() {
        let cur = parse_semver("1.0.0").unwrap();
        let patch = parse_semver("v1.0.1").unwrap();
        let pre = parse_semver("1.1.0-rc.1").unwrap();
        let older = parse_semver("0.9.9").unwrap();

        assert!(should_offer_update(&cur, &patch, UpdateChannel::Stable));
        assert!(!should_offer_update(&cur, &cur, UpdateChannel::Stable));
        assert!(!should_offer_update(&cur, &older, UpdateChannel::Stable));
        // Stable ignores prerelease
        assert!(!should_offer_update(&cur, &pre, UpdateChannel::Stable));
        // Prerelease channel accepts both prerelease and stable
        assert!(should_offer_update(&cur, &pre, UpdateChannel::Prerelease));
        assert!(should_offer_update(&cur, &patch, UpdateChannel::Prerelease));
    }

    #[test]
    fn skipped_version_evaluation_flags_matching_release() {
        let res = evaluate_release_candidate(
            "1.0.0",
            "1.1.0",
            Some("2026-12-27T00:00:00Z".into()),
            Some("Release notes".into()),
            UpdateChannel::Stable,
            Some("1.1.0"),
        );
        assert_eq!(res.status, UpdateCheckStatus::Available);
        let avail = res.available.unwrap();
        assert_eq!(avail.version, "1.1.0");
        assert!(avail.skipped);
        assert!(!avail.is_prerelease);

        let not_skipped = evaluate_release_candidate(
            "1.0.0",
            "1.2.0-beta.1",
            None,
            None,
            UpdateChannel::Prerelease,
            Some("1.1.0"),
        );
        assert_eq!(not_skipped.status, UpdateCheckStatus::Available);
        let avail2 = not_skipped.available.unwrap();
        assert!(!avail2.skipped);
        assert!(avail2.is_prerelease);

        let stable_filtered = evaluate_release_candidate(
            "1.0.0",
            "1.2.0-beta.1",
            None,
            None,
            UpdateChannel::Stable,
            None,
        );
        assert_eq!(stable_filtered.status, UpdateCheckStatus::UpToDate);
    }

    #[test]
    fn inspects_plugin_config_unconfigured_and_configured() {
        let empty = inspect_updater_plugin_config(
            Some(&serde_json::json!({
                "endpoints": ["https://github.com/ghost0211/Tine/releases/latest/download/latest.json"],
                "pubkey": ""
            })),
            "0.1.0".into(),
            UpdateChannel::Stable,
            true,
            None,
        );
        assert!(!empty.configured);
        assert!(empty.endpoints_configured);
        assert!(!empty.pubkey_configured);
        assert!(empty.unconfigured_reason.is_some());

        let fake_minisign = "untrusted comment: minisign public key: ABCDEF0123456789\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n";
        let valid_b64 = encode_base64(fake_minisign.as_bytes());
        let configured = inspect_updater_plugin_config(
            Some(&serde_json::json!({
                "endpoints": ["https://github.com/ghost0211/Tine/releases/latest/download/latest.json"],
                "pubkey": valid_b64
            })),
            "0.1.0".into(),
            UpdateChannel::Prerelease,
            false,
            Some("1.0.1".into()),
        );
        assert!(configured.configured);
        assert!(configured.endpoints_configured);
        assert!(configured.pubkey_configured);
        assert!(configured.unconfigured_reason.is_none());
    }

    #[test]
    fn bundled_tauri_conf_has_valid_updater_configuration() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("src-tauri/tauri.conf.json must be valid JSON");
        assert_eq!(
            conf.pointer("/bundle/createUpdaterArtifacts")
                .and_then(Value::as_bool),
            Some(false),
            "createUpdaterArtifacts must stay false in repo config so local unsigned builds work"
        );
        let updater_cfg = conf.pointer("/plugins/updater");
        let pubkey = updater_cfg
            .and_then(|v| v.get("pubkey"))
            .and_then(Value::as_str)
            .unwrap_or("");
        assert!(
            is_valid_updater_pubkey(pubkey),
            "plugins.updater.pubkey must be a valid base64 minisign public key"
        );
        assert_eq!(
            updater_cfg
                .and_then(|v| v.pointer("/windows/installMode"))
                .and_then(Value::as_str),
            Some("passive")
        );
        let parsed_cfg: tauri_plugin_updater::Config = serde_json::from_value(
            updater_cfg
                .cloned()
                .expect("plugins.updater must exist in src-tauri/tauri.conf.json"),
        )
        .expect("plugins.updater must deserialize cleanly into tauri_plugin_updater::Config");
        assert!(!parsed_cfg.endpoints.is_empty());
        assert_eq!(parsed_cfg.pubkey, pubkey);
        assert!(parsed_cfg.windows.is_some());

        let status = inspect_updater_plugin_config(
            updater_cfg,
            conf.get("version")
                .and_then(Value::as_str)
                .unwrap_or("1.0.0")
                .to_string(),
            UpdateChannel::Stable,
            true,
            None,
        );
        assert!(status.configured);
        assert!(status.endpoints_configured);
        assert!(status.pubkey_configured);
        assert!(status.unconfigured_reason.is_none());
    }
}
