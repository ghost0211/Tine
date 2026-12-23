use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::cli::proxy::{redact_text, redact_url_credentials};
use crate::error::{GitError, Result};

/// Maximum accepted length for a submodule URL, path, name, or branch.
pub const MAX_SUBMODULE_FIELD_LEN: usize = 2048;

/// Returns a redacted URL string safe for UI display, logs, and diagnostics.
/// Removes embedded HTTP(S)/URL passwords, query strings, and fragments while
/// preserving normal SSH usernames such as `git@github.com:org/repo.git`.
pub fn display_submodule_url(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some((scheme, _)) = trimmed.split_once("://") {
        let lower = scheme.to_ascii_lowercase();
        let base = trimmed.split(['?', '#']).next().unwrap_or_default();
        if matches!(lower.as_str(), "ssh" | "git+ssh") {
            // Preserve non-password SSH usernames (`ssh://git@host/repo`), redact passwords (`user:pass@`).
            let redacted = redact_ssh_url_password_only(base);
            return if base.len() != trimmed.len() {
                format!("{redacted}?…")
            } else {
                redacted
            };
        }
        let clean = redact_url_credentials(base);
        return if base.len() != trimmed.len() {
            format!("{clean}?…")
        } else {
            clean
        };
    }
    // SCP-like SSH syntax (`git@github.com:owner/repo.git`): keep username unless it carries `:pass@`.
    if let Some((before_colon, after_colon)) = trimmed.split_once(':')
        && !before_colon.is_empty()
        && !after_colon.is_empty()
        && !before_colon.contains(['/', '\\'])
        && !is_windows_drive_prefix(trimmed)
    {
        if let Some((userinfo, host)) = before_colon.rsplit_once('@')
            && userinfo.contains(':')
        {
            return format!("***@{host}:{after_colon}");
        }
        return trimmed.to_string();
    }
    redact_text(trimmed)
}

fn redact_ssh_url_password_only(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else {
        return redact_url_credentials(url);
    };
    let (authority, path) = match rest.split_once('/') {
        Some((a, p)) => (a, Some(p)),
        None => (rest, None),
    };
    let clean_authority = if let Some((userinfo, host)) = authority.rsplit_once('@') {
        if userinfo.contains(':') {
            format!("***@{host}")
        } else {
            authority.to_string()
        }
    } else {
        authority.to_string()
    };
    match path {
        Some(p) => format!("{scheme}://{clean_authority}/{p}"),
        None => format!("{scheme}://{clean_authority}"),
    }
}

fn has_control_or_nul(value: &str) -> bool {
    value.chars().any(|c| c.is_control() || c == '\0')
}

fn is_windows_drive_prefix(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
}

