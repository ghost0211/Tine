use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{GitCommandRunner, redact_url_credentials, validate_non_flag_arg};
use crate::error::{GitError, Result};

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RefAction {
    CreateBranch {
        name: String,
        target: String,
        switch: bool,
    },
    SwitchBranch {
        name: String,
    },
    TrackBranch {
        name: String,
        upstream: String,
    },
    RenameBranch {
        name: String,
        new_name: String,
    },
    DeleteBranch {
        name: String,
    },
    CreateTag {
        name: String,
        target: String,
        message: String,
    },
    RenameTag {
        name: String,
        new_name: String,
    },
    DeleteTag {
        name: String,
    },
    AddRemote {
        name: String,
        url: String,
    },
    RenameRemote {
        name: String,
        new_name: String,
    },
    SetRemoteUrl {
        name: String,
        url: String,
    },
    RemoveRemote {
        name: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub name: String,
    pub fetch_url: String,
    pub push_urls: Vec<String>,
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

pub async fn list_remotes(runner: &GitCommandRunner, repo: &Path) -> Result<Vec<RemoteInfo>> {
    // Include configured remotes even before their first fetch.
    let out = runner.run_read(repo, &["remote", "-v"]).await?;
    let mut remotes = std::collections::BTreeMap::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let Some((name, value)) = line.split_once('\t') else {
            continue;
        };
        let remote = remotes
            .entry(name.to_string())
            .or_insert_with(|| RemoteInfo {
                name: name.into(),
                fetch_url: String::new(),
                push_urls: vec![],
            });
        if let Some(url) = value.strip_suffix(" (fetch)") {
            remote.fetch_url = display_url(url);
        } else if let Some(url) = value.strip_suffix(" (push)") {
            remote.push_urls.push(display_url(url));
        }
    }
    Ok(remotes.into_values().collect())
}

fn check_target(target: &str) -> Result<()> {
    if target == "HEAD"
        || (matches!(target.len(), 40 | 64) && target.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        Ok(())
    } else {
        Err(invalid("Select HEAD or a full commit ID."))
    }
}

fn check_url(url: &str) -> Result<()> {
    validate_non_flag_arg(url, "remote URL")?;
    if url.trim() != url || url.chars().any(char::is_control) || url.contains(['?', '#']) {
        return Err(invalid(
            "Enter a remote URL or path without query parameters or fragments.",
        ));
    }
    if let Some((scheme, rest)) = url.split_once("://") {
        let authority = rest.split('/').next().unwrap_or_default();
        let ssh_user = scheme == "ssh"
            && authority
                .rsplit_once('@')
                .is_some_and(|(user, _)| !user.contains([':', '@']));
        if !matches!(scheme, "http" | "https" | "ssh" | "git" | "file")
            || (authority.contains('@') && !ssh_user)
        {
            return Err(invalid(
                "Use a Git URL without embedded credentials. Use a credential helper or SSH agent.",
            ));
        }
    } else if url.contains("::") {
        return Err(invalid("External remote helpers are not supported."));
    }
    Ok(())
}

pub(crate) async fn check_name(
    runner: &GitCommandRunner,
    repo: &Path,
    namespace: &str,
    name: &str,
) -> Result<()> {
    validate_non_flag_arg(name, "name")?;
    if name == "HEAD" || name.ends_with("/HEAD") || name.chars().any(char::is_control) {
        return Err(invalid("Invalid or reserved name."));
    }
    // Check the full name so revision shorthand cannot be expanded by Git.
    let full = format!("refs/{namespace}/{name}");
    runner
        .run_read(repo, &["check-ref-format", &full])
        .await
        .map_err(|e| match e {
            GitError::CommandFailed {
                exit_code: Some(1), ..
            } => invalid("Invalid Git name. Check spaces, punctuation and slashes."),
            other => other,
        })?;
    Ok(())
}

pub async fn apply_ref_action(
    runner: &GitCommandRunner,
    repo: &Path,
    action: &RefAction,
) -> Result<()> {
    use RefAction::*;
    let (namespace, name) = match action {
        CreateBranch { name, .. }
        | SwitchBranch { name }
        | TrackBranch { name, .. }
        | RenameBranch { name, .. }
        | DeleteBranch { name } => ("heads", name),
        CreateTag { name, .. } | RenameTag { name, .. } | DeleteTag { name } => ("tags", name),
        AddRemote { name, .. }
        | RenameRemote { name, .. }
        | SetRemoteUrl { name, .. }
        | RemoveRemote { name } => ("remotes", name),
    };
    check_name(runner, repo, namespace, name).await?;
    if let RenameBranch { new_name, .. }
    | RenameTag { new_name, .. }
    | RenameRemote { new_name, .. } = action
    {
        check_name(runner, repo, namespace, new_name).await?;
        if name == new_name {
            return Err(invalid("Choose a different name."));
        }
    }
    if let CreateBranch { target, .. } | CreateTag { target, .. } = action {
        check_target(target)?;
    }
    if let AddRemote { url, .. } | SetRemoteUrl { url, .. } = action {
        check_url(url)?;
    }

    let upstream_ref;
    let transaction;
    let mut input = None;
    let args: &[&str] = match action {
        CreateBranch {
            target,
            switch: true,
            ..
        } => &["switch", "-c", name, "--", target],
        CreateBranch {
            target,
            switch: false,
            ..
        } => &["branch", "--", name, target],
        SwitchBranch { .. } => &["switch", "--no-guess", "--", name],
        TrackBranch { upstream, .. } => {
            check_name(runner, repo, "remotes", upstream).await?;
            upstream_ref = format!("refs/remotes/{upstream}");
            &["switch", "--track", "-c", name, "--", &upstream_ref]
        }
        RenameBranch { new_name, .. } => &["branch", "-m", "--", name, new_name],
        DeleteBranch { .. } => &["branch", "-d", "--", name],
        CreateTag {
            target, message, ..
        } if !message.trim().is_empty() => {
            input = Some(message.as_bytes());
            &["tag", "-a", "-F", "-", "--", name, target]
        }
        CreateTag { target, .. } => &["tag", "--", name, target],
        RenameTag { new_name, .. } => {
            // Keep the original tag object (including any signature). Fail atomically
            // if the destination exists or the source changes during the rename.
            let old_ref = format!("refs/tags/{name}");
            let out = runner
                .run_read(repo, &["show-ref", "--verify", "--hash", &old_ref])
                .await?;
            let oid = String::from_utf8_lossy(&out.stdout);
            let oid = oid.trim();
            transaction = format!("create refs/tags/{new_name} {oid}\ndelete {old_ref} {oid}\n");
            input = Some(transaction.as_bytes());
            &["update-ref", "--stdin"]
        }
        DeleteTag { .. } => &["tag", "-d", "--", name],
        AddRemote { url, .. } => &["remote", "add", "--", name, url],
        RenameRemote { new_name, .. } => &["remote", "rename", "--", name, new_name],
        SetRemoteUrl { url, .. } => &["remote", "set-url", "--", name, url],
        RemoveRemote { .. } => &["remote", "remove", "--", name],
    };
    runner.run_write(repo, args, input).await?;
    Ok(())
}
