use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tempfile::TempDir;
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::read::GixRepoHandle;
use tine_git::rebase::helper::EditorHelperCommand;
use tine_git::rebase::{
    RebaseOutcome, RebasePlanItem, RebasePlanSubmission, RebaseSession, RebaseSessionConfig,
    RebaseTodoAction, SubmitRebaseMessage,
};

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_AUTHOR_NAME", "Tine Tester")
        .env("GIT_AUTHOR_EMAIL", "tester@tine.dev")
        .env("GIT_COMMITTER_NAME", "Tine Tester")
        .env("GIT_COMMITTER_EMAIL", "tester@tine.dev")
        .output()
        .expect("spawn git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn init_linear_repo(count: usize) -> TempDir {
    let dir = tempfile::tempdir().expect("tempdir");
    let p = dir.path();
    git(p, &["init", "-b", "main"]);
    git(p, &["config", "user.name", "Tine Tester"]);
    git(p, &["config", "user.email", "tester@tine.dev"]);
    for i in 1..=count {
        std::fs::write(p.join(format!("f{i}.txt")), format!("content {i}\n")).unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-m", &format!("commit {i}")]);
    }
    dir
}

fn test_config(dir: &Path) -> RebaseSessionConfig {
    let runner = GitCommandRunner::new("git".into(), Arc::new(CommandLogStore::new()));
    let handle = GixRepoHandle::discover(dir).unwrap();
    RebaseSessionConfig::new(
        runner,
        handle,
        dir.to_path_buf(),
        EditorHelperCommand::new(env!("CARGO_BIN_EXE_tine-editor-helper")),
    )
}

