use std::fmt;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::cli::validate_non_flag_arg;
use crate::error::{GitError, Result};

/// Maximum accepted length for a custom HTTP/HTTPS proxy URL.
pub const MAX_PROXY_URL_LEN: usize = 2048;

/// Environment variables that influence Git/libcurl HTTP proxy selection or bypass.
/// All of these are removed from the child process environment in `Disabled` and
/// `Custom` modes so ambient proxy settings and `NO_PROXY` rules cannot override
/// the repository's explicit policy.
pub const PROXY_ENV_VARS: &[&str] = &[
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "http_proxy",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
];

/// Per-repository HTTP/HTTPS proxy mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProxyMode {
    /// Inherit system environment variables and Git configuration untouched.
    #[default]
    FollowSystem,
    /// Disable HTTP/HTTPS proxies and connect directly.
    Disabled,
    /// Route HTTP/HTTPS Git traffic through the configured proxy URL.
    Custom,
}

/// Per-repository HTTP/HTTPS proxy configuration.
#[derive(Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub mode: ProxyMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

impl fmt::Debug for ProxyConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProxyConfig")
            .field("mode", &self.mode)
            .field("url", &self.url.as_deref().map(redact_text))
            .finish()
    }
}

impl ProxyConfig {
    pub fn follow_system() -> Self {
        Self {
            mode: ProxyMode::FollowSystem,
            url: None,
        }
    }

    pub fn disabled() -> Self {
        Self {
            mode: ProxyMode::Disabled,
            url: None,
        }
    }

    pub fn custom(url: impl Into<String>) -> Self {
        Self {
            mode: ProxyMode::Custom,
            url: Some(url.into()),
        }
    }

    /// Validates this configuration and returns its canonical representation.
    pub fn validated(&self) -> Result<Self> {
        match self.mode {
            ProxyMode::FollowSystem => Ok(Self::follow_system()),
            ProxyMode::Disabled => Ok(Self::disabled()),
            ProxyMode::Custom => {
                let raw = self.url.as_deref().unwrap_or("");
                let normalized = validate_proxy_url(raw)?;
                Ok(Self::custom(normalized))
            }
        }
    }
}

/// Result of inspecting a raw `repoSettings.<path>.proxy` JSON value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProxyConfigResolution {
    Valid(ProxyConfig),
    Invalid { reason: String },
}

/// Parses a persisted JSON value from `repos.json` without silently dropping
/// invalid or future-format proxy settings.
pub fn parse_proxy_config_value(value: Option<&Value>) -> ProxyConfigResolution {
    let Some(value) = value else {
        return ProxyConfigResolution::Valid(ProxyConfig::follow_system());
    };
    if value.is_null() {
        return ProxyConfigResolution::Valid(ProxyConfig::follow_system());
    }
    let Some(obj) = value.as_object() else {
        return ProxyConfigResolution::Invalid {
            reason: "Saved proxy configuration must be a JSON object.".into(),
        };
    };
    let Some(mode_val) = obj.get("mode") else {
        return ProxyConfigResolution::Invalid {
            reason: "Saved proxy configuration is missing a supported mode field.".into(),
        };
    };
    let Some(mode_str) = mode_val.as_str() else {
        return ProxyConfigResolution::Invalid {
            reason: "Saved proxy mode must be a string.".into(),
        };
    };
    let mode = match mode_str {
        "followSystem" => ProxyMode::FollowSystem,
        "disabled" => ProxyMode::Disabled,
        "custom" => ProxyMode::Custom,
        other => {
            let safe_mode = redact_text(other);
            let truncated: String = safe_mode.chars().take(64).collect();
            return ProxyConfigResolution::Invalid {
                reason: format!(
                    "Saved proxy mode \"{truncated}\" is not supported by this version of Tine."
                ),
            };
        }
    };
    let url = match obj.get("url") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some(text.clone()),
        Some(_) => {
            return ProxyConfigResolution::Invalid {
                reason: "Saved proxy URL must be a string.".into(),
            };
        }
    };
    let candidate = ProxyConfig { mode, url };
    match candidate.validated() {
        Ok(valid) => ProxyConfigResolution::Valid(valid),
        Err(err) => ProxyConfigResolution::Invalid {
            reason: redact_text(&err.to_string()),
        },
    }
}

