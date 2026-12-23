use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::error::GitError;
use tine_git::worktree::parse::{parse_worktree_list_porcelain, parse_worktree_list_porcelain_z};
use tine_git::worktree::{
    WorktreeCreateMode, WorktreeCreateRequest, create_worktree, detect_worktree_identity,
    find_branch_worktree, get_worktree_detail, list_worktrees, lock_worktree, move_worktree,
    preview_create_worktree, preview_prune, prune_worktrees, remove_worktree, unlock_worktree,
    verify_worktree_open_path,
};
use tokio::sync::watch;

fn make_runner() -> GitCommandRunner {
    GitCommandRunner::new(PathBuf::from("git"), Arc::new(CommandLogStore::new()))
}

fn git_cmd(dir: &Path, args: &[&str]) -> std::process::Output {
    Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("spawn git")
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = git_cmd(dir, args);
    assert!(
        out.status.success(),
        "git {:?} in {:?} failed:\nstdout: {}\nstderr: {}",
        args,
        dir,
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn configure_repo_identity(dir: &Path) {
    git(dir, &["config", "user.name", "Tine Test"]);
    git(dir, &["config", "user.email", "tine-test@example.com"]);
    git(dir, &["config", "user.useConfigOnly", "true"]);
    git(dir, &["config", "commit.gpgsign", "false"]);
}

fn init_main_repo(root: &Path) -> String {
    fs::create_dir_all(root).unwrap();
    git(root, &["init", "-b", "main"]);
    configure_repo_identity(root);
    fs::write(root.join("README.md"), "hello\n").unwrap();
    git(root, &["add", "README.md"]);
    git(root, &["commit", "-q", "-m", "initial commit"]);
    git(root, &["rev-parse", "HEAD"]).trim().to_string()
}

#[tokio::test]
async fn normal_repo_and_multiple_linked_worktrees_including_from_linked() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    let head = init_main_repo(&main);
    let runner = make_runner();

    // 1. Normal repo has only main worktree
    let list = list_worktrees(&runner, &main).await.unwrap();
    assert_eq!(list.len(), 1);
    assert!(list[0].is_main);
    assert!(list[0].is_current);
    assert!(!list[0].is_linked);
    assert_eq!(list[0].head_branch.as_deref(), Some("main"));
    assert_eq!(list[0].head_oid.as_deref(), Some(head.as_str()));
    assert!(!list[0].actions.move_worktree.enabled);
    assert!(!list[0].actions.remove.enabled);
    assert!(!list[0].actions.lock.enabled);

    // 2. Create multiple linked worktrees
    git(&main, &["branch", "existing-br"]);
    let wt1 = dir.path().join("wt-one");
    let wt2 = dir.path().join("wt-two");
    let res1 = create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::ExistingBranch,
            target_path: wt1.to_str().unwrap().into(),
            branch_name: Some("existing-br".into()),
            start_point: None,
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    assert_eq!(res1.branch.as_deref(), Some("existing-br"));

    let res2 = create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: wt2.to_str().unwrap().into(),
            branch_name: Some("feat/two".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    assert_eq!(res2.branch.as_deref(), Some("feat/two"));

    // 25. Enumerating from a linked worktree discovers main and sibling worktrees
    let from_wt1 = list_worktrees(&runner, &wt1).await.unwrap();
    assert_eq!(from_wt1.len(), 3);
    let main_entry = from_wt1.iter().find(|e| e.is_main).unwrap();
    let wt1_entry = from_wt1
        .iter()
        .find(|e| e.head_branch.as_deref() == Some("existing-br"))
        .unwrap();
    let wt2_entry = from_wt1
        .iter()
        .find(|e| e.head_branch.as_deref() == Some("feat/two"))
        .unwrap();
    assert!(!main_entry.is_current);
    assert!(wt1_entry.is_current);
    assert!(wt1_entry.is_linked);
    assert_eq!(main_entry.common_dir, wt1_entry.common_dir);
    assert_eq!(wt1_entry.common_dir, wt2_entry.common_dir);
    assert_ne!(wt1_entry.git_dir, main_entry.git_dir);
    assert_ne!(wt1_entry.git_dir, wt2_entry.git_dir);

    // 26. Independent HEAD, Index, and Local Changes across worktrees
    fs::write(wt1.join("wt1.txt"), "one\n").unwrap();
    git(&wt1, &["add", "wt1.txt"]);
    fs::write(wt2.join("wt2.txt"), "two\n").unwrap();
    git(&wt2, &["add", "wt2.txt"]);
    git(&wt2, &["commit", "-q", "-m", "commit in wt2"]);

    let main_detail = get_worktree_detail(&runner, &main, main.to_str().unwrap())
        .await
        .unwrap();
    let wt1_detail = get_worktree_detail(&runner, &main, wt1.to_str().unwrap())
        .await
        .unwrap();
    let wt2_detail = get_worktree_detail(&runner, &main, wt2.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(main_detail.entry.staged_count, 0);
    assert_eq!(wt1_detail.entry.staged_count, 1);
    assert_eq!(wt2_detail.entry.staged_count, 0);
    assert_ne!(main_detail.entry.head_oid, wt2_detail.entry.head_oid);
    assert_eq!(wt2_detail.head_subject.as_deref(), Some("commit in wt2"));

    // Legacy --porcelain format matches -z parser output
    let raw_z = git(&main, &["worktree", "list", "--porcelain", "-z"]);
    let raw_legacy = git(&main, &["worktree", "list", "--porcelain"]);
    let pz = parse_worktree_list_porcelain_z(raw_z.as_bytes());
    let pl = parse_worktree_list_porcelain(raw_legacy.as_bytes());
    assert_eq!(pz.len(), pl.len());
    for (a, b) in pz.iter().zip(pl.iter()) {
        assert_eq!(a.path, b.path);
        assert_eq!(a.head_oid, b.head_oid);
        assert_eq!(a.branch_ref, b.branch_ref);
    }

    // verify_worktree_open_path succeeds for valid sibling and rejects non-existent path
    let verified = verify_worktree_open_path(&runner, &main, wt2.to_str().unwrap())
        .await
        .unwrap();
    assert!(verified.ends_with("wt-two"));
    assert!(
        verify_worktree_open_path(&runner, &main, dir.path().join("nope").to_str().unwrap())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn remote_tracking_detached_no_track_and_branch_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let remote = dir.path().join("remote.git");
    let main = dir.path().join("repo");
    fs::create_dir_all(&remote).unwrap();
    git(&remote, &["init", "--bare", "-b", "main"]);
    init_main_repo(&main);
    git(
        &main,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    git(&main, &["push", "-u", "origin", "main"]);
    git(&main, &["checkout", "-q", "-b", "remote-feat"]);
    fs::write(main.join("rf.txt"), "rf\n").unwrap();
    git(&main, &["add", "rf.txt"]);
    git(&main, &["commit", "-q", "-m", "remote feat"]);
    let rf_oid = git(&main, &["rev-parse", "HEAD"]).trim().to_string();
    git(&main, &["push", "origin", "remote-feat"]);
    git(&main, &["checkout", "-q", "main"]);
    git(&main, &["branch", "-D", "remote-feat"]);
    git(&main, &["fetch", "origin"]);

    let runner = make_runner();

    // 4. NewBranch from remote-tracking branch must NOT implicitly set upstream (--no-track)
    let wt_notrack = dir.path().join("wt-notrack");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: wt_notrack.to_str().unwrap().into(),
            branch_name: Some("local-independent".into()),
            start_point: Some("origin/remote-feat".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    let upstream_check = git_cmd(
        &wt_notrack,
        &["config", "--get", "branch.local-independent.remote"],
    );
    assert!(!upstream_check.status.success());

    // 5. TrackRemoteBranch creates a local tracking branch wired to origin/remote-feat
    let wt_track = dir.path().join("wt-track");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::TrackRemoteBranch,
            target_path: wt_track.to_str().unwrap().into(),
            branch_name: Some("remote-feat".into()),
            start_point: Some("origin/remote-feat".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        git(&wt_track, &["config", "--get", "branch.remote-feat.remote"]).trim(),
        "origin"
    );
    assert_eq!(
        git(&wt_track, &["config", "--get", "branch.remote-feat.merge"]).trim(),
        "refs/heads/remote-feat"
    );

    // 6. Detached HEAD worktree from commit OID
    let wt_det = dir.path().join("wt-detached");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::Detached,
            target_path: wt_det.to_str().unwrap().into(),
            branch_name: None,
            start_point: Some(rf_oid.clone()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    let det_detail = get_worktree_detail(&runner, &main, wt_det.to_str().unwrap())
        .await
        .unwrap();
    assert!(det_detail.entry.is_detached);
    assert_eq!(det_detail.entry.head_oid.as_deref(), Some(rf_oid.as_str()));
    assert!(!det_detail.has_detached_unique_commit);

    // 7. Branch already occupied by another worktree is rejected
    let occupied_path = find_branch_worktree(&runner, &main, "remote-feat", None)
        .await
        .unwrap()
        .unwrap();
    assert!(occupied_path.ends_with("wt-track"));
    let wt_dup = dir.path().join("wt-dup");
    let preview = preview_create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::ExistingBranch,
            target_path: wt_dup.to_str().unwrap().into(),
            branch_name: Some("remote-feat".into()),
            start_point: None,
        },
    )
    .await
    .unwrap();
    assert!(!preview.valid);
    assert!(preview.occupied_by_path.is_some());
    assert!(
        create_worktree(
            &runner,
            &main,
            &WorktreeCreateRequest {
                mode: WorktreeCreateMode::ExistingBranch,
                target_path: wt_dup.to_str().unwrap().into(),
                branch_name: Some("remote-feat".into()),
                start_point: None,
            },
            Duration::from_secs(30),
            None,
        )
        .await
        .is_err()
    );
    assert!(!wt_dup.exists());

    // 8. New branch name conflict rejected without touching existing branch
    let conflict_err = create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: wt_dup.to_str().unwrap().into(),
            branch_name: Some("main".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await;
    assert!(conflict_err.is_err());
    assert!(!wt_dup.exists());

    // 9. Chinese, spaces, brackets, and leading-dash target directory path
    let special_wt = dir.path().join("-dash 中文 空格 [测试]");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: special_wt.to_str().unwrap().into(),
            branch_name: Some("feat/unicode-path".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    assert!(special_wt.is_dir());
    let special_detail = get_worktree_detail(&runner, &main, special_wt.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(
        special_detail.entry.head_branch.as_deref(),
        Some("feat/unicode-path")
    );

    // 10 & 28. Non-empty target directory protected and untouched on failure
    let nonempty = dir.path().join("nonempty-target");
    fs::create_dir_all(&nonempty).unwrap();
    fs::write(nonempty.join("precious.txt"), "keep me").unwrap();
    assert!(
        create_worktree(
            &runner,
            &main,
            &WorktreeCreateRequest {
                mode: WorktreeCreateMode::NewBranch,
                target_path: nonempty.to_str().unwrap().into(),
                branch_name: Some("should-not-exist".into()),
                start_point: Some("HEAD".into()),
            },
            Duration::from_secs(30),
            None,
        )
        .await
        .is_err()
    );
    assert_eq!(
        fs::read_to_string(nonempty.join("precious.txt")).unwrap(),
        "keep me"
    );
    assert!(
        !git_cmd(
            &main,
            &["show-ref", "--verify", "refs/heads/should-not-exist"]
        )
        .status
        .success()
    );

    // Target inside `.git` rejected
    assert!(
        create_worktree(
            &runner,
            &main,
            &WorktreeCreateRequest {
                mode: WorktreeCreateMode::NewBranch,
                target_path: main.join(".git/worktrees/bad").to_str().unwrap().into(),
                branch_name: Some("bad-meta".into()),
                start_point: Some("HEAD".into()),
            },
            Duration::from_secs(30),
            None,
        )
        .await
        .is_err()
    );

    // Already-cancelled token aborts cleanly without leaving artifacts
    let wt_cancel = dir.path().join("wt-cancel");
    let (tx, rx) = watch::channel(true);
    let _ = tx;
    let err = create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: wt_cancel.to_str().unwrap().into(),
            branch_name: Some("cancel-br".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        Some(rx),
    )
    .await
    .unwrap_err();
    assert!(matches!(err, GitError::Cancelled));
    assert!(!wt_cancel.exists());
}

#[tokio::test]
async fn lock_unlock_move_remove_and_stale_snapshots() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    let runner = make_runner();

    let wt = dir.path().join("wt-life");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: wt.to_str().unwrap().into(),
            branch_name: Some("life".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();

    // 14. Main worktree rejects lock, unlock, move, remove
    let main_detail = get_worktree_detail(&runner, &main, main.to_str().unwrap())
        .await
        .unwrap();
    assert!(
        lock_worktree(&runner, &main, &main_detail.snapshot, Some("nope"))
            .await
            .is_err()
    );
    assert!(
        move_worktree(
            &runner,
            &main,
            &main_detail.snapshot,
            dir.path().join("main-moved").to_str().unwrap()
        )
        .await
        .is_err()
    );
    assert!(
        remove_worktree(&runner, &main, &main_detail.snapshot)
            .await
            .is_err()
    );

    // 11 & 12. Lock with reason starting with `-`, verify readback, then unlock
    let d1 = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    lock_worktree(&runner, &main, &d1.snapshot, Some("--on-usb-drive"))
        .await
        .unwrap();
    let d_locked = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    assert!(d_locked.entry.is_locked);
    assert_eq!(
        d_locked.entry.lock_reason.as_deref(),
        Some("--on-usb-drive")
    );
    assert!(!d_locked.entry.actions.move_worktree.enabled);
    assert!(!d_locked.entry.actions.remove.enabled);
    assert!(
        remove_worktree(&runner, &main, &d_locked.snapshot)
            .await
            .is_err()
    );

    // 23. Stale snapshot rejected after external unlock
    git(&main, &["worktree", "unlock", wt.to_str().unwrap()]);
    let stale_err = unlock_worktree(&runner, &main, &d_locked.snapshot)
        .await
        .unwrap_err();
    assert!(matches!(stale_err, GitError::StaleSnapshot { .. }));

    // Lock without reason and unlock cleanly
    let d_fresh = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    lock_worktree(&runner, &main, &d_fresh.snapshot, None)
        .await
        .unwrap();
    let d_locked2 = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    assert!(d_locked2.entry.is_locked);
    assert_eq!(d_locked2.entry.lock_reason, None);
    unlock_worktree(&runner, &main, &d_locked2.snapshot)
        .await
        .unwrap();

    // 24. Switching to another branch pointing to the SAME commit OID invalidates snapshot
    let d_before_sw = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    git(&wt, &["checkout", "-q", "-b", "life-same-oid"]);
    let stale_sw = remove_worktree(&runner, &main, &d_before_sw.snapshot)
        .await
        .unwrap_err();
    assert!(matches!(stale_sw, GitError::StaleSnapshot { .. }));

    // 13. Move linked worktree cleanly
    let d_move = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    let wt_moved = dir.path().join("wt-life-moved 中文");
    let move_res = move_worktree(&runner, &main, &d_move.snapshot, wt_moved.to_str().unwrap())
        .await
        .unwrap();
    assert!(!wt.exists());
    assert!(wt_moved.is_dir());
    assert!(move_res.new_path.unwrap().ends_with("wt-life-moved 中文"));

    // 15. Remove clean linked worktree preserves local branch
    let d_rm = get_worktree_detail(&runner, &main, wt_moved.to_str().unwrap())
        .await
        .unwrap();
    remove_worktree(&runner, &main, &d_rm.snapshot)
        .await
        .unwrap();
    assert!(!wt_moved.exists());
    assert!(
        git_cmd(&main, &["show-ref", "--verify", "refs/heads/life-same-oid"])
            .status
            .success()
    );
}

#[tokio::test]
async fn remove_and_move_protect_dirty_ignored_conflicts_ops_detached_and_submodules() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    fs::write(main.join(".gitignore"), "*.ignored\nbuild/\n").unwrap();
    git(&main, &["add", ".gitignore"]);
    git(&main, &["commit", "-q", "-m", "add gitignore"]);
    let runner = make_runner();

    let wt = dir.path().join("wt-guard");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: wt.to_str().unwrap().into(),
            branch_name: Some("guard".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();

    // 16a. Staged file blocks remove
    fs::write(wt.join("staged.txt"), "s\n").unwrap();
    git(&wt, &["add", "staged.txt"]);
    let d = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    assert!(d.entry.staged_count == 1);
    assert!(remove_worktree(&runner, &main, &d.snapshot).await.is_err());
    git(&wt, &["reset", "-q", "HEAD", "--", "staged.txt"]);
    fs::remove_file(wt.join("staged.txt")).unwrap();

    // 16b. Unstaged modification blocks remove
    fs::write(wt.join("README.md"), "modified\n").unwrap();
    let d = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    assert!(d.entry.unstaged_count == 1);
    assert!(remove_worktree(&runner, &main, &d.snapshot).await.is_err());
    git(&wt, &["checkout", "-q", "--", "README.md"]);

    // 16c. Untracked file blocks remove
    fs::write(wt.join("untracked.txt"), "u\n").unwrap();
    let d = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    assert!(d.entry.untracked_count == 1);
    assert!(remove_worktree(&runner, &main, &d.snapshot).await.is_err());
    fs::remove_file(wt.join("untracked.txt")).unwrap();

    // 17. Ignored file (including nested ignored file) blocks remove!
    fs::create_dir_all(wt.join("sub")).unwrap();
    fs::write(wt.join("sub/secret.ignored"), "keep secret").unwrap();
    let d = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    assert!(d.has_ignored_files);
    assert!(d.ignored_count >= 1);
    assert!(!d.entry.actions.remove.enabled);
    let err = remove_worktree(&runner, &main, &d.snapshot)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("ignored"));
    assert!(wt.join("sub/secret.ignored").exists());
    fs::remove_dir_all(wt.join("sub")).unwrap();

    // 18. Merge conflict and in-progress operation block both move and remove
    git(&main, &["branch", "conflict-side"]);
    fs::write(main.join("README.md"), "main line\n").unwrap();
    git(&main, &["commit", "-qam", "main change"]);
    fs::write(wt.join("README.md"), "wt line\n").unwrap();
    git(&wt, &["commit", "-qam", "wt change"]);
    let merge_out = git_cmd(&wt, &["merge", "main"]);
    assert!(!merge_out.status.success());
    let d_conflict = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    assert!(d_conflict.entry.has_conflicts);
    assert!(d_conflict.entry.operation_in_progress.is_some());
    assert!(!d_conflict.entry.actions.move_worktree.enabled);
    assert!(!d_conflict.entry.actions.remove.enabled);
    assert!(
        move_worktree(
            &runner,
            &main,
            &d_conflict.snapshot,
            dir.path().join("nope-move").to_str().unwrap()
        )
        .await
        .is_err()
    );
    assert!(
        remove_worktree(&runner, &main, &d_conflict.snapshot)
            .await
            .is_err()
    );
    git(&wt, &["merge", "--abort"]);

    // 19. Detached HEAD with unique unreachable commit blocks remove
    let wt_det = dir.path().join("wt-det-unique");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::Detached,
            target_path: wt_det.to_str().unwrap().into(),
            branch_name: None,
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    fs::write(wt_det.join("unique.txt"), "precious commit\n").unwrap();
    git(&wt_det, &["add", "unique.txt"]);
    git(&wt_det, &["commit", "-q", "-m", "unique detached commit"]);
    let d_det = get_worktree_detail(&runner, &main, wt_det.to_str().unwrap())
        .await
        .unwrap();
    assert!(d_det.has_detached_unique_commit);
    assert!(!d_det.entry.actions.remove.enabled);
    assert!(
        remove_worktree(&runner, &main, &d_det.snapshot)
            .await
            .is_err()
    );
    // Saving a branch makes the commit reachable, allowing safe removal.
    git(&wt_det, &["branch", "saved-detached"]);
    let d_det_saved = get_worktree_detail(&runner, &main, wt_det.to_str().unwrap())
        .await
        .unwrap();
    assert!(!d_det_saved.has_detached_unique_commit);
    remove_worktree(&runner, &main, &d_det_saved.snapshot)
        .await
        .unwrap();

    // 20. Worktree containing an initialized submodule blocks move and remove
    let sub_origin = dir.path().join("sub-origin");
    init_main_repo(&sub_origin);
    let wt_sub = dir.path().join("wt-with-sub");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: wt_sub.to_str().unwrap().into(),
            branch_name: Some("with-sub".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    git(
        &wt_sub,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            sub_origin.to_str().unwrap(),
            "libs/sub",
        ],
    );
    git(&wt_sub, &["commit", "-q", "-m", "add submodule"]);
    let d_sub = get_worktree_detail(&runner, &main, wt_sub.to_str().unwrap())
        .await
        .unwrap();
    assert!(d_sub.has_initialized_submodules);
    assert!(!d_sub.entry.actions.move_worktree.enabled);
    assert!(!d_sub.entry.actions.remove.enabled);
    assert!(
        move_worktree(
            &runner,
            &main,
            &d_sub.snapshot,
            dir.path().join("wt-sub-moved").to_str().unwrap()
        )
        .await
        .is_err()
    );
    assert!(
        remove_worktree(&runner, &main, &d_sub.snapshot)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn missing_prunable_locked_protection_and_stale_prune_preview() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    let runner = make_runner();

    let wt_missing = dir.path().join("wt-missing");
    let wt_locked_missing = dir.path().join("wt-locked-missing");
    for (p, br) in [(&wt_missing, "br-miss"), (&wt_locked_missing, "br-lock")] {
        create_worktree(
            &runner,
            &main,
            &WorktreeCreateRequest {
                mode: WorktreeCreateMode::NewBranch,
                target_path: p.to_str().unwrap().into(),
                branch_name: Some(br.into()),
                start_point: Some("HEAD".into()),
            },
            Duration::from_secs(30),
            None,
        )
        .await
        .unwrap();
    }
    let d_lock = get_worktree_detail(&runner, &main, wt_locked_missing.to_str().unwrap())
        .await
        .unwrap();
    lock_worktree(&runner, &main, &d_lock.snapshot, Some("offline drive"))
        .await
        .unwrap();

    // 21. Externally delete both directories
    fs::remove_dir_all(&wt_missing).unwrap();
    fs::remove_dir_all(&wt_locked_missing).unwrap();

    let list = list_worktrees(&runner, &main).await.unwrap();
    let miss_entry = list
        .iter()
        .find(|e| e.head_branch.as_deref() == Some("br-miss"))
        .unwrap();
    let lock_entry = list
        .iter()
        .find(|e| e.head_branch.as_deref() == Some("br-lock"))
        .unwrap();
    assert!(miss_entry.is_missing);
    assert!(miss_entry.is_prunable);
    assert!(lock_entry.is_missing);
    assert!(lock_entry.is_locked);
    assert!(!lock_entry.actions.prune.enabled);

    // 22. Prune preview shows unlocked missing as candidate, locked missing as protected
    let preview = preview_prune(&runner, &main, Some("now")).await.unwrap();
    assert_eq!(preview.candidates.len(), 1);
    assert_eq!(preview.protected_entries.len(), 1);
    assert!(preview.protected_entries[0].is_locked);

    // Mutate state before confirming prune -> StaleSnapshot rejected
    let wt_extra = dir.path().join("wt-extra");
    create_worktree(
        &runner,
        &main,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: wt_extra.to_str().unwrap().into(),
            branch_name: Some("br-extra".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    fs::remove_dir_all(&wt_extra).unwrap();
    let stale_prune = prune_worktrees(&runner, &main, &preview.snapshot_id, Some("now"))
        .await
        .unwrap_err();
    assert!(matches!(stale_prune, GitError::StaleSnapshot { .. }));

    // Fresh preview -> execute prune removes unlocked stale records, preserves locked one
    let fresh = preview_prune(&runner, &main, Some("now")).await.unwrap();
    assert_eq!(fresh.candidates.len(), 2);
    let pruned = prune_worktrees(&runner, &main, &fresh.snapshot_id, Some("now"))
        .await
        .unwrap();
    assert_eq!(pruned.removed_count, 2);

    let after = list_worktrees(&runner, &main).await.unwrap();
    assert!(
        after
            .iter()
            .any(|e| e.head_branch.as_deref() == Some("br-lock"))
    );
    assert!(
        !after
            .iter()
            .any(|e| e.head_branch.as_deref() == Some("br-miss"))
    );
    assert!(
        !after
            .iter()
            .any(|e| e.head_branch.as_deref() == Some("br-extra"))
    );
}

#[tokio::test]
async fn bare_and_unborn_repositories_and_twelve_worktrees_listing() {
    let dir = tempfile::tempdir().unwrap();
    let runner = make_runner();

    // 27a. Unborn repository lists cleanly and rejects creating a worktree with clear message
    let unborn = dir.path().join("unborn");
    fs::create_dir_all(&unborn).unwrap();
    git(&unborn, &["init", "-b", "main"]);
    configure_repo_identity(&unborn);
    let unborn_list = list_worktrees(&runner, &unborn).await.unwrap();
    assert_eq!(unborn_list.len(), 1);
    assert!(unborn_list[0].is_unborn);
    let unborn_create = create_worktree(
        &runner,
        &unborn,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: dir.path().join("unborn-wt").to_str().unwrap().into(),
            branch_name: Some("feat".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await;
    assert!(unborn_create.is_err());

    // 27b. Bare repository lists bare hub and allows adding linked worktrees
    let seed = dir.path().join("seed");
    init_main_repo(&seed);
    let bare = dir.path().join("hub.git");
    git(
        dir.path(),
        &[
            "clone",
            "--bare",
            seed.to_str().unwrap(),
            bare.to_str().unwrap(),
        ],
    );
    let bare_id = detect_worktree_identity(&runner, &bare).await.unwrap();
    assert!(bare_id.is_bare);
    assert!(bare_id.is_main);
    let bare_wt = dir.path().join("hub-wt-1");
    create_worktree(
        &runner,
        &bare,
        &WorktreeCreateRequest {
            mode: WorktreeCreateMode::NewBranch,
            target_path: bare_wt.to_str().unwrap().into(),
            branch_name: Some("hub-feat".into()),
            start_point: Some("HEAD".into()),
        },
        Duration::from_secs(30),
        None,
    )
    .await
    .unwrap();
    let bare_list = list_worktrees(&runner, &bare).await.unwrap();
    assert_eq!(bare_list.len(), 2);
    let hub_entry = bare_list.iter().find(|e| e.is_bare).unwrap();
    assert!(!hub_entry.actions.lock.enabled);
    assert!(!hub_entry.actions.move_worktree.enabled);
    assert!(!hub_entry.actions.remove.enabled);

    // Performance smoke: 12 linked worktrees enumerated cleanly via bounded concurrency
    let perf_repo = dir.path().join("perf-main");
    init_main_repo(&perf_repo);
    for i in 1..=12 {
        let wt_dir = dir.path().join(format!("perf-wt-{i:02}"));
        git(
            &perf_repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                &format!("perf-{i:02}"),
                wt_dir.to_str().unwrap(),
            ],
        );
    }
    let started = Instant::now();
    let perf_list = list_worktrees(&runner, &perf_repo).await.unwrap();
    let elapsed = started.elapsed();
    assert_eq!(perf_list.len(), 13);
    assert!(
        elapsed < Duration::from_secs(15),
        "listing 13 worktrees took {elapsed:?}"
    );
}

#[tokio::test]
async fn removal_protects_files_hidden_from_git_status_by_index_flags() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    let runner = make_runner();
    for flag in ["assume-unchanged", "skip-worktree"] {
        let wt = dir.path().join(flag);
        let path = wt.to_str().unwrap();
        git(&main, &["worktree", "add", "--detach", path]);
        let original = get_worktree_detail(&runner, &main, path).await.unwrap();
        git(&wt, &["update-index", &format!("--{flag}"), "README.md"]);
        fs::write(wt.join("README.md"), "private local edits\n").unwrap();
        let detail = get_worktree_detail(&runner, &main, path).await.unwrap();
        assert!(
            remove_worktree(&runner, &main, &original.snapshot)
                .await
                .is_err(),
            "{flag}"
        );
        assert!(!detail.entry.actions.remove.enabled);
        assert!(
            remove_worktree(&runner, &main, &detail.snapshot)
                .await
                .is_err()
        );
        assert_eq!(
            fs::read_to_string(wt.join("README.md")).unwrap(),
            "private local edits\n"
        );
    }
}

#[tokio::test]
async fn prune_respects_configured_expiry_and_invalidates_policy_changes() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    let runner = make_runner();
    let wt = dir.path().join("offline");
    git(
        &main,
        &["worktree", "add", "-b", "offline", wt.to_str().unwrap()],
    );
    fs::rename(&wt, dir.path().join("unmounted")).unwrap();
    git(&main, &["config", "gc.worktreePruneExpire", "3.months.ago"]);
    let recent = preview_prune(&runner, &main, None).await.unwrap();
    assert!(recent.candidates.is_empty());
    assert_eq!(recent.protected_entries.len(), 1);
    git(&main, &["config", "gc.worktreePruneExpire", "never"]);
    assert!(matches!(
        prune_worktrees(&runner, &main, &recent.snapshot_id, None).await,
        Err(GitError::StaleSnapshot { .. })
    ));
    let protected = preview_prune(&runner, &main, None).await.unwrap();
    assert!(protected.candidates.is_empty());
    let immediate = preview_prune(&runner, &main, Some("now")).await.unwrap();
    assert_eq!(immediate.candidates.len(), 1);
    assert!(tine_git::worktree::paths_equal_platform(
        Path::new(immediate.candidates[0].worktree_path.as_deref().unwrap()),
        &fs::canonicalize(dir.path()).unwrap().join("offline")
    ));
    assert!(immediate.candidates[0].is_missing);
}

#[tokio::test]
async fn rejects_swapped_gitfiles_with_the_same_common_directory() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    let runner = make_runner();
    let a = dir.path().join("left");
    let b = dir.path().join("right");
    for wt in [&a, &b] {
        git(
            &main,
            &["worktree", "add", "--detach", wt.to_str().unwrap()],
        );
    }
    fs::copy(b.join(".git"), a.join(".git")).unwrap();
    assert!(
        verify_worktree_open_path(&runner, &main, a.to_str().unwrap())
            .await
            .is_err()
    );
    assert!(detect_worktree_identity(&runner, &a).await.is_err());
    let broken = get_worktree_detail(&runner, &main, a.to_str().unwrap())
        .await
        .unwrap();
    assert!(broken.entry.is_corrupt);
    assert!(!broken.entry.actions.remove.enabled);
    assert!(!broken.entry.actions.move_worktree.enabled);
}

#[tokio::test]
async fn move_snapshot_rejects_replaced_untracked_paths_with_equal_counts() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    let runner = make_runner();
    let wt = dir.path().join("linked");
    git(
        &main,
        &["worktree", "add", "--detach", wt.to_str().unwrap()],
    );
    fs::write(wt.join("old"), "data").unwrap();
    let original = get_worktree_detail(&runner, &main, wt.to_str().unwrap())
        .await
        .unwrap();
    fs::rename(wt.join("old"), wt.join("new")).unwrap();
    let dst = dir.path().join("renamed");
    assert!(matches!(
        move_worktree(&runner, &main, &original.snapshot, dst.to_str().unwrap()).await,
        Err(GitError::StaleSnapshot { .. })
    ));
    assert!(wt.join("new").is_file());
}

#[tokio::test]
async fn create_rejects_a_changed_start_commit_after_preview() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    let runner = make_runner();
    let wt = dir.path().join("linked");
    let request = WorktreeCreateRequest {
        mode: WorktreeCreateMode::NewBranch,
        target_path: wt.to_str().unwrap().into(),
        branch_name: Some("new-feature".into()),
        start_point: Some("HEAD".into()),
    };
    let preview = preview_create_worktree(&runner, &main, &request)
        .await
        .unwrap();
    assert!(preview.valid);
    git(&main, &["commit", "--allow-empty", "-qm", "changed start"]);
    let result = tine_git::worktree::ops::create_worktree_checked(
        &runner,
        &main,
        &request,
        Some(&preview),
        Duration::from_secs(30),
        None,
    )
    .await;
    assert!(matches!(result, Err(GitError::StaleSnapshot { .. })));
    assert!(!wt.exists());
    assert!(git(&main, &["branch", "--list", "new-feature"]).is_empty());
}

#[tokio::test]
async fn moving_a_parent_does_not_break_nested_worktrees() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("repo");
    init_main_repo(&main);
    let runner = make_runner();
    let outer = dir.path().join("outer");
    let inner = outer.join("inner");
    for wt in [&outer, &inner] {
        git(
            &main,
            &["worktree", "add", "--detach", wt.to_str().unwrap()],
        );
    }
    let detail = get_worktree_detail(&runner, &main, outer.to_str().unwrap())
        .await
        .unwrap();
    assert!(!detail.entry.actions.move_worktree.enabled);
    let new = dir.path().join("renamed");
    assert!(
        move_worktree(&runner, &main, &detail.snapshot, new.to_str().unwrap())
            .await
            .is_err()
    );
    assert!(inner.join(".git").is_file());
    assert!(!new.exists());
}