async fn wait_until<T>(timeout: Duration, mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(value) = probe() {
            return value;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for rebase state"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn interactive_rebase_reword_edit_and_continue() {
    let dir = init_linear_repo(4);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~3"]).trim().to_string();
    let original_oid = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    assert_eq!(started.plan.entries.len(), 3);
    assert_eq!(started.plan.head_branch, "main");
    let entries = started.plan.entries;
    let submission = RebasePlanSubmission {
        entries: vec![
            RebasePlanItem {
                oid: entries[0].oid.clone(),
                action: RebaseTodoAction::Reword,
            },
            RebasePlanItem {
                oid: entries[1].oid.clone(),
                action: RebaseTodoAction::Edit,
            },
            RebasePlanItem {
                oid: entries[2].oid.clone(),
                action: RebaseTodoAction::Pick,
            },
        ],
    };
    session.submit_plan(submission).await.unwrap();

    let message = wait_until(Duration::from_secs(10), || {
        session.snapshot().pending_message
    })
    .await;
    assert!(message.content.contains("commit 2"));
    session
        .submit_message(SubmitRebaseMessage {
            request_id: message.id,
            content: "rewritten commit 2\n\nbody line\n".into(),
        })
        .await
        .unwrap();

    let paused = wait_until(Duration::from_secs(10), || {
        let snapshot = session.snapshot();
        (snapshot.operation.as_ref().is_some_and(|op| {
            op.pause_reason == Some(tine_git::rebase::OperationPauseReason::Edit)
        }) && snapshot.pending_message.is_none())
        .then_some(snapshot)
    })
    .await;
    let operation = paused.operation.unwrap();
    assert_eq!(operation.progress_current, Some(2));
    assert_eq!(operation.progress_total, Some(3));
    assert_eq!(
        session.snapshot().operation.unwrap().head_branch.as_deref(),
        Some("main")
    );

    let done = session.continue_rebase().await.unwrap();
    assert!(done.operation.is_none());
    assert_eq!(done.outcome, Some(RebaseOutcome::Completed));
    assert!(!done.session_active);
    assert!(session.is_finished());

    let head = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    assert_ne!(head, original_oid);
    let log = git(
        p,
        &["log", "--format=%s%x00%b%x1f", &format!("{base}..HEAD")],
    );
    assert!(log.contains("rewritten commit 2"));
    assert!(log.contains("body line"));
    assert!(log.contains("commit 3"));
    assert!(log.contains("commit 4"));
    assert_eq!(git(p, &["status", "--porcelain"]), "");
}

use std::process::Stdio;
use tine_git::rebase::helper::{
    EditorIpcServer, EditorTargetKind, HELPER_ENV_ADDR, HELPER_ENV_SESSION, HELPER_ENV_TIMEOUT_MS,
    HELPER_ENV_TOKEN, HELPER_MARKER_ARG, HelperAction, HelperDecision,
};
use tine_git::rebase::{
    OperationAction, OperationPauseReason, RebaseMessageKind, RebaseResumeAction,
    RepoOperationKind, apply_operation_action, inspect_repo_operation,
};

fn conflict_repo() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    git(p, &["init", "-b", "main"]);
    git(p, &["config", "user.name", "Tine Tester"]);
    git(p, &["config", "user.email", "tester@tine.dev"]);
    std::fs::write(p.join("c.txt"), "base\n").unwrap();
    std::fs::write(p.join("d.txt"), "d\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "base"]);
    std::fs::write(p.join("c.txt"), "A\n").unwrap();
    git(p, &["commit", "-am", "edit A"]);
    std::fs::write(p.join("c.txt"), "B\n").unwrap();
    git(p, &["commit", "-am", "edit B"]);
    dir
}

async fn wait_pause(
    session: &RebaseSession,
    reason: OperationPauseReason,
) -> tine_git::rebase::RepoOperationState {
    wait_until(Duration::from_secs(15), || {
        let snapshot = session.snapshot();
        snapshot
            .operation
            .filter(|op| op.pause_reason == Some(reason) && snapshot.pending_message.is_none())
    })
    .await
}

fn submit_for_plan(
    plan: &tine_git::rebase::RebasePlan,
    actions: &[(usize, RebaseTodoAction)],
) -> RebasePlanSubmission {
    let mut entries: Vec<RebasePlanItem> = plan
        .entries
        .iter()
        .map(|entry| RebasePlanItem {
            oid: entry.oid.clone(),
            action: RebaseTodoAction::Pick,
        })
        .collect();
    for (index, action) in actions {
        entries[*index].action = *action;
    }
    RebasePlanSubmission { entries }
}

#[tokio::test]
async fn interactive_rebase_runs_all_six_operations() {
    let dir = init_linear_repo(7);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~6"]).trim().to_string();
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    // entries: commit 2 .. commit 7
    let plan = started.plan;
    assert_eq!(plan.entries.len(), 6);
    let submission = RebasePlanSubmission {
        entries: vec![
            RebasePlanItem {
                oid: plan.entries[0].oid.clone(),
                action: RebaseTodoAction::Pick,
            },
            RebasePlanItem {
                oid: plan.entries[1].oid.clone(),
                action: RebaseTodoAction::Reword,
            },
            RebasePlanItem {
                oid: plan.entries[2].oid.clone(),
                action: RebaseTodoAction::Edit,
            },
            RebasePlanItem {
                oid: plan.entries[3].oid.clone(),
                action: RebaseTodoAction::Squash,
            },
            RebasePlanItem {
                oid: plan.entries[4].oid.clone(),
                action: RebaseTodoAction::Fixup,
            },
            RebasePlanItem {
                oid: plan.entries[5].oid.clone(),
                action: RebaseTodoAction::Drop,
            },
        ],
    };
    session.submit_plan(submission).await.unwrap();

    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        assert!(Instant::now() < deadline, "rebase did not finish");
        let snapshot = session.snapshot();
        if let Some(outcome) = snapshot.outcome {
            assert_eq!(outcome, RebaseOutcome::Completed, "snapshot: {snapshot:?}");
            break;
        }
        if let Some(message) = snapshot.pending_message {
            let content = match message.kind {
                RebaseMessageKind::Reword => "reworded three\n",
                RebaseMessageKind::Squash => "combined four five six\n",
                RebaseMessageKind::Other => "other message\n",
            };
            session
                .submit_message(SubmitRebaseMessage {
                    request_id: message.id,
                    content: content.into(),
                })
                .await
                .unwrap();
            continue;
        }
        if snapshot
            .operation
            .as_ref()
            .is_some_and(|op| op.pause_reason == Some(OperationPauseReason::Edit))
        {
            let result = session.continue_rebase().await.unwrap();
            if result.operation.is_none() && result.pending_message.is_none() {
                // Either completed or will be resolved on the next loop iteration.
            }
            continue;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let subjects = git(p, &["log", "--format=%s", &format!("{base}..HEAD")]);
    let lines: Vec<&str> = subjects.lines().collect();
    assert_eq!(lines.len(), 3, "log: {subjects}");
    assert!(lines.contains(&"commit 2"), "{subjects}");
    assert!(lines.contains(&"reworded three"), "{subjects}");
    assert!(lines.contains(&"combined four five six"), "{subjects}");
    assert!(!lines.contains(&"commit 7"));
    assert!(!p.join("f7.txt").exists());
    assert!(p.join("f6.txt").exists());
    assert!(p.join("f5.txt").exists());
    assert_eq!(git(p, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn edit_pause_allows_amend_then_continue() {
    let dir = init_linear_repo(4);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    let plan = started.plan;
    let submission = RebasePlanSubmission {
        entries: vec![
            RebasePlanItem {
                oid: plan.entries[0].oid.clone(),
                action: RebaseTodoAction::Edit,
            },
            RebasePlanItem {
                oid: plan.entries[1].oid.clone(),
                action: RebaseTodoAction::Pick,
            },
        ],
    };
    session.submit_plan(submission).await.unwrap();
    let paused = wait_pause(&session, OperationPauseReason::Edit).await;
    assert_eq!(paused.progress_current, Some(1));
    assert_eq!(paused.progress_total, Some(2));
    // Simulate external amend while Tine's write lock is released during pause.
    git(p, &["commit", "--amend", "-m", "commit 3 amended"]);
    let result = session.continue_rebase().await.unwrap();
    assert_eq!(result.outcome, Some(RebaseOutcome::Completed));
    let log = git(p, &["log", "--format=%s", &format!("{base}..HEAD")]);
    assert!(log.contains("commit 3 amended"), "{log}");
    assert!(log.contains("commit 4"), "{log}");
}

#[tokio::test]
async fn conflict_pause_supports_skip_and_abort() {
    // Skip path
    let dir = conflict_repo();
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    let plan = started.plan;
    let submission = RebasePlanSubmission {
        entries: vec![
            RebasePlanItem {
                oid: plan.entries[1].oid.clone(),
                action: RebaseTodoAction::Pick,
            },
            RebasePlanItem {
                oid: plan.entries[0].oid.clone(),
                action: RebaseTodoAction::Pick,
            },
        ],
    };
    session.submit_plan(submission).await.unwrap();
    let conflict = wait_pause(&session, OperationPauseReason::Conflict).await;
    assert_eq!(conflict.conflict_count, 1);
    let skipped = session.skip_rebase().await.unwrap();
    assert_eq!(
        skipped.outcome,
        Some(RebaseOutcome::Completed),
        "{skipped:?}"
    );
    let log = git(p, &["log", "--format=%s", &format!("{base}..HEAD")]);
    assert!(log.contains("edit A"), "{log}");
    assert!(!log.contains("edit B"), "{log}");
    assert_eq!(git(p, &["status", "--porcelain"]), "");

    // Abort path
    let dir = conflict_repo();
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let original_head = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    let plan = started.plan;
    session
        .submit_plan(RebasePlanSubmission {
            entries: vec![
                RebasePlanItem {
                    oid: plan.entries[1].oid.clone(),
                    action: RebaseTodoAction::Pick,
                },
                RebasePlanItem {
                    oid: plan.entries[0].oid.clone(),
                    action: RebaseTodoAction::Pick,
                },
            ],
        })
        .await
        .unwrap();
    wait_pause(&session, OperationPauseReason::Conflict).await;
    let aborted = session.abort_rebase().await.unwrap();
    assert_eq!(aborted.outcome, Some(RebaseOutcome::Aborted));
    assert!(aborted.operation.is_none());
    assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), original_head);
    // Compare to Git's checkout conversion (including core.autocrlf and attributes).
    assert_eq!(
        std::fs::read_to_string(p.join("c.txt")).unwrap(),
        git(p, &["cat-file", "--filters", "HEAD:c.txt"])
    );
    assert_eq!(git(p, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn conflict_resolution_continue_edits_message_and_completes() {
    let dir = conflict_repo();
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    let plan = started.plan;
    let submission = RebasePlanSubmission {
        entries: vec![
            RebasePlanItem {
                oid: plan.entries[1].oid.clone(),
                action: RebaseTodoAction::Pick,
            },
            RebasePlanItem {
                oid: plan.entries[0].oid.clone(),
                action: RebaseTodoAction::Drop,
            },
        ],
    };
    session.submit_plan(submission).await.unwrap();
    let conflict = wait_pause(&session, OperationPauseReason::Conflict).await;
    assert!(conflict.conflict_count > 0);
    // Continue before resolving must be rejected.
    assert!(session.continue_rebase().await.is_err());
    std::fs::write(p.join("c.txt"), "resolved\n").unwrap();
    git(p, &["add", "c.txt"]);
    let result = session.continue_rebase().await.unwrap();
    let message = match result.pending_message {
        Some(message) => message,
        None => {
            wait_until(Duration::from_secs(10), || {
                session.snapshot().pending_message
            })
            .await
        }
    };
    assert_eq!(message.kind, RebaseMessageKind::Other);
    session
        .submit_message(SubmitRebaseMessage {
            request_id: message.id,
            content: "edit B resolved\n".into(),
        })
        .await
        .unwrap();
    let done = wait_until(Duration::from_secs(10), || {
        let snapshot = session.snapshot();
        (snapshot.outcome == Some(RebaseOutcome::Completed)).then_some(snapshot)
    })
    .await;
    assert!(!done.session_active);
    let log = git(p, &["log", "--format=%s", &format!("{base}..HEAD")]);
    assert_eq!(log.trim(), "edit B resolved");
    assert_eq!(
        std::fs::read_to_string(p.join("c.txt")).unwrap(),
        "resolved\n"
    );
}

#[tokio::test]
async fn cancel_plan_and_cancel_message_keep_repository_consistent() {
    // Cancel while editing the initial plan.
    let dir = init_linear_repo(4);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let head = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    let before_log = git(p, &["log", "--oneline"]);
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    assert_eq!(started.plan.entries.len(), 2);
    assert!(
        RebaseSession::start(test_config(p), &base).await.is_err(),
        "a second interactive rebase must not start while one is pending"
    );
    let cancelled = session.cancel_pending().await.unwrap();
    assert_eq!(cancelled.outcome, Some(RebaseOutcome::Cancelled));
    assert!(!cancelled.session_active);
    assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), head);
    assert_eq!(git(p, &["log", "--oneline"]), before_log);
    assert_eq!(git(p, &["status", "--porcelain"]), "");
    assert!(!p.join(".git/rebase-merge").exists());

    // Cancel during a reword message edit aborts the partially applied rebase cleanly.
    let dir = init_linear_repo(4);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let head = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    let before_log = git(p, &["log", "--oneline"]);
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    let plan = started.plan;
    session
        .submit_plan(submit_for_plan(&plan, &[(0, RebaseTodoAction::Reword)]))
        .await
        .unwrap();
    let message = wait_until(Duration::from_secs(10), || {
        session.snapshot().pending_message
    })
    .await;
    assert_eq!(message.kind, RebaseMessageKind::Reword);
    let cancelled = session.cancel_pending().await.unwrap();
    assert_eq!(cancelled.outcome, Some(RebaseOutcome::Cancelled));
    assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), head);
    assert_eq!(git(p, &["log", "--oneline"]), before_log);
    assert_eq!(git(p, &["status", "--porcelain"]), "");
    assert!(!p.join(".git/rebase-merge").exists());
}

#[tokio::test]
async fn rejects_invalid_plan_submissions_and_preserves_external_changes() {
    let dir = init_linear_repo(4);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~3"]).trim().to_string();
    let original = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    let plan = started.plan;
    let base_entries: Vec<RebasePlanItem> = plan
        .entries
        .iter()
        .map(|entry| RebasePlanItem {
            oid: entry.oid.clone(),
            action: RebaseTodoAction::Pick,
        })
        .collect();
    // First kept commit cannot be squash/fixup.
    let mut leading_squash = base_entries.clone();
    leading_squash[0].action = RebaseTodoAction::Squash;
    assert!(
        session
            .submit_plan(RebasePlanSubmission {
                entries: leading_squash
            })
            .await
            .is_err()
    );
    // All drop is forbidden.
    assert!(
        session
            .submit_plan(RebasePlanSubmission {
                entries: base_entries
                    .iter()
                    .map(|item| RebasePlanItem {
                        oid: item.oid.clone(),
                        action: RebaseTodoAction::Drop,
                    })
                    .collect(),
            })
            .await
            .is_err()
    );
    // Duplicate commit ID.
    let mut duplicate = base_entries.clone();
    duplicate[1] = duplicate[0].clone();
    assert!(
        session
            .submit_plan(RebasePlanSubmission { entries: duplicate })
            .await
            .is_err()
    );
    // Missing commit.
    assert!(
        session
            .submit_plan(RebasePlanSubmission {
                entries: base_entries[..2].to_vec(),
            })
            .await
            .is_err()
    );
    // Foreign commit.
    let mut foreign = base_entries.clone();
    foreign[0].oid = "f".repeat(40);
    assert!(
        session
            .submit_plan(RebasePlanSubmission { entries: foreign })
            .await
            .is_err()
    );
    // Pending plan is still available after rejected submissions.
    assert!(session.snapshot().pending_plan.is_some());

    // External worktree change during editing must be detected and preserved.
    std::fs::write(p.join("f1.txt"), "external edit\n").unwrap();
    assert!(
        session
            .submit_plan(RebasePlanSubmission {
                entries: base_entries
            })
            .await
            .is_err()
    );
    let cancelled = session.cancel_pending().await.unwrap();
    assert_eq!(cancelled.outcome, Some(RebaseOutcome::Cancelled));
    assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), original);
    assert_eq!(
        std::fs::read_to_string(p.join("f1.txt")).unwrap(),
        "external edit\n"
    );
}