/// Validates a submodule relative path from untrusted `.gitmodules` or user input.
/// Rejects directory traversal (`..`), absolute paths, Windows drive/UNC prefixes,
/// backslashes, `.git` segments (case-insensitive), trailing slashes, empty segments,
/// and control/NUL characters. Leading `-` paths are allowed and handled with `--` / `./`.
pub fn validate_submodule_path(raw: &str) -> Result<String> {
    if raw.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Submodule path cannot be empty.".into(),
        });
    }
    if raw.len() > MAX_SUBMODULE_FIELD_LEN {
        return Err(GitError::InvalidInput {
            message: "Submodule path is too long.".into(),
        });
    }
    if has_control_or_nul(raw) {
        return Err(GitError::InvalidInput {
            message: "Submodule path cannot contain control or NUL characters.".into(),
        });
    }
    if raw.starts_with('/') || raw.starts_with('\\') || raw.starts_with(r"\\") {
        return Err(GitError::InvalidInput {
            message: "Submodule path must be relative to the repository root.".into(),
        });
    }
    if is_windows_drive_prefix(raw)
        || (raw.len() >= 2 && raw.as_bytes()[0].is_ascii_alphabetic() && raw.as_bytes()[1] == b':')
    {
        return Err(GitError::InvalidInput {
            message: "Submodule path cannot contain a Windows drive prefix.".into(),
        });
    }
    if raw.contains('\\') {
        return Err(GitError::InvalidInput {
            message: "Use forward slashes ('/') in submodule paths.".into(),
        });
    }
    if raw.ends_with('/') || raw.contains("//") {
        return Err(GitError::InvalidInput {
            message: "Submodule path must be normalized without empty segments or trailing slash."
                .into(),
        });
    }
    for segment in raw.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(GitError::InvalidInput {
                message: format!("Disallowed path segment in submodule path: {raw}"),
            });
        }
        if segment.eq_ignore_ascii_case(".git") {
            return Err(GitError::InvalidInput {
                message: "Submodule path cannot point inside a .git directory.".into(),
            });
        }
        // Reject Windows 8.3 short alias for `.git` or trailing dot/space tricks on `.git`.
        let trimmed_win = segment.trim_end_matches(['.', ' ']);
        if trimmed_win.eq_ignore_ascii_case(".git")
            || trimmed_win.eq_ignore_ascii_case("git~1")
            || trimmed_win.is_empty()
        {
            return Err(GitError::InvalidInput {
                message: "Submodule path cannot reference .git.".into(),
            });
        }
        // Reject Windows alternate data stream / colon separators inside a path segment.
        if segment.contains(':') {
            return Err(GitError::InvalidInput {
                message: "Submodule path segments cannot contain ':'.".into(),
            });
        }
    }
    // Double-check via std::path::Path components as defense in depth.
    let path = Path::new(raw);
    if path.is_absolute() {
        return Err(GitError::InvalidInput {
            message: "Submodule path must be relative to the repository root.".into(),
        });
    }
    for comp in path.components() {
        match comp {
            Component::Normal(_) => {}
            _ => {
                return Err(GitError::InvalidInput {
                    message: format!("Disallowed path component in submodule path: {raw}"),
                });
            }
        }
    }
    Ok(raw.to_string())
}

/// Formats a validated submodule path as a safe Git pathspec/argv entry.
/// Leading-dash paths receive a `./` prefix where Git subcommands may inspect options.
pub fn safe_dot_relative_path(validated_path: &str) -> String {
    if validated_path.starts_with('-') {
        format!("./{validated_path}")
    } else {
        validated_path.to_string()
    }
}

/// Validates a submodule logical name for add/config operations.
/// Allows leading dashes when safely passed via `--` / `submodule.<name>.*`,
/// while rejecting `=`, newlines, control characters, NUL, and `..` / `.git` path escapes.
pub fn validate_submodule_name(raw: &str) -> Result<String> {
    if raw.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Submodule name cannot be empty.".into(),
        });
    }
    if raw.len() > MAX_SUBMODULE_FIELD_LEN {
        return Err(GitError::InvalidInput {
            message: "Submodule name is too long.".into(),
        });
    }
    if has_control_or_nul(raw) {
        return Err(GitError::InvalidInput {
            message: "Submodule name cannot contain control or NUL characters.".into(),
        });
    }
    if raw.contains(['=', '\\']) {
        return Err(GitError::InvalidInput {
            message: "Submodule name cannot contain '=' or '\\'.".into(),
        });
    }
    if raw.starts_with('/') || raw.ends_with('/') || raw.contains("//") {
        return Err(GitError::InvalidInput {
            message: "Submodule name cannot start or end with '/' or contain empty segments."
                .into(),
        });
    }
    for segment in raw.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(GitError::InvalidInput {
                message: "Submodule name cannot contain '.', '..', or empty segments.".into(),
            });
        }
        if segment
            .trim_end_matches(['.', ' '])
            .eq_ignore_ascii_case(".git")
        {
            return Err(GitError::InvalidInput {
                message: "Submodule name cannot contain a '.git' segment.".into(),
            });
        }
    }
    validate_submodule_path(raw)?;
    if raw.contains(':') {
        return Err(GitError::InvalidInput {
            message: "Submodule name cannot contain ':'.".into(),
        });
    }
    Ok(raw.to_string())
}

/// Returns true if a submodule name is safe to embed inside a Git `-c submodule.<name>.<key>=...` config key.
pub fn is_safe_config_submodule_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !has_control_or_nul(name)
        && !name.contains(['=', '\n', '\r', '\\'])
}