/// Parsed components of a validated HTTP/HTTPS proxy URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyUrlParts {
    pub scheme: String,
    /// Host without surrounding IPv6 brackets (e.g. `127.0.0.1`, `::1`, `proxy.example.com`).
    pub host: String,
    pub port: Option<u16>,
    pub normalized: String,
}

impl ProxyUrlParts {
    /// Returns the effective TCP port, defaulting to 80 for `http` and 443 for `https`.
    pub fn effective_port(&self) -> u16 {
        self.port
            .unwrap_or(if self.scheme == "https" { 443 } else { 80 })
    }
}

fn invalid_proxy(message: impl Into<String>) -> GitError {
    GitError::InvalidInput {
        message: message.into(),
    }
}

fn has_disallowed_control_or_whitespace(raw: &str) -> bool {
    raw.chars().any(|ch| {
        ch.is_control()
            || ch.is_whitespace()
            || ('\u{200B}'..='\u{200F}').contains(&ch)
            || ('\u{202A}'..='\u{202E}').contains(&ch)
            || ('\u{2066}'..='\u{2069}').contains(&ch)
    })
}

/// Validates and normalizes a custom HTTP/HTTPS proxy URL.
/// Never echoes the raw input in error messages so accidental credentials cannot leak.
pub fn validate_proxy_url(raw: &str) -> Result<String> {
    parse_proxy_url(raw).map(|parts| parts.normalized)
}