#[tokio::test]
async fn validates_start_preconditions() {
    // Dirty worktree
    let dir = init_linear_repo(3);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~1"]).trim().to_string();
    std::fs::write(p.join("dirty.txt"), "dirty\n").unwrap();
    let err = RebaseSession::start(test_config(p), &base)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("clean"), "{err}");
    std::fs::remove_file(p.join("dirty.txt")).unwrap();

    // Invalid base / HEAD / non-hex
    for bad in ["HEAD", "not-hex", &"f".repeat(40)] {
        assert!(RebaseSession::start(test_config(p), bad).await.is_err());
    }
    let head = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    assert!(RebaseSession::start(test_config(p), &head).await.is_err());

    // Detached HEAD
    git(p, &["checkout", "--detach", "HEAD"]);
    let base = git(p, &["rev-parse", "HEAD~1"]).trim().to_string();
    let err = RebaseSession::start(test_config(p), &base)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("detached"), "{err}");

    // Empty repository
    let empty = tempfile::tempdir().unwrap();
    git(empty.path(), &["init", "-b", "main"]);
    git(empty.path(), &["config", "user.name", "Tine Tester"]);
    git(empty.path(), &["config", "user.email", "tester@tine.dev"]);
    assert!(
        RebaseSession::start(test_config(empty.path()), &"a".repeat(40))
            .await
            .is_err()
    );

    // Bare repository
    let bare = tempfile::tempdir().unwrap();
    git(bare.path(), &["init", "--bare", "-b", "main"]);
    assert!(
        RebaseSession::start(test_config(bare.path()), &"a".repeat(40))
            .await
            .is_err()
    );

    // Non-ancestor base
    let dir = init_linear_repo(2);
    let p = dir.path();
    git(p, &["checkout", "-b", "side", "HEAD~1"]);
    std::fs::write(p.join("side.txt"), "side\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "side"]);
    git(p, &["checkout", "main"]);
    std::fs::write(p.join("main.txt"), "main\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "main"]);
    let side = git(p, &["rev-parse", "side"]).trim().to_string();
    assert!(RebaseSession::start(test_config(p), &side).await.is_err());

    // Merge commit in range
    let dir = init_linear_repo(2);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    git(p, &["checkout", "-b", "feature"]);
    std::fs::write(p.join("feature.txt"), "feature\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "feature"]);
    git(p, &["checkout", "main"]);
    std::fs::write(p.join("main2.txt"), "main2\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "main2"]);
    git(p, &["merge", "--no-ff", "feature", "-m", "merge feature"]);
    let err = RebaseSession::start(test_config(p), &base)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("merge"), "{err}");

    // Operation already in progress
    let dir = conflict_repo();
    let p = dir.path();
    git(p, &["checkout", "-b", "other", "HEAD~2"]);
    std::fs::write(p.join("c.txt"), "other\n").unwrap();
    git(p, &["commit", "-am", "other"]);
    git(p, &["checkout", "main"]);
    let merge = Command::new("git")
        .current_dir(p)
        .args(["merge", "other"])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    let base = git(p, &["rev-parse", "HEAD~1"]).trim().to_string();
    let err = RebaseSession::start(test_config(p), &base)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("in progress"), "{err}");
}

#[tokio::test]
async fn recovers_paused_rebase_from_disk_after_restart() {
    let dir = init_linear_repo(5);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~3"]).trim().to_string();
    let config = test_config(p);
    let (session, started) = RebaseSession::start(config.clone(), &base).await.unwrap();
    let plan = started.plan;
    // reword commit 3? entries are commit3, commit4, commit5; edit the second
    session
        .submit_plan(submit_for_plan(&plan, &[(1, RebaseTodoAction::Edit)]))
        .await
        .unwrap();
    wait_pause(&session, OperationPauseReason::Edit).await;
    let session_id = session.session_id().to_string();
    assert!(!session_id.is_empty());
    drop(session); // Simulate application restart; on-disk rebase state remains.

    let migrated = test_config(p);
    let inspected = inspect_repo_operation(
        &migrated.runner,
        &migrated.workdir,
        &migrated.git_dir,
        Some(&migrated.handle),
    )
    .await
    .unwrap()
    .expect("rebase state on disk");
    assert_eq!(inspected.kind, RepoOperationKind::Rebase);
    assert!(inspected.interactive);
    assert_eq!(inspected.pause_reason, Some(OperationPauseReason::Edit));
    assert_eq!(inspected.progress_current, Some(2));
    assert_eq!(inspected.progress_total, Some(3));
    assert_eq!(inspected.head_branch.as_deref(), Some("main"));

    let (resumed, response) = RebaseSession::resume(migrated, RebaseResumeAction::Continue)
        .await
        .unwrap();
    assert_eq!(
        response.outcome,
        Some(RebaseOutcome::Completed),
        "{response:?}"
    );
    assert!(resumed.is_finished());
    let log = git(p, &["log", "--format=%s", &format!("{base}..HEAD")]);
    assert!(log.contains("commit 3"));
    assert!(log.contains("commit 4"));
    assert!(log.contains("commit 5"));
}

#[tokio::test]
async fn pending_plan_timeout_cancels_cleanly() {
    let dir = init_linear_repo(3);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~1"]).trim().to_string();
    let head = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    let config = test_config(p).with_editor_timeout(Duration::from_millis(250));
    let (session, _started) = RebaseSession::start(config, &base).await.unwrap();
    let snapshot = wait_until(Duration::from_secs(5), || {
        let snapshot = session.snapshot();
        (snapshot.outcome == Some(RebaseOutcome::Failed)).then_some(snapshot)
    })
    .await;
    assert!(snapshot.pending_plan.is_none());
    assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), head);
    assert_eq!(git(p, &["status", "--porcelain"]), "");
}