/// Validates a submodule URL submitted by the user when adding a new submodule.
/// - Rejects embedded credentials in HTTP/HTTPS URLs.
/// - Preserves normal SSH usernames such as `git@github.com:org/repo.git`.
/// - Rejects dangerous external remote helpers (`ext::`, `fd::`, etc.), leading `-`, and control characters.
pub fn validate_submodule_add_url(raw: &str) -> Result<String> {
    if raw.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Repository URL cannot be empty.".into(),
        });
    }
    if raw.len() > MAX_SUBMODULE_FIELD_LEN {
        return Err(GitError::InvalidInput {
            message: "Repository URL is too long.".into(),
        });
    }
    if has_control_or_nul(raw) || raw.chars().any(|c| c.is_whitespace()) {
        return Err(GitError::InvalidInput {
            message: "Repository URL cannot contain whitespace or control characters.".into(),
        });
    }
    if raw.starts_with('-') {
        return Err(GitError::InvalidInput {
            message: "Repository URL cannot start with '-'.".into(),
        });
    }
    if raw.contains(['?', '#']) {
        return Err(GitError::InvalidInput {
            message: "Remove query parameters and fragments before saving a URL in .gitmodules."
                .into(),
        });
    }
    if is_disallowed_remote_helper(raw) {
        return Err(GitError::InvalidInput {
            message: "Unsupported or unsafe Git remote helper URL.".into(),
        });
    }
    if let Some((scheme_raw, rest)) = raw.split_once("://") {
        let scheme = scheme_raw.to_ascii_lowercase();
        match scheme.as_str() {
            "http" | "https" => {
                if rest.is_empty() {
                    return Err(GitError::InvalidInput {
                        message: "Repository URL is missing a host and path.".into(),
                    });
                }
                let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
                if authority.is_empty() {
                    return Err(GitError::InvalidInput {
                        message: "Repository URL is missing a host.".into(),
                    });
                }
                if authority.contains('@') {
                    return Err(GitError::InvalidInput {
                        message: "Embedded usernames, passwords, or tokens in HTTP/HTTPS submodule URLs are not allowed. Use your system Git Credential Manager or SSH instead.".into(),
                    });
                }
                if rest.contains('\\') {
                    return Err(GitError::InvalidInput {
                        message: "Repository URL cannot contain backslashes.".into(),
                    });
                }
                return Ok(raw.to_string());
            }
            "ssh" | "git+ssh" => {
                if rest.is_empty() {
                    return Err(GitError::InvalidInput {
                        message: "SSH URL is missing a host and path.".into(),
                    });
                }
                let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
                if let Some((userinfo, _)) = authority.rsplit_once('@')
                    && userinfo.contains(':')
                {
                    return Err(GitError::InvalidInput {
                        message: "Embedded passwords in SSH URLs are not allowed. Use SSH keys or your SSH agent instead.".into(),
                    });
                }
                return Ok(raw.to_string());
            }
            "git" | "file" => {
                if rest.is_empty() {
                    return Err(GitError::InvalidInput {
                        message: "Repository URL is missing a path.".into(),
                    });
                }
                return Ok(raw.to_string());
            }
            _ => {
                return Err(GitError::InvalidInput {
                    message: format!("Unsupported repository URL scheme: {scheme}://"),
                });
            }
        }
    }
    // SCP-like SSH syntax (`[user@]host:path`)
    if let Some((before_colon, after_colon)) = raw.split_once(':')
        && !before_colon.is_empty()
        && !after_colon.is_empty()
        && !before_colon.contains(['/', '\\'])
        && !is_windows_drive_prefix(raw)
    {
        if let Some((userinfo, _)) = before_colon.rsplit_once('@')
            && userinfo.contains(':')
        {
            return Err(GitError::InvalidInput {
                message: "Embedded passwords in SSH URLs are not allowed. Use SSH keys or your SSH agent instead.".into(),
            });
        }
        return Ok(raw.to_string());
    }
    // Relative submodule URL (`./foo` or `../bar`) or local path
    if raw.starts_with("./")
        || raw.starts_with("../")
        || raw.starts_with('/')
        || is_windows_drive_prefix(raw)
        || raw.starts_with(r"\\")
    {
        return Ok(raw.to_string());
    }
    Err(GitError::InvalidInput {
        message: "Enter a valid HTTP(S), SSH, git://, file://, relative (./ or ../), or local repository URL.".into(),
    })
}