/// Validates a custom HTTP/HTTPS proxy URL and returns its parsed components.
pub fn parse_proxy_url(raw: &str) -> Result<ProxyUrlParts> {
    if raw.is_empty() {
        return Err(invalid_proxy(
            "Enter an HTTP or HTTPS proxy URL, for example http://127.0.0.1:7890.",
        ));
    }
    if raw.len() > MAX_PROXY_URL_LEN {
        return Err(invalid_proxy(
            "Proxy URL is too long (maximum 2048 characters).",
        ));
    }
    if has_disallowed_control_or_whitespace(raw) {
        return Err(invalid_proxy(
            "Proxy URL cannot contain whitespace or control characters.",
        ));
    }
    if raw.starts_with('-') {
        return Err(invalid_proxy(
            "Proxy URL cannot start with '-'. Use http:// or https://.",
        ));
    }
    if raw.contains('\\') {
        return Err(invalid_proxy("Proxy URL cannot contain backslashes."));
    }
    let Some((scheme_raw, rest)) = raw.split_once("://") else {
        return Err(invalid_proxy(
            "Proxy URL must start with http:// or https:// (for example http://127.0.0.1:7890).",
        ));
    };
    let scheme = scheme_raw.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(invalid_proxy(
            "Only http:// and https:// proxy URLs are supported. SOCKS and PAC proxies are not supported.",
        ));
    }
    if rest.is_empty() {
        return Err(invalid_proxy(
            "Proxy URL is missing a host name or IP address.",
        ));
    }
    if rest.contains(['?', '#']) {
        return Err(invalid_proxy(
            "Proxy URL cannot contain query parameters or fragments.",
        ));
    }
    let (authority, path) = match rest.split_once('/') {
        Some((authority, tail)) => (authority, Some(tail)),
        None => (rest, None),
    };
    if let Some(tail) = path
        && !tail.is_empty()
    {
        return Err(invalid_proxy(
            "Proxy URL cannot contain a path. Use only scheme, host, and optional port.",
        ));
    }
    if authority.is_empty() {
        return Err(invalid_proxy(
            "Proxy URL is missing a host name or IP address.",
        ));
    }
    if authority.contains('@') {
        return Err(invalid_proxy(
            "Proxy URLs with embedded usernames or passwords are not supported. Use a credential-less local forwarding proxy (for example, for enterprise NTLM environments) instead.",
        ));
    }
    if authority.contains('%') {
        return Err(invalid_proxy(
            "Proxy URL cannot contain percent-encoded characters in the host or port.",
        ));
    }
    if !authority.is_ascii() {
        return Err(invalid_proxy(
            "Proxy URL host must use ASCII characters (use Punycode for internationalized domains).",
        ));
    }

    let (host, is_ipv6, port_str) = if let Some(after_open) = authority.strip_prefix('[') {
        let Some((addr_str, after_close)) = after_open.split_once(']') else {
            return Err(invalid_proxy(
                "IPv6 proxy address must be enclosed in brackets, for example http://[::1]:7890.",
            ));
        };
        let addr = Ipv6Addr::from_str(addr_str).map_err(|_| {
            invalid_proxy("Invalid IPv6 address in proxy URL (example: http://[::1]:7890).")
        })?;
        let port_str = if after_close.is_empty() {
            None
        } else if let Some(port) = after_close.strip_prefix(':') {
            Some(port)
        } else {
            return Err(invalid_proxy(
                "Invalid characters after IPv6 address in proxy URL.",
            ));
        };
        (addr.to_string(), true, port_str)
    } else if authority.contains('[') || authority.contains(']') {
        return Err(invalid_proxy(
            "Invalid bracket syntax in proxy URL. Use http://[::1]:7890 for IPv6 addresses.",
        ));
    } else {
        match authority.split_once(':') {
            Some((host_part, port_part)) => {
                if port_part.contains(':') {
                    return Err(invalid_proxy(
                        "IPv6 proxy addresses must be enclosed in brackets, for example http://[::1]:7890.",
                    ));
                }
                (host_part.to_ascii_lowercase(), false, Some(port_part))
            }
            None => (authority.to_ascii_lowercase(), false, None),
        }
    };

    if !is_ipv6 {
        validate_ipv4_or_hostname(&host)?;
    }

    let port = match port_str {
        None => None,
        Some("") => {
            return Err(invalid_proxy("Proxy URL port cannot be empty after ':'."));
        }
        Some(text) => {
            if !text.bytes().all(|b| b.is_ascii_digit()) {
                return Err(invalid_proxy(
                    "Proxy URL port must contain digits only (1-65535).",
                ));
            }
            let parsed = text
                .parse::<u16>()
                .map_err(|_| invalid_proxy("Proxy URL port must be between 1 and 65535."))?;
            if parsed == 0 {
                return Err(invalid_proxy("Proxy URL port must be between 1 and 65535."));
            }
            Some(parsed)
        }
    };

    let host_formatted = if is_ipv6 {
        format!("[{host}]")
    } else {
        host.clone()
    };
    let normalized = match port {
        Some(port) => format!("{scheme}://{host_formatted}:{port}"),
        None => format!("{scheme}://{host_formatted}"),
    };
    Ok(ProxyUrlParts {
        scheme,
        host,
        port,
        normalized,
    })
}

fn validate_ipv4_or_hostname(host: &str) -> Result<()> {
    if host.is_empty() {
        return Err(invalid_proxy(
            "Proxy URL is missing a host name or IP address.",
        ));
    }
    if host.len() > 253 {
        return Err(invalid_proxy("Proxy hostname is too long."));
    }
    if host.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        Ipv4Addr::from_str(host).map_err(|_| {
            invalid_proxy("Invalid IPv4 address in proxy URL (example: http://127.0.0.1:7890).")
        })?;
        return Ok(());
    }
    if host.starts_with('.') || host.ends_with('.') || host.contains("..") {
        return Err(invalid_proxy("Invalid hostname syntax in proxy URL."));
    }
    for label in host.split('.') {
        if label.is_empty() || label.len() > 63 {
            return Err(invalid_proxy("Invalid hostname label in proxy URL."));
        }
        let bytes = label.as_bytes();
        if !bytes[0].is_ascii_alphanumeric() || !bytes[bytes.len() - 1].is_ascii_alphanumeric() {
            return Err(invalid_proxy(
                "Proxy hostname labels must start and end with a letter or digit.",
            ));
        }
        if !bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
        {
            return Err(invalid_proxy(
                "Proxy hostname can only contain letters, digits, hyphens, and dots.",
            ));
        }
    }
    Ok(())
}

