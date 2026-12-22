use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use process_wrap::tokio::{CommandWrap, KillOnDrop};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::oneshot;

use super::{GitCommandRunner, classify_stderr, format_command_for_log, redact_text, refs};
use crate::error::{GitError, Result};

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

#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub message: String,
    pub percent: Option<u8>,
}

fn invalid(message: &str) -> GitError {
    GitError::InvalidInput {
        message: message.into(),
    }
}

impl SyncAction {
    async fn arguments(&self, runner: &GitCommandRunner, repo: &Path) -> Result<Vec<String>> {
        let remote = match self {
            Self::Fetch { remote } | Self::Pull { remote, .. } | Self::Push { remote, .. } => {
                remote
            }
        };
        refs::check_name(runner, repo, "remotes", remote).await?;
        if !refs::list_remotes(runner, repo)
            .await?
            .iter()
            .any(|item| item.name == *remote)
        {
            return Err(invalid("Select a configured remote."));
        }
        let (local, branch) = match self {
            Self::Fetch { .. } => {
                return Ok(vec![
                    "fetch".into(),
                    "--progress".into(),
                    "--".into(),
                    remote.clone(),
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
            args.extend(["--".into(), remote.clone(), format!("{source}:{dest}")]);
            Ok(args)
        } else {
            Ok(vec![
                "pull".into(),
                "--progress".into(),
                "--ff-only".into(),
                "--no-rebase".into(),
                "--no-autostash".into(),
                "--".into(),
                remote.clone(),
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
async fn read_progress(
    mut stream: impl AsyncRead + Unpin,
    mut report: impl FnMut(Progress),
) -> std::io::Result<String> {
    let mut buf = [0; 8192];
    let mut line = Vec::new();
    let mut diagnostics = String::new();
    let mut last = None::<Instant>;
    loop {
        let n = stream.read(&mut buf).await?;
        for &b in buf[..n].iter().chain((n == 0).then_some(&b'\n')) {
            if !matches!(b, b'\r' | b'\n') {
                if line.len() < 16384 {
                    line.push(b);
                }
                continue;
            }
            let text = redact_text(String::from_utf8_lossy(&line).trim());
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

pub async fn sync(
    runner: &GitCommandRunner,
    repo: &Path,
    action: &SyncAction,
    mut cancel: oneshot::Receiver<()>,
    report: impl FnMut(Progress),
) -> Result<()> {
    let args = tokio::select! {
        biased;
        _ = &mut cancel => return Err(GitError::Cancelled),
        args = action.arguments(runner, repo) => args?,
    };
    let display = format_command_for_log(
        runner.executable(),
        &args.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    let mut cmd = CommandWrap::with_new(runner.executable(), |cmd| {
        cmd.current_dir(repo)
            .args(&args)
            .env("LC_ALL", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
    });
    cmd.wrap(KillOnDrop);
    #[cfg(unix)]
    cmd.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    cmd.wrap(process_wrap::tokio::CreationFlags(0x0800_0000))
        .wrap(process_wrap::tokio::JobObject);
    let start = Instant::now();
    let outcome = async {
        let mut child = cmd.spawn()?;
        let stderr = child.stderr().take().ok_or_else(|| GitError::Internal("Missing git stderr".into()))?;
        tokio::select! {
            result = async { tokio::try_join!(child.wait(), read_progress(stderr, report)) } => Ok(result?),
            _ = cancel => {
                Box::into_pin(child.kill()).await?;
                Err(GitError::Cancelled)
            }
        }
    }.await;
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
    runner.log_store().record(
        Some(repo),
        display.clone(),
        status.code(),
        start.elapsed(),
        &stderr,
        status.success(),
    );
    if status.success() {
        return Ok(());
    }
    let (code, retryable) = classify_stderr(&stderr);
    let message = stderr
        .lines()
        .find(|line| line.starts_with("fatal:") || line.starts_with("error:"))
        .or_else(|| stderr.lines().last())
        .unwrap_or("Git synchronization failed")
        .to_owned();
    Err(GitError::CommandFailed {
        code,
        message,
        command: display,
        exit_code: status.code(),
        stderr,
        retryable,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn progress_handles_cr_lf_secrets_and_partial_final_line() {
        let mut events = vec![];
        let text = read_progress(&b"Receiving objects:  32% (8/25)\rReceiving objects: 100% (25/25)\r\nfatal: https://me:secret@host/repo?token=private\r\nlast line"[..], |p| events.push(p)).await.unwrap();
        assert_eq!(events[0].percent, Some(32));
        assert_eq!(events[1].percent, Some(100));
        assert!(!text.contains("secret") && !text.contains("private"));
        assert!(text.contains("fatal:") && text.contains("last line"));
    }
}