/// Checks for dangerous Git remote helper syntax such as `ext::cmd` or `fd::...`
/// that could execute arbitrary local commands.
pub fn is_disallowed_remote_helper(raw: &str) -> bool {
    let trimmed = raw.trim();
    if let Some((helper, _)) = trimmed.split_once("::") {
        let lower = helper.to_ascii_lowercase();
        if !lower.is_empty()
            && !lower.contains('/')
            && !lower.contains('\\')
            && lower
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'-' || b == b'_')
        {
            return true;
        }
    }
    if let Some((scheme, _)) = trimmed.split_once("://") {
        let lower = scheme.to_ascii_lowercase();
        if !matches!(
            lower.as_str(),
            "http" | "https" | "ssh" | "git+ssh" | "git" | "file"
        ) {
            return true;
        }
    }
    false
}

/// Resolves a submodule path inside `workdir` while verifying that no parent
/// component or final entry escapes the working tree via a symbolic link.
pub fn resolve_safe_submodule_dir(workdir: &Path, relative_path: &str) -> Result<PathBuf> {
    let validated = validate_submodule_path(relative_path)?;
    let canonical_root = fs::canonicalize(workdir).map_err(|err| GitError::InvalidInput {
        message: format!(
            "Working tree is unavailable ({}): {err}",
            workdir.to_string_lossy()
        ),
    })?;
    let mut current = canonical_root.clone();
    let segments: Vec<&str> = validated.split('/').collect();
    for (idx, seg) in segments.iter().enumerate() {
        let next = current.join(seg);
        match fs::symlink_metadata(&next) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(GitError::InvalidInput {
                        message: format!(
                            "Submodule path traverses or points to a symbolic link: {validated}"
                        ),
                    });
                }
                let is_last = idx + 1 == segments.len();
                if !is_last && !meta.is_dir() {
                    return Err(GitError::InvalidInput {
                        message: format!(
                            "Parent component of submodule path is not a directory: {validated}"
                        ),
                    });
                }
                current = next;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                for rem in &segments[idx..] {
                    current.push(rem);
                }
                return Ok(current);
            }
            Err(err) => return Err(GitError::Io(err)),
        }
    }
    if !current.starts_with(&canonical_root) {
        return Err(GitError::InvalidInput {
            message: format!("Submodule path escapes the repository working tree: {validated}"),
        });
    }
    Ok(current)
}

/// Verifies `.gitmodules` inside `workdir` is not a symlink and does not escape the repository.
pub fn inspect_gitmodules_path(workdir: &Path) -> Result<Option<PathBuf>> {
    let canonical_root = fs::canonicalize(workdir).map_err(|err| GitError::InvalidInput {
        message: format!(
            "Working tree is unavailable ({}): {err}",
            workdir.to_string_lossy()
        ),
    })?;
    let candidate = canonical_root.join(".gitmodules");
    match fs::symlink_metadata(&candidate) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(GitError::InvalidInput {
                    message: ".gitmodules is a symbolic link and will not be read or modified."
                        .into(),
                });
            }
            if !meta.is_file() {
                return Err(GitError::InvalidInput {
                    message: ".gitmodules is not a regular file.".into(),
                });
            }
            Ok(Some(candidate))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(GitError::Io(err)),
    }
}