/// Transport protocol classified from an effective Git remote URL.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteTransport {
    Http,
    Https,
    Ssh,
    Git,
    File,
    Local,
    Other,
}

impl RemoteTransport {
    pub fn is_http(self) -> bool {
        matches!(self, Self::Http | Self::Https)
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Http => "HTTP",
            Self::Https => "HTTPS",
            Self::Ssh => "SSH",
            Self::Git => "git://",
            Self::File => "file://",
            Self::Local => "local path",
            Self::Other => "non-HTTP",
        }
    }
}

/// Classifies an effective Git remote URL into its transport family.
pub fn classify_remote_transport(url: &str) -> RemoteTransport {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return RemoteTransport::Other;
    }
    if let Some((scheme, _)) = trimmed.split_once("://") {
        return match scheme.to_ascii_lowercase().as_str() {
            "http" => RemoteTransport::Http,
            "https" => RemoteTransport::Https,
            "ssh" | "git+ssh" => RemoteTransport::Ssh,
            "git" => RemoteTransport::Git,
            "file" => RemoteTransport::File,
            _ => RemoteTransport::Other,
        };
    }
    // Windows drive paths (C:\repo or C:/repo) and UNC paths (\\server\share) are local.
    let bytes = trimmed.as_bytes();
    if (bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/'))
        || trimmed.starts_with(r"\\")
        || trimmed.starts_with('/')
        || trimmed.starts_with("./")
        || trimmed.starts_with("../")
        || trimmed.starts_with(".\\")
        || trimmed.starts_with("..\\")
        || trimmed.starts_with('~')
    {
        return RemoteTransport::Local;
    }
    // SCP-like SSH syntax: `[user@]host:path` (only when there is no path separator before `:`).
    if let Some((before_colon, after_colon)) = trimmed.split_once(':')
        && !before_colon.is_empty()
        && !after_colon.is_empty()
        && !before_colon.contains(['/', '\\'])
    {
        return RemoteTransport::Ssh;
    }
    RemoteTransport::Local
}

/// Per-invocation Git proxy injection plan applied strictly to one network child process.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ProxyCommandSpec {
    /// Leading Git `-c key=value` arguments to pass before the subcommand.
    pub config_args: Vec<String>,
    /// Proxy-related environment variables to remove from the child process only.
    pub env_remove: Vec<&'static str>,
    /// Whether proxy injection actively applies to this command.
    pub proxy_applied: bool,
    /// Parsed custom proxy URL when `mode == Custom` and `proxy_applied == true`.
    pub custom_proxy: Option<ProxyUrlParts>,
}

