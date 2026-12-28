use crate::cli::GitCommandRunner;
use crate::error::{ErrorCode, GitError, Result};
use crate::types::GlobalGitIdentity;

pub const MAX_GIT_IDENTITY_NAME_CHARS: usize = 256;
pub const MAX_GIT_IDENTITY_EMAIL_CHARS: usize = 320;

pub fn validate_identity_field(raw: &str, field: &str, max_chars: usize) -> Result<String> {
    if raw.chars().any(|ch| ch.is_control() || ch == '\0') {
        return Err(GitError::InvalidInput {
            message: format!("{field} cannot contain control, newline, or NUL characters."),
        });
    }
    let trimmed = raw.trim();
    if trimmed.chars().count() > max_chars {
        return Err(GitError::InvalidInput {
            message: format!("{field} exceeds maximum length of {max_chars} characters."),
        });
    }
    Ok(trimmed.to_string())
}

async fn read_global_config_value(
    runner: &GitCommandRunner,
    key: &str,
    envs: &[(&str, &str)],
) -> Result<Option<String>> {
    let output = runner
        .run_global_read_capture_with_env(
            &["config", "--global", "--null", "--get", "--", key],
            envs,
        )
        .await?;
    match output.exit_code {
        0 => {
            let bytes = output.stdout.strip_suffix(&[0]).unwrap_or(&output.stdout);
            let value = String::from_utf8(bytes.to_vec()).map_err(|_| GitError::InvalidInput {
                message: format!("Global Git config value for '{key}' is not valid UTF-8."),
            })?;
            let trimmed = value.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(value))
            }
        }
        // Exit code 1 means the key or global config file does not exist.
        1 => Ok(None),
        code => Err(GitError::CommandFailed {
            code: ErrorCode::CommandFailed,
            message: output
                .stderr
                .lines()
                .find(|line| !line.trim().is_empty())
                .unwrap_or("Failed to read global Git configuration.")
                .trim()
                .to_string(),
            command: format!("git config --global --null --get -- {key}"),
            exit_code: Some(code),
            stderr: output.stderr,
            retryable: false,
        }),
    }
}

async fn write_global_config_value(
    runner: &GitCommandRunner,
    key: &str,
    value: &str,
    envs: &[(&str, &str)],
) -> Result<()> {
    if value.is_empty() {
        let output = runner
            .run_global_write_capture_with_env(
                &["config", "--global", "--unset-all", "--", key],
                envs,
            )
            .await?;
        // Exit code 0 = unset succeeded; exit code 5 = key was already absent.
        if output.exit_code == 0 || output.exit_code == 5 {
            return Ok(());
        }
        return Err(GitError::CommandFailed {
            code: ErrorCode::CommandFailed,
            message: output
                .stderr
                .lines()
                .find(|line| !line.trim().is_empty())
                .unwrap_or("Failed to unset global Git configuration value.")
                .trim()
                .to_string(),
            command: format!("git config --global --unset-all -- {key}"),
            exit_code: Some(output.exit_code),
            stderr: output.stderr,
            retryable: false,
        });
    }

    let output = runner
        .run_global_write_capture_with_env(
            &["config", "--global", "--replace-all", "--", key, value],
            envs,
        )
        .await?;
    if output.exit_code == 0 {
        return Ok(());
    }
    Err(GitError::CommandFailed {
        code: ErrorCode::CommandFailed,
        message: output
            .stderr
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("Failed to update global Git configuration.")
            .trim()
            .to_string(),
        command: format!("git config --global --replace-all -- {key} <value>"),
        exit_code: Some(output.exit_code),
        stderr: output.stderr,
        retryable: false,
    })
}

/// Reads global Git `user.name` and `user.email` safely via `GitCommandRunner`.
/// Missing keys return `None` without error. Never reads repository-local `.git/config`.
pub async fn get_global_git_identity(runner: &GitCommandRunner) -> Result<GlobalGitIdentity> {
    get_global_git_identity_with_env(runner, &[]).await
}