/// Resolves a Git submodule relative URL (`./foo` or `../bar`) against a parent remote URL.
pub fn resolve_relative_url(parent_remote_url: &str, relative_url: &str) -> Result<String> {
    let rel = relative_url.trim();
    if !rel.starts_with("./") && !rel.starts_with("../") {
        return Ok(rel.to_string());
    }
    let base = parent_remote_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Cannot resolve relative submodule URL because the parent repository has no remote URL.".into(),
        });
    }

    // Handle scheme URLs (`http://host/org/repo.git`, `ssh://git@host/org/repo.git`, `file:///a/b`)
    if let Some((scheme, rest)) = base.split_once("://") {
        let (authority, path_part) = match rest.split_once('/') {
            Some((a, p)) => (a, p),
            None => (rest, ""),
        };
        let joined = apply_relative_segments(path_part, rel)?;
        if scheme.eq_ignore_ascii_case("file") {
            return Ok(format!("{scheme}://{authority}/{joined}"));
        }
        return Ok(format!("{scheme}://{authority}/{joined}"));
    }

    // Handle SCP-like SSH syntax (`git@github.com:org/repo.git`)
    if let Some((before_colon, after_colon)) = base.split_once(':')
        && !before_colon.is_empty()
        && !before_colon.contains(['/', '\\'])
        && !is_windows_drive_prefix(base)
    {
        let joined = apply_relative_segments(after_colon, rel)?;
        return Ok(format!("{before_colon}:{joined}"));
    }

    // Local filesystem path
    let has_leading_slash = base.starts_with('/');
    let joined = apply_relative_segments(base.trim_start_matches('/'), rel)?;
    if has_leading_slash {
        Ok(format!("/{joined}"))
    } else if is_windows_drive_prefix(base) {
        let drive = &base[..2];
        let tail = base[2..].replace('\\', "/");
        let joined_win = apply_relative_segments(tail.trim_start_matches('/'), rel)?;
        Ok(format!("{drive}/{joined_win}"))
    } else {
        Ok(joined)
    }
}

fn apply_relative_segments(base_path: &str, relative_url: &str) -> Result<String> {
    let mut parts: Vec<&str> = base_path
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    for seg in relative_url.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Err(GitError::InvalidInput {
                        message: "Relative submodule URL climbs above the parent remote root."
                            .into(),
                    });
                }
            }
            other => parts.push(other),
        }
    }
    Ok(parts.join("/"))
}

/// Validates a submodule branch name (allows `.` special syntax when reading,
/// rejects `.` when adding a new submodule unless intended — callers choose).
pub fn validate_submodule_branch(raw: &str, allow_dot: bool) -> Result<String> {
    if raw.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Branch name cannot be empty.".into(),
        });
    }
    if raw == "." {
        if allow_dot {
            return Ok(".".into());
        }
        return Err(GitError::InvalidInput {
            message: "Enter a concrete branch name when adding a submodule.".into(),
        });
    }
    if raw.len() > 256 || has_control_or_nul(raw) || raw.chars().any(char::is_whitespace) {
        return Err(GitError::InvalidInput {
            message: "Branch name contains disallowed whitespace or control characters.".into(),
        });
    }
    if raw.starts_with('-') || raw.contains("..") || raw.ends_with('/') || raw.starts_with('/') {
        return Err(GitError::InvalidInput {
            message: "Branch name is not a valid Git branch name.".into(),
        });
    }
    if raw
        .chars()
        .any(|c| matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\'))
    {
        return Err(GitError::InvalidInput {
            message: "Branch name contains disallowed Git ref characters.".into(),
        });
    }
    Ok(raw.to_string())
}

/// Strips Windows verbatim prefixes (`\\?\` / `\\?\UNC\`) to match M3 Part 1 config keys.
pub fn simplify_path_key(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{rest}");
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    text
}