/// Builds per-process Git CLI arguments and environment removals for a network command.
///
/// Verified against Git's precedence rules:
/// - `remote.<name>.proxy` overrides `http.proxy`, `http.<url>.proxy`, `http.<redirect>.proxy`,
///   `http.<pushurl>.proxy`, `GIT_CONFIG_*` env entries, and `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`.
/// - Clearing `NO_PROXY`/`no_proxy` in `Custom` mode prevents libcurl from bypassing the explicit proxy.
/// - Setting both `http.proxy=` and `remote.<name>.proxy=` plus clearing proxy env vars in `Disabled`
///   mode guarantees direct connections without modifying global or repository Git config files.
/// - Non-HTTP(S) remotes (`ssh`, `git@host:path`, `git://`, `file://`, local paths) are untouched.
pub fn build_proxy_command_spec(
    config: &ProxyConfig,
    remote: &str,
    remote_is_http: bool,
) -> Result<ProxyCommandSpec> {
    if !remote_is_http || config.mode == ProxyMode::FollowSystem {
        return Ok(ProxyCommandSpec::default());
    }
    validate_non_flag_arg(remote, "remote")?;
    if remote.chars().any(char::is_control) || remote.contains(['=', '\n', '\r']) {
        return Err(invalid_proxy("Invalid remote name for proxy override."));
    }
    match config.mode {
        ProxyMode::FollowSystem => Ok(ProxyCommandSpec::default()),
        ProxyMode::Disabled => Ok(ProxyCommandSpec {
            config_args: vec![
                "-c".to_string(),
                "http.proxy=".to_string(),
                "-c".to_string(),
                format!("remote.{remote}.proxy="),
            ],
            env_remove: PROXY_ENV_VARS.to_vec(),
            proxy_applied: true,
            custom_proxy: None,
        }),
        ProxyMode::Custom => {
            let mut parts = parse_proxy_url(config.url.as_deref().unwrap_or(""))?;
            // Git/libcurl can default to port 1080 even for an http:// proxy.
            if parts.port.is_none() {
                let port = parts.effective_port();
                parts.normalized.push_str(&format!(":{port}"));
                parts.port = Some(port);
            }
            Ok(ProxyCommandSpec {
                config_args: vec![
                    "-c".to_string(),
                    format!("http.proxy={}", parts.normalized),
                    "-c".to_string(),
                    format!("remote.{remote}.proxy={}", parts.normalized),
                ],
                env_remove: PROXY_ENV_VARS.to_vec(),
                proxy_applied: true,
                custom_proxy: Some(parts),
            })
        }
    }
}

/// Redacts embedded URL credentials, query/fragment values, and auth headers in free-form text.
pub fn redact_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let (body, newline) = match line.strip_suffix('\n') {
            Some(stripped) => (stripped, "\n"),
            None => (line, ""),
        };
        out.push_str(&redact_line(body));
        out.push_str(newline);
    }
    out
}

fn redact_line(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    // A single diagnostic may include a URL before an Authorization header.
    let header_end = lower
        .match_indices("authorization")
        .find_map(|(pos, name)| {
            let tail = lower[pos + name.len()..].trim_start();
            tail.starts_with(':').then_some(line.len() - tail.len() + 1)
        });
    let mut out = String::with_capacity(line.len());
    let prefix = &line[..header_end.unwrap_or(line.len())];
    for part in prefix.split_inclusive(char::is_whitespace) {
        let (token, ws) = part.split_at(part.trim_end().len());
        out.push_str(&redact_token(token));
        out.push_str(ws);
    }
    if let Some(end) = header_end {
        if !line[end..].trim().is_empty() {
            out.push_str(" ***");
        }
        if line.ends_with('\r') {
            out.push('\r');
        }
    }
    redact_auth_schemes(&out)
}

fn redact_token(token: &str) -> String {
    if !token.contains("://") {
        // libcurl diagnostics may report a proxy as user:password@host:port.
        if let Some((userinfo, host)) = token.rsplit_once('@')
            && userinfo.contains(':')
            && !userinfo.contains(['/', '\\'])
        {
            return format!("***@{host}");
        }
        return token.to_string();
    }
    let mut result = String::with_capacity(token.len());
    let mut pieces = token.split("://");
    result.push_str(pieces.next().unwrap_or_default());
    for piece in pieces {
        result.push_str("://");
        // Commas, semicolons, quotes and parentheses can be part of userinfo.
        let path = piece.split(['?', '#']).next().unwrap_or_default();
        let authority = path.split('/').next().unwrap_or_default();
        if let Some((_, host)) = authority.rsplit_once('@') {
            result.push_str("***@");
            result.push_str(host);
            result.push_str(&path[authority.len()..]);
        } else {
            result.push_str(path);
        }
        if path.len() < piece.len() {
            result.push_str("?…");
            break;
        }
    }
    result
}