fn copy_helper_to(dir: &Path) -> std::path::PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let source = std::path::PathBuf::from(env!("CARGO_BIN_EXE_tine-editor-helper"));
    let name = if cfg!(windows) {
        "tine helper.exe"
    } else {
        "tine helper"
    };
    let dest = dir.join(name);
    std::fs::copy(&source, &dest).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    dest
}

#[tokio::test]
async fn supports_spaces_unicode_paths_and_crlf_content() {
    let outer = tempfile::tempdir().unwrap();
    let repo_dir = outer.path().join("repo with space 中文");
    std::fs::create_dir_all(&repo_dir).unwrap();
    let p = repo_dir.as_path();
    git(p, &["init", "-b", "main"]);
    git(p, &["config", "user.name", "Tine Tester"]);
    git(p, &["config", "user.email", "tester@tine.dev"]);
    std::fs::write(p.join("初始 文件.txt"), b"line one\r\nline two\r\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "初始 提交"]);
    git(p, &["config", "core.autocrlf", "false"]);
    std::fs::write(p.join("second.txt"), b"second\r\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "second 提交"]);

    let helper = copy_helper_to(&outer.path().join("helper 目录 with space"));
    let runner = GitCommandRunner::new("git".into(), Arc::new(CommandLogStore::new()));
    let handle = GixRepoHandle::discover(p).unwrap();
    let config = RebaseSessionConfig::new(
        runner,
        handle,
        p.to_path_buf(),
        EditorHelperCommand::new(helper).arg(HELPER_MARKER_ARG),
    );
    let base = git(p, &["rev-parse", "HEAD~1"]).trim().to_string();
    let (session, started) = RebaseSession::start(config, &base).await.unwrap();
    let plan = started.plan;
    session
        .submit_plan(submit_for_plan(&plan, &[(0, RebaseTodoAction::Reword)]))
        .await
        .unwrap();
    let message = wait_until(Duration::from_secs(10), || {
        session.snapshot().pending_message
    })
    .await;
    assert!(
        message.content.contains("second 提交"),
        "{:?}",
        message.content
    );
    session
        .submit_message(SubmitRebaseMessage {
            request_id: message.id,
            content: "改写后的 message\n".into(),
        })
        .await
        .unwrap();
    let done = wait_until(Duration::from_secs(10), || {
        let snapshot = session.snapshot();
        (snapshot.outcome == Some(RebaseOutcome::Completed)).then_some(snapshot)
    })
    .await;
    assert!(!done.session_active);
    let log = git(p, &["log", "--format=%s", "-1"]);
    assert_eq!(log.trim(), "改写后的 message");
    assert_eq!(std::fs::read(p.join("second.txt")).unwrap(), b"second\r\n");
}

async fn spawn_helper(
    helper: &Path,
    git_dir: &Path,
    addr: std::net::SocketAddr,
    token: &str,
    session: &str,
    timeout_ms: Option<u64>,
    target: &Path,
) -> tokio::process::Child {
    let mut command = tokio::process::Command::new(helper);
    command
        .arg(target)
        .env(HELPER_ENV_ADDR, addr.to_string())
        .env(HELPER_ENV_TOKEN, token)
        .env(HELPER_ENV_SESSION, session)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(timeout_ms) = timeout_ms {
        command.env(HELPER_ENV_TIMEOUT_MS, timeout_ms.to_string());
    }
    let _ = git_dir;
    command.spawn().expect("spawn helper")
}

async fn wait_child_output(
    child: tokio::process::Child,
    duration: Duration,
) -> std::process::Output {
    tokio::time::timeout(duration, child.wait_with_output())
        .await
        .expect("helper timed out")
        .expect("wait helper")
}

#[tokio::test]
async fn helper_ipc_handshake_rejects_bad_token_paths_and_handles_cancel_timeout() {
    let root = tempfile::tempdir().unwrap();
    let git_dir = root.path().join("git dir 中文");
    std::fs::create_dir_all(git_dir.join("rebase-merge")).unwrap();
    let todo = git_dir.join("rebase-merge/git-rebase-todo");
    std::fs::write(&todo, "pick abcdef1 subject\n").unwrap();
    let helper = Path::new(env!("CARGO_BIN_EXE_tine-editor-helper"));

    // Normal sequence handshake (path with spaces + unicode).
    let token = "good-token-123".to_string();
    let session = "session-abc".to_string();
    let (server, addr, mut rx) =
        EditorIpcServer::start(&git_dir, token.clone(), session.clone()).unwrap();
    let child = spawn_helper(helper, &git_dir, addr, &token, &session, None, &todo).await;
    let request = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .expect("incoming request");
    assert_eq!(request.kind, EditorTargetKind::Sequence);
    assert_eq!(request.path, std::fs::canonicalize(&todo).unwrap());
    request.respond(HelperDecision::continue_editing());
    let output = wait_child_output(child, Duration::from_secs(5)).await;
    assert!(output.status.success(), "{output:?}");
    assert!(!String::from_utf8_lossy(&output.stderr).contains(&token));
    drop(server);

    // Commit message target.
    let commit_msg = git_dir.join("COMMIT_EDITMSG");
    std::fs::write(&commit_msg, "commit message\n").unwrap();
    let (server, addr, mut rx) =
        EditorIpcServer::start(&git_dir, token.clone(), session.clone()).unwrap();
    let child = spawn_helper(helper, &git_dir, addr, &token, &session, None, &commit_msg).await;
    let request = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(request.kind, EditorTargetKind::Message);
    request.respond(HelperDecision::cancel("stop requested"));
    let output = wait_child_output(child, Duration::from_secs(5)).await;
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("stop requested"));
    drop(server);

    // Wrong token.
    let (server, addr, mut rx) =
        EditorIpcServer::start(&git_dir, token.clone(), session.clone()).unwrap();
    let child = spawn_helper(helper, &git_dir, addr, "wrong-token", &session, None, &todo).await;
    let output = wait_child_output(child, Duration::from_secs(5)).await;
    assert!(!output.status.success());
    assert!(
        tokio::time::timeout(Duration::from_millis(200), rx.recv())
            .await
            .is_err(),
        "bad token must not reach the session worker"
    );
    drop(server);

    // Wrong session.
    let (server, addr, mut rx) =
        EditorIpcServer::start(&git_dir, token.clone(), session.clone()).unwrap();
    let child = spawn_helper(helper, &git_dir, addr, &token, "other-session", None, &todo).await;
    let output = wait_child_output(child, Duration::from_secs(5)).await;
    assert!(!output.status.success());
    assert!(
        tokio::time::timeout(Duration::from_millis(200), rx.recv())
            .await
            .is_err()
    );
    drop(server);

    // Path outside the git directory.
    let outside = root.path().join("outside todo");
    std::fs::write(&outside, "pick abcdef1\n").unwrap();
    let (server, addr, mut rx) =
        EditorIpcServer::start(&git_dir, token.clone(), session.clone()).unwrap();
    let child = spawn_helper(helper, &git_dir, addr, &token, &session, None, &outside).await;
    let output = wait_child_output(child, Duration::from_secs(5)).await;
    assert!(!output.status.success());
    assert!(
        tokio::time::timeout(Duration::from_millis(200), rx.recv())
            .await
            .is_err()
    );
    drop(server);

    // Helper-side response timeout.
    let (server, addr, mut rx) =
        EditorIpcServer::start(&git_dir, token.clone(), session.clone()).unwrap();
    let child = spawn_helper(helper, &git_dir, addr, &token, &session, Some(150), &todo).await;
    let request = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    let output = wait_child_output(child, Duration::from_secs(3)).await;
    assert!(!output.status.success());
    request.reject("late response");
    drop(server);
}

#[tokio::test]
async fn merge_cherry_pick_and_revert_operation_controls() {
    // Merge conflict, continue.
    let root = conflict_repo();
    let p = root.path();
    let original = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    git(p, &["checkout", "-b", "side", "HEAD~2"]);
    std::fs::write(p.join("c.txt"), "side\n").unwrap();
    git(p, &["commit", "-am", "side edit"]);
    git(p, &["checkout", "main"]);
    let failed = Command::new("git")
        .current_dir(p)
        .args(["merge", "side"])
        .output()
        .unwrap();
    assert!(!failed.status.success());
    let runner = GitCommandRunner::new("git".into(), Arc::new(CommandLogStore::new()));
    let handle = GixRepoHandle::discover(p).unwrap();
    let git_dir = std::fs::canonicalize(handle.git_dir()).unwrap();
    let state = inspect_repo_operation(&runner, p, &git_dir, Some(&handle))
        .await
        .unwrap()
        .expect("merge state");
    assert_eq!(state.kind, RepoOperationKind::Merge);
    assert_eq!(state.pause_reason, Some(OperationPauseReason::Conflict));
    assert!(state.can_continue);
    assert!(!state.can_skip);
    assert!(state.can_abort);
    assert!(
        apply_operation_action(&runner, p, &git_dir, Some(&handle), OperationAction::Skip)
            .await
            .is_err()
    );
    assert!(
        apply_operation_action(
            &runner,
            p,
            &git_dir,
            Some(&handle),
            OperationAction::Continue
        )
        .await
        .is_err(),
        "unresolved conflicts must block continue"
    );
    std::fs::write(p.join("c.txt"), "resolved merge\n").unwrap();
    git(p, &["add", "c.txt"]);
    let after = apply_operation_action(
        &runner,
        p,
        &git_dir,
        Some(&handle),
        OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_ne!(git(p, &["rev-parse", "HEAD"]).trim(), original);
    assert_eq!(git(p, &["status", "--porcelain"]), "");

    // Merge abort.
    git(p, &["reset", "--hard", "HEAD~1"]);
    let head_before = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    let failed = Command::new("git")
        .current_dir(p)
        .args(["merge", "side"])
        .output()
        .unwrap();
    assert!(!failed.status.success());
    let after = apply_operation_action(&runner, p, &git_dir, Some(&handle), OperationAction::Abort)
        .await
        .unwrap();
    assert!(after.is_none());
    assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), head_before);
    assert_eq!(git(p, &["status", "--porcelain"]), "");

    // Cherry-pick conflict, continue and abort/skip.
    let p2dir = tempfile::tempdir().unwrap();
    let p2 = p2dir.path();
    git(p2, &["init", "-b", "main"]);
    git(p2, &["config", "user.name", "Tine Tester"]);
    git(p2, &["config", "user.email", "tester@tine.dev"]);
    std::fs::write(p2.join("x.txt"), "base\n").unwrap();
    git(p2, &["add", "."]);
    git(p2, &["commit", "-m", "base"]);
    git(p2, &["checkout", "-b", "side"]);
    std::fs::write(p2.join("x.txt"), "side\n").unwrap();
    git(p2, &["commit", "-am", "side"]);
    git(p2, &["checkout", "main"]);
    std::fs::write(p2.join("x.txt"), "main\n").unwrap();
    git(p2, &["commit", "-am", "main"]);
    let side = git(p2, &["rev-parse", "side"]).trim().to_string();
    let runner2 = GitCommandRunner::new("git".into(), Arc::new(CommandLogStore::new()));
    let handle2 = GixRepoHandle::discover(p2).unwrap();
    let git_dir2 = std::fs::canonicalize(handle2.git_dir()).unwrap();
    let cp = Command::new("git")
        .current_dir(p2)
        .args(["cherry-pick", &side])
        .output()
        .unwrap();
    assert!(!cp.status.success());
    let state = inspect_repo_operation(&runner2, p2, &git_dir2, Some(&handle2))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(state.kind, RepoOperationKind::CherryPick);
    assert!(state.can_skip && state.can_continue && state.can_abort);
    std::fs::write(p2.join("x.txt"), "resolved\n").unwrap();
    git(p2, &["add", "x.txt"]);
    let after = apply_operation_action(
        &runner2,
        p2,
        &git_dir2,
        Some(&handle2),
        OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(git(p2, &["log", "-1", "--format=%s"]).trim(), "side");

    // Cherry-pick skip.
    let cp = Command::new("git")
        .current_dir(p2)
        .args(["cherry-pick", &side])
        .output()
        .unwrap();
    assert!(!cp.status.success());
    let after = apply_operation_action(
        &runner2,
        p2,
        &git_dir2,
        Some(&handle2),
        OperationAction::Skip,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(git(p2, &["status", "--porcelain"]), "");

    // Revert conflict and abort.
    let p3dir = tempfile::tempdir().unwrap();
    let p3 = p3dir.path();
    git(p3, &["init", "-b", "main"]);
    git(p3, &["config", "user.name", "Tine Tester"]);
    git(p3, &["config", "user.email", "tester@tine.dev"]);
    std::fs::write(p3.join("r.txt"), "one\n").unwrap();
    git(p3, &["add", "."]);
    git(p3, &["commit", "-m", "one"]);
    std::fs::write(p3.join("r.txt"), "two\n").unwrap();
    git(p3, &["commit", "-am", "two"]);
    let first = git(p3, &["rev-parse", "HEAD~1"]).trim().to_string();
    let rv = Command::new("git")
        .current_dir(p3)
        .args(["revert", "--no-edit", &first])
        .output()
        .unwrap();
    assert!(!rv.status.success());
    let runner3 = GitCommandRunner::new("git".into(), Arc::new(CommandLogStore::new()));
    let handle3 = GixRepoHandle::discover(p3).unwrap();
    let git_dir3 = std::fs::canonicalize(handle3.git_dir()).unwrap();
    let state = inspect_repo_operation(&runner3, p3, &git_dir3, Some(&handle3))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(state.kind, RepoOperationKind::Revert);
    let after = apply_operation_action(
        &runner3,
        p3,
        &git_dir3,
        Some(&handle3),
        OperationAction::Abort,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(git(p3, &["status", "--porcelain"]), "");
    let _ = (HelperAction::Continue, HelperAction::Cancel);
}

#[tokio::test]
async fn recovers_conflict_pause_after_restart_and_continues() {
    let dir = conflict_repo();
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let (session, started) = RebaseSession::start(test_config(p), &base).await.unwrap();
    let plan = started.plan;
    session
        .submit_plan(RebasePlanSubmission {
            entries: vec![
                RebasePlanItem {
                    oid: plan.entries[1].oid.clone(),
                    action: RebaseTodoAction::Pick,
                },
                RebasePlanItem {
                    oid: plan.entries[0].oid.clone(),
                    action: RebaseTodoAction::Drop,
                },
            ],
        })
        .await
        .unwrap();
    wait_pause(&session, OperationPauseReason::Conflict).await;
    drop(session);

    let config = test_config(p);
    let state = inspect_repo_operation(
        &config.runner,
        &config.workdir,
        &config.git_dir,
        Some(&config.handle),
    )
    .await
    .unwrap()
    .expect("conflict state on disk");
    assert_eq!(state.kind, RepoOperationKind::Rebase);
    assert_eq!(state.pause_reason, Some(OperationPauseReason::Conflict));
    assert_eq!(state.progress_current, Some(1));
    assert_eq!(state.progress_total, Some(2));
    assert!(state.conflict_count > 0);

    std::fs::write(p.join("c.txt"), "resolved after restart\n").unwrap();
    git(p, &["add", "c.txt"]);
    let (resumed, response) = RebaseSession::resume(config, RebaseResumeAction::Continue)
        .await
        .unwrap();
    let message = match response.pending_message {
        Some(message) => message,
        None => {
            wait_until(Duration::from_secs(10), || {
                resumed.snapshot().pending_message
            })
            .await
        }
    };
    resumed
        .submit_message(SubmitRebaseMessage {
            request_id: message.id,
            content: "edit B after restart\n".into(),
        })
        .await
        .unwrap();
    let done = wait_until(Duration::from_secs(10), || {
        let snapshot = resumed.snapshot();
        (snapshot.outcome == Some(RebaseOutcome::Completed)).then_some(snapshot)
    })
    .await;
    assert!(!done.session_active);
    let log = git(p, &["log", "--format=%s", &format!("{base}..HEAD")]);
    assert_eq!(log.trim(), "edit B after restart");
    assert_eq!(
        std::fs::read_to_string(p.join("c.txt")).unwrap(),
        "resolved after restart\n"
    );
}

#[tokio::test]
async fn message_timeout_preserves_staged_conflict_resolution() {
    let dir = conflict_repo();
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]);
    let config = test_config(p).with_editor_timeout(Duration::from_secs(1));
    let (session, started) = RebaseSession::start(config, base.trim()).await.unwrap();
    let mut plan = submit_for_plan(&started.plan, &[(0, RebaseTodoAction::Drop)]);
    plan.entries.reverse();
    session.submit_plan(plan).await.unwrap();
    wait_pause(&session, OperationPauseReason::Conflict).await;
    std::fs::write(p.join("c.txt"), "hand resolved\n").unwrap();
    git(p, &["add", "c.txt"]);
    assert!(
        session
            .continue_rebase()
            .await
            .unwrap()
            .pending_message
            .is_some()
    );
    wait_until(Duration::from_secs(10), || {
        session.is_finished().then_some(())
    })
    .await;
    assert_eq!(git(p, &["show", ":c.txt"]), "hand resolved\n");
    assert!(session.snapshot().operation.is_some());
    let (resumed, state) = RebaseSession::resume(test_config(p), RebaseResumeAction::Continue)
        .await
        .unwrap();
    resumed
        .submit_message(SubmitRebaseMessage {
            request_id: state.pending_message.unwrap().id,
            content: "resolved after timeout\n".into(),
        })
        .await
        .unwrap();
    wait_until(Duration::from_secs(10), || {
        resumed.is_finished().then_some(())
    })
    .await;
    assert_eq!(git(p, &["show", "HEAD:c.txt"]), "hand resolved\n");
}

#[tokio::test]
async fn continue_with_unstaged_edits_reports_git_failure() {
    let dir = init_linear_repo(3);
    let p = dir.path();
    let base = git(p, &["rev-parse", "HEAD~2"]);
    let (session, started) = RebaseSession::start(test_config(p), base.trim())
        .await
        .unwrap();
    session
        .submit_plan(submit_for_plan(
            &started.plan,
            &[(0, RebaseTodoAction::Edit)],
        ))
        .await
        .unwrap();
    wait_pause(&session, OperationPauseReason::Edit).await;
    std::fs::write(p.join("f1.txt"), "unfinished\n").unwrap();
    assert!(session.continue_rebase().await.is_err());
    assert!(session.snapshot().operation.is_some());
    assert!(!session.snapshot().busy);
    assert_eq!(std::fs::read(p.join("f1.txt")).unwrap(), b"unfinished\n");
}

#[tokio::test]
async fn closing_pending_plan_allows_git_to_clean_up() {
    let dir = init_linear_repo(3);
    let p = dir.path();
    let head = git(p, &["rev-parse", "HEAD"]);
    let base = git(p, &["rev-parse", "HEAD~2"]);
    let (session, _) = RebaseSession::start(test_config(p), base.trim())
        .await
        .unwrap();
    session.request_shutdown();
    wait_until(Duration::from_secs(3), || {
        (session.is_finished() && !p.join(".git/rebase-merge").exists()).then_some(())
    })
    .await;
    assert_eq!(git(p, &["rev-parse", "HEAD"]), head);
}