pub(crate) async fn get_global_git_identity_with_env(
    runner: &GitCommandRunner,
    envs: &[(&str, &str)],
) -> Result<GlobalGitIdentity> {
    let name = read_global_config_value(runner, "user.name", envs).await?;
    let email = read_global_config_value(runner, "user.email", envs).await?;
    Ok(GlobalGitIdentity { name, email })
}

/// Compare edited fields with the version displayed to the user. An unchanged
/// field must never be written back from an old form, even if it was blank.
pub async fn set_global_git_identity(
    runner: &GitCommandRunner,
    expected: &GlobalGitIdentity,
    name: &str,
    email: &str,
) -> Result<GlobalGitIdentity> {
    static WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = WRITE.lock().await;
    save_identity(runner, expected, name, email, &[]).await
}

async fn save_identity(
    runner: &GitCommandRunner,
    expected: &GlobalGitIdentity,
    name: &str,
    email: &str,
    envs: &[(&str, &str)],
) -> Result<GlobalGitIdentity> {
    let edit_name = name != expected.name.as_deref().unwrap_or_default();
    let edit_email = email != expected.email.as_deref().unwrap_or_default();
    let name = edit_name
        .then(|| validate_identity_field(name, "user.name", MAX_GIT_IDENTITY_NAME_CHARS))
        .transpose()?;
    let email = edit_email
        .then(|| validate_identity_field(email, "user.email", MAX_GIT_IDENTITY_EMAIL_CHARS))
        .transpose()?;
    let current = get_global_git_identity_with_env(runner, envs).await?;
    if (edit_name && expected.name != current.name)
        || (edit_email && expected.email != current.email)
    {
        return Err(GitError::StaleSnapshot {
            message: "Global Git identity changed. Review the current values before retrying."
                .into(),
        });
    }
    if let Some(value) = &name {
        write_global_config_value(runner, "user.name", value, envs).await?;
    }
    if let Some(value) = &email {
        let result = async {
            if edit_name
                && read_global_config_value(runner, "user.email", envs).await? != current.email
            {
                return Err(GitError::StaleSnapshot {
                    message: "Global email changed during save.".into(),
                });
            }
            write_global_config_value(runner, "user.email", value, envs).await
        }
        .await;
        if let Err(error) = result {
            if edit_name {
                // Git writes one key per command. Never overwrite a concurrent edit with a blind rollback.
                return Err(GitError::StaleSnapshot {
                    message: format!(
                        "Name saved but email was not saved. Review the global identity. {error}"
                    ),
                });
            }
            return Err(error);
        }
    }
    get_global_git_identity_with_env(runner, envs).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::CommandLogStore;
    use std::path::PathBuf;
    use std::sync::Arc;

    async fn set_global_git_identity_with_env(
        runner: &GitCommandRunner,
        name: &str,
        email: &str,
        envs: &[(&str, &str)],
    ) -> Result<GlobalGitIdentity> {
        let current = get_global_git_identity_with_env(runner, envs).await?;
        save_identity(runner, &current, name, email, envs).await
    }

    #[test]
    fn validates_identity_fields_against_control_newline_and_length() {
        assert_eq!(
            validate_identity_field("  Ada Lovelace  ", "user.name", MAX_GIT_IDENTITY_NAME_CHARS)
                .unwrap(),
            "Ada Lovelace"
        );
        assert_eq!(
            validate_identity_field("   ", "user.email", MAX_GIT_IDENTITY_EMAIL_CHARS).unwrap(),
            ""
        );
        assert!(validate_identity_field("Ada\nEvil", "user.name", 256).is_err());
        assert!(validate_identity_field("Ada\rEvil", "user.name", 256).is_err());
        assert!(validate_identity_field("Ada\0Evil", "user.name", 256).is_err());
        assert!(validate_identity_field("Ada\tEvil", "user.name", 256).is_err());
        assert!(validate_identity_field(&"a".repeat(257), "user.name", 256).is_err());
    }

    #[tokio::test]
    async fn global_identity_roundtrip_unset_and_repo_isolation() {
        let dir = tempfile::tempdir().unwrap();
        let global_cfg = dir.path().join("global.gitconfig");
        let repo_dir = dir.path().join("repo");
        std::fs::create_dir_all(&repo_dir).unwrap();
        assert!(
            std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(&repo_dir)
                .status()
                .unwrap()
                .success()
        );
        let repo_config_path = repo_dir.join(".git").join("config");
        let repo_config_before = std::fs::read(&repo_config_path).unwrap();

        let log_store = Arc::new(CommandLogStore::new());
        let runner = GitCommandRunner::new(PathBuf::from("git"), Arc::clone(&log_store));
        let global_cfg_str = global_cfg.to_string_lossy().into_owned();
        let envs = [
            ("GIT_CONFIG_GLOBAL", global_cfg_str.as_str()),
            ("GIT_CONFIG_NOSYSTEM", "1"),
        ];

        // Missing file -> None/None without error
        let empty = get_global_git_identity_with_env(&runner, &envs)
            .await
            .unwrap();
        assert_eq!(
            empty,
            GlobalGitIdentity {
                name: None,
                email: None
            }
        );

        // Set normal + leading-dash safe values
        let updated =
            set_global_git_identity_with_env(&runner, "  Grace Hopper ", "grace@navy.mil", &envs)
                .await
                .unwrap();
        assert_eq!(
            updated,
            GlobalGitIdentity {
                name: Some("Grace Hopper".into()),
                email: Some("grace@navy.mil".into()),
            }
        );

        write_global_config_value(&runner, "user.email", "outside@example.org", &envs)
            .await
            .unwrap();
        let changed = save_identity(&runner, &updated, "New Person", "grace@navy.mil", &envs)
            .await
            .unwrap();
        assert_eq!(changed.email.as_deref(), Some("outside@example.org"));
        assert!(matches!(
            save_identity(&runner, &updated, "Grace Hopper", "", &envs).await,
            Err(GitError::StaleSnapshot { .. })
        ));
        assert_eq!(
            get_global_git_identity_with_env(&runner, &envs)
                .await
                .unwrap(),
            changed
        );
        assert!(
            log_store
                .list()
                .iter()
                .all(|entry| !entry.command.contains("Grace")
                    && !entry.command.contains("Person")
                    && !entry.command.contains('@'))
        );

        // Leading dash value is safely handled via `--`
        let dash =
            set_global_git_identity_with_env(&runner, "-dash-user", "dash@example.com", &envs)
                .await
                .unwrap();
        assert_eq!(dash.name.as_deref(), Some("-dash-user"));
        assert_eq!(dash.email.as_deref(), Some("dash@example.com"));

        // Unset email while keeping name, then unset both (including already-unset email -> exit 5 safe)
        let partial = set_global_git_identity_with_env(&runner, "Grace Hopper", "", &envs)
            .await
            .unwrap();
        assert_eq!(partial.name.as_deref(), Some("Grace Hopper"));
        assert_eq!(partial.email, None);

        let cleared = set_global_git_identity_with_env(&runner, "", "", &envs)
            .await
            .unwrap();
        assert_eq!(
            cleared,
            GlobalGitIdentity {
                name: None,
                email: None
            }
        );

        // Reject invalid input before invoking git
        assert!(
            set_global_git_identity_with_env(&runner, "Bad\nName", "a@b.com", &envs)
                .await
                .is_err()
        );

        // Repo .git/config untouched and commands logged
        assert_eq!(
            std::fs::read(&repo_config_path).unwrap(),
            repo_config_before
        );
        let logs = log_store.list();
        assert!(!logs.is_empty());
        assert!(logs.iter().all(|e| e.repo_path.is_none()));
        assert!(logs.iter().any(|e| e.command.contains("config --global")));
    }
}