/// Builds the canonical configuration key for a submodule path under `parent_workdir`.
pub fn submodule_config_key(parent_workdir: &Path, relative_path: &str) -> PathBuf {
    let root = fs::canonicalize(parent_workdir).unwrap_or_else(|_| parent_workdir.to_path_buf());
    let mut path = root;
    for seg in relative_path.split('/').filter(|s| !s.is_empty()) {
        path.push(seg);
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_rejects_submodule_paths() {
        assert_eq!(validate_submodule_path("libs/core").unwrap(), "libs/core");
        assert_eq!(
            validate_submodule_path("依赖/带 空格/[sub]").unwrap(),
            "依赖/带 空格/[sub]"
        );
        assert_eq!(validate_submodule_path("-dash/sub").unwrap(), "-dash/sub");
        assert_eq!(safe_dot_relative_path("-dash/sub"), "./-dash/sub");
        assert_eq!(safe_dot_relative_path("libs/sub"), "libs/sub");

        for bad in [
            "",
            "/etc/passwd",
            "../outside",
            "libs/../outside",
            "./libs/sub",
            "libs//sub",
            "libs/sub/",
            ".git",
            ".GIT/modules/foo",
            "libs/.git/config",
            "libs/.git.",
            r"C:\repo\sub",
            r"\\server\share\sub",
            r"libs\sub",
            "libs/sub\0x",
            "libs/sub\n",
            "libs/a:b",
            "C:relative",
        ] {
            assert!(
                validate_submodule_path(bad).is_err(),
                "should reject path {bad:?}"
            );
        }
    }

    #[test]
    fn validates_urls_and_redacts_secrets_while_preserving_ssh_user() {
        assert_eq!(
            validate_submodule_add_url("https://github.com/org/repo.git").unwrap(),
            "https://github.com/org/repo.git"
        );
        assert_eq!(
            validate_submodule_add_url("git@github.com:org/repo.git").unwrap(),
            "git@github.com:org/repo.git"
        );
        assert_eq!(
            validate_submodule_add_url("ssh://git@github.com/org/repo.git").unwrap(),
            "ssh://git@github.com/org/repo.git"
        );
        assert_eq!(
            validate_submodule_add_url("../sibling.git").unwrap(),
            "../sibling.git"
        );

        for bad in [
            "",
            "https://alice:secret@github.com/org/repo.git",
            "http://token@127.0.0.1:8080/repo.git",
            "https://example.com/repo.git?token=secret",
            "ssh://alice:secret@host/repo.git",
            "ext::sh -c whoami",
            "fd::1",
            "--upload-pack=evil",
            "ftp://example.com/repo.git",
            "https://example.com/repo with spaces.git",
            "https://example.com/repo.git\n",
        ] {
            let err =
                validate_submodule_add_url(bad).expect_err(&format!("should reject url {bad:?}"));
            assert!(!err.to_string().contains("secret"));
        }

        assert_eq!(
            display_submodule_url("https://alice:secret@github.com/org/repo.git?token=xyz#h"),
            "https://***@github.com/org/repo.git?…"
        );
        assert_eq!(
            display_submodule_url("git@github.com:org/repo.git"),
            "git@github.com:org/repo.git"
        );
        assert_eq!(
            display_submodule_url("ssh://git@github.com/org/repo.git"),
            "ssh://git@github.com/org/repo.git"
        );
        assert_eq!(
            display_submodule_url("ssh://alice:pass@host/org/repo.git"),
            "ssh://***@host/org/repo.git"
        );
    }

    #[test]
    fn resolves_relative_urls_across_schemes() {
        assert_eq!(
            resolve_relative_url("https://example.com/org/parent.git", "../lib.git").unwrap(),
            "https://example.com/org/lib.git"
        );
        assert_eq!(
            resolve_relative_url("https://example.com/org/parent.git", "./nested.git").unwrap(),
            "https://example.com/org/parent.git/nested.git"
        );
        assert_eq!(
            resolve_relative_url("git@github.com:org/parent.git", "../lib.git").unwrap(),
            "git@github.com:org/lib.git"
        );
        assert_eq!(
            resolve_relative_url("/tmp/remotes/parent.git", "../sub.git").unwrap(),
            "/tmp/remotes/sub.git"
        );
        assert!(resolve_relative_url("", "../sub.git").is_err());
        assert!(resolve_relative_url("https://example.com/a", "../../../bad").is_err());
    }

    #[test]
    fn rejects_symlink_escape_for_submodule_dir() {
        let dir = tempfile::tempdir().unwrap();
        let work = dir.path().join("repo");
        fs::create_dir_all(&work).unwrap();
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            std::os::unix::fs::symlink(outside.path(), work.join("escape")).unwrap();
            assert!(resolve_safe_submodule_dir(&work, "escape").is_err());
            assert!(resolve_safe_submodule_dir(&work, "escape/child").is_err());
        }
        assert!(resolve_safe_submodule_dir(&work, "libs/sub").is_ok());
    }
}