fn redact_auth_schemes(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut pending = None;
    for part in text.split_inclusive(char::is_whitespace) {
        let (token, ws) = part.split_at(part.trim_end().len());
        if !token.is_empty() {
            if let Some(basic) = pending.take() {
                if basic && token.eq_ignore_ascii_case("authentication") {
                    result.push_str(token);
                } else {
                    result.push_str("***");
                }
            } else {
                let name = token
                    .rsplit(|c: char| !c.is_ascii_alphanumeric())
                    .next()
                    .unwrap_or("");
                if name.eq_ignore_ascii_case("bearer") || name.eq_ignore_ascii_case("basic") {
                    pending = Some(name.eq_ignore_ascii_case("basic"));
                }
                result.push_str(token);
            }
        }
        result.push_str(ws);
    }
    result
}

/// Redacts embedded credentials (`user:pass@`) and query/fragment values in a single URL or arg.
pub fn redact_url_credentials(arg: &str) -> String {
    redact_token(arg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_supported_proxy_urls_and_normalizes() {
        assert_eq!(
            validate_proxy_url("http://127.0.0.1:7890").unwrap(),
            "http://127.0.0.1:7890"
        );
        assert_eq!(
            validate_proxy_url("HTTP://Localhost:3128/").unwrap(),
            "http://localhost:3128"
        );
        assert_eq!(
            validate_proxy_url("https://PROXY.example.com:8443").unwrap(),
            "https://proxy.example.com:8443"
        );
        assert_eq!(
            validate_proxy_url("http://[::1]:7890").unwrap(),
            "http://[::1]:7890"
        );
        assert_eq!(
            validate_proxy_url("http://[2001:0db8::1]:8080").unwrap(),
            "http://[2001:db8::1]:8080"
        );
        assert_eq!(
            validate_proxy_url("https://proxy.example.com").unwrap(),
            "https://proxy.example.com"
        );
        assert_eq!(
            parse_proxy_url("https://proxy.example.com")
                .unwrap()
                .effective_port(),
            443
        );
        assert_eq!(
            parse_proxy_url("http://127.0.0.1:07890")
                .unwrap()
                .normalized,
            "http://127.0.0.1:7890"
        );
    }

    #[test]
    fn rejects_invalid_protocols_ports_credentials_and_injection() {
        let invalid_cases = [
            "",
            "   ",
            "127.0.0.1:7890",
            "socks5://127.0.0.1:1080",
            "socks4://127.0.0.1:1080",
            "socks5h://127.0.0.1:1080",
            "ftp://proxy.example.com:21",
            "file:///tmp/proxy",
            "pac://example.com/proxy.pac",
            "http://alice:s3cr3t@127.0.0.1:7890",
            "https://token@proxy.example.com:8443",
            "http://127.0.0.1:0",
            "http://127.0.0.1:65536",
            "http://127.0.0.1:abc",
            "http://127.0.0.1:",
            "http://999.999.999.999:7890",
            "http://::1:7890",
            "http://[::1",
            "http://[not-ipv6]:7890",
            "http://127.0.0.1:7890/path",
            "http://127.0.0.1:7890?token=secret",
            "http://127.0.0.1:7890#frag",
            "http://127.0.0.1:7890\n",
            "http://127.0.0.1:7890\r\n",
            "http://127.0.0.1:7890\0",
            " http://127.0.0.1:7890",
            "http://127.0.0.1:7890;whoami",
            "http://127.0.0.1:7890 $(id)",
            "http://127.0.0.1:7890\\evil",
            "http://proxy%40host:7890",
            "-c http.proxy=http://127.0.0.1:7890",
            "http://-bad.example.com:7890",
            "http://bad..example.com:7890",
            "http://例え.jp:7890",
        ];
        for raw in invalid_cases {
            let err = validate_proxy_url(raw).expect_err(&format!("should reject {raw:?}"));
            let msg = err.to_string();
            assert!(
                !msg.contains("s3cr3t"),
                "error leaked secret for {raw:?}: {msg}"
            );
            assert!(
                !msg.contains("token@"),
                "error leaked token for {raw:?}: {msg}"
            );
            assert!(
                !msg.contains("secret"),
                "error leaked query secret for {raw:?}: {msg}"
            );
        }
    }

    #[test]
    fn builds_command_specs_for_all_modes_and_transports() {
        let follow =
            build_proxy_command_spec(&ProxyConfig::follow_system(), "origin", true).unwrap();
        assert!(!follow.proxy_applied);
        assert!(follow.config_args.is_empty());
        assert!(follow.env_remove.is_empty());

        let disabled = build_proxy_command_spec(&ProxyConfig::disabled(), "origin", true).unwrap();
        assert!(disabled.proxy_applied);
        assert_eq!(
            disabled.config_args,
            vec!["-c", "http.proxy=", "-c", "remote.origin.proxy="]
        );
        assert_eq!(disabled.env_remove, PROXY_ENV_VARS);

        let custom =
            build_proxy_command_spec(&ProxyConfig::custom("http://[::1]:7890"), "team/fork", true)
                .unwrap();
        assert!(custom.proxy_applied);
        assert_eq!(
            custom.config_args,
            vec![
                "-c",
                "http.proxy=http://[::1]:7890",
                "-c",
                "remote.team/fork.proxy=http://[::1]:7890",
            ]
        );
        assert_eq!(custom.env_remove, PROXY_ENV_VARS);
        assert_eq!(custom.custom_proxy.as_ref().unwrap().host, "::1");
        assert_eq!(custom.custom_proxy.as_ref().unwrap().effective_port(), 7890);

        // Non-HTTP remotes never receive proxy overrides.
        let ssh = build_proxy_command_spec(
            &ProxyConfig::custom("http://127.0.0.1:7890"),
            "origin",
            false,
        )
        .unwrap();
        assert!(!ssh.proxy_applied);
        assert!(ssh.config_args.is_empty());
        assert!(ssh.env_remove.is_empty());

        // Remote flag/key injection is rejected.
        assert!(build_proxy_command_spec(&ProxyConfig::disabled(), "--evil", true).is_err());
        assert!(build_proxy_command_spec(&ProxyConfig::disabled(), "a=b", true).is_err());
    }

    #[test]
    fn classifies_remote_transports() {
        assert_eq!(
            classify_remote_transport("http://tfs.local/repo.git"),
            RemoteTransport::Http
        );
        assert_eq!(
            classify_remote_transport("HTTPS://github.com/a/b.git"),
            RemoteTransport::Https
        );
        assert_eq!(
            classify_remote_transport("ssh://git@github.com/a/b.git"),
            RemoteTransport::Ssh
        );
        assert_eq!(
            classify_remote_transport("git@github.com:a/b.git"),
            RemoteTransport::Ssh
        );
        assert_eq!(
            classify_remote_transport("git://example.com/a.git"),
            RemoteTransport::Git
        );
        assert_eq!(
            classify_remote_transport("file:///tmp/repo.git"),
            RemoteTransport::File
        );
        assert_eq!(
            classify_remote_transport("/tmp/repo.git"),
            RemoteTransport::Local
        );
        assert_eq!(
            classify_remote_transport(r"C:\repos\alpha"),
            RemoteTransport::Local
        );
        assert_eq!(
            classify_remote_transport(r"\\server\share\repo.git"),
            RemoteTransport::Local
        );
        assert!(!RemoteTransport::Ssh.is_http());
        assert!(RemoteTransport::Https.is_http());
    }

    #[test]
    fn parses_valid_and_invalid_json_proxy_values() {
        assert_eq!(
            parse_proxy_config_value(None),
            ProxyConfigResolution::Valid(ProxyConfig::follow_system())
        );
        assert_eq!(
            parse_proxy_config_value(Some(&serde_json::json!({ "mode": "disabled" }))),
            ProxyConfigResolution::Valid(ProxyConfig::disabled())
        );
        assert_eq!(
            parse_proxy_config_value(Some(&serde_json::json!({
                "mode": "custom",
                "url": "http://127.0.0.1:7890"
            }))),
            ProxyConfigResolution::Valid(ProxyConfig::custom("http://127.0.0.1:7890"))
        );
        assert!(matches!(
            parse_proxy_config_value(Some(&serde_json::json!({ "mode": "future-http-proxy" }))),
            ProxyConfigResolution::Invalid { .. }
        ));
        assert!(matches!(
            parse_proxy_config_value(Some(&serde_json::json!({ "future": "reserved" }))),
            ProxyConfigResolution::Invalid { .. }
        ));
        assert!(matches!(
            parse_proxy_config_value(Some(&serde_json::json!({
                "mode": "custom",
                "url": "http://user:pass@127.0.0.1:7890"
            }))),
            ProxyConfigResolution::Invalid { .. }
        ));
    }

    #[test]
    fn proxy_command_pins_scheme_defaults_even_when_git_defaults_to_1080() {
        for (scheme, port) in [("http", 80), ("https", 443)] {
            let config = ProxyConfig::custom(format!("{scheme}://proxy.test"));
            let spec = build_proxy_command_spec(&config, "origin", true).unwrap();
            assert_eq!(
                spec.config_args[3],
                format!("remote.origin.proxy={scheme}://proxy.test:{port}")
            );
        }
    }

    #[test]
    fn masks_mixed_headers_and_url_punctuation() {
        for diagnostic in [
            "https://user:TOPSECRET@host/repo Authorization: Bearer more",
            "fatal: unable to access 'https://a:TOPSECRET;other@host/repo'",
            "http://a:TOPSECRET,foo@proxy:8080",
            "http://a:TOPSECRET)pass@proxy:8080",
            "https://example/repo?token=one;TOPSECRET",
            "proxy-authorization : NTLM TOPSECRET",
            "Bearer  TOPSECRET",
            "Bad proxy 'u:TOPSECRET@proxy:8080'",
            "https://a:x@host,https://b:TOPSECRET@host/b.git",
            "https://a:x@host/a.git,https://b:TOPSECRET@host/b.git",
        ] {
            assert!(!redact_text(diagnostic).contains("TOPSECRET"));
        }
    }

    #[test]
    fn redacts_urls_headers_tokens_and_debug_output() {
        let debug = format!(
            "{:?}",
            ProxyConfig::custom("http://alice:hunter2@127.0.0.1:7890")
        );
        assert!(!debug.contains("hunter2"));
        assert!(!debug.contains("alice"));
        assert!(debug.contains("***@127.0.0.1:7890"));

        let line = "fatal: unable to access 'https://u:p@ss@host.example/repo.git?token=topsecret' via http://bob:pw@proxy:8080";
        let redacted = redact_text(line);
        assert!(!redacted.contains("p@ss"));
        assert!(!redacted.contains("topsecret"));
        assert!(!redacted.contains("bob:pw"));
        assert!(redacted.contains("https://***@host.example/repo.git?…"));
        assert!(redacted.contains("http://***@proxy:8080"));

        let header =
            "Proxy-Authorization: NTLM TlRMTVNTUAABAAAAB4IIogAAAAAAAAAAAAAAAAAAAAAGAbEdAAAADw==";
        let redacted_header = redact_text(header);
        assert!(!redacted_header.contains("TlRMTVNT"));
        assert!(redacted_header.contains("Proxy-Authorization: ***"));

        let bearer = "error: rejected Bearer eyJhbGciOiJIUzI1NiJ9.secret";
        let redacted_bearer = redact_text(bearer);
        assert!(!redacted_bearer.contains("eyJhbGciOiJIUzI1NiJ9"));

        // Preserve ordinary prose.
        assert_eq!(
            redact_text("HTTP Basic authentication failed"),
            "HTTP Basic authentication failed"
        );
    }
}
