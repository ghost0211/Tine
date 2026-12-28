use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use tempfile::TempDir;
use tine_git::cli::diff::{get_commit_detail, get_file_diff};
use tine_git::cli::refs::{RefAction::*, apply_ref_action, list_remotes};
use tine_git::cli::status::get_status;
use tine_git::cli::write::{
    create_commit, discard_files, stage_all, stage_files, unstage_all, unstage_files,
};
use tine_git::cli::{CommandLogStore, GitCommandRunner, detect_git};
use tine_git::read::GixRepoHandle;
use tine_git::types::{
    ConflictKind, DiffTarget, FileChangeKind, GraphQuery, GraphScope, GraphSortOrder, RefKind,
    RepoState,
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

fn init_sample_repo() -> TempDir {
    let dir = TempDir::new().expect("tempdir");
    let p = dir.path();
    git(p, &["init", "-b", "main"]);
    git(p, &["config", "user.name", "Tine Tester"]);
    git(p, &["config", "user.email", "tester@tine.dev"]);

    fs::write(p.join("README.md"), "# Sample\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "chore: initial commit"]);

    git(p, &["checkout", "-b", "feat/graph"]);
    fs::write(p.join("graph.rs"), "pub fn layout() {}\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "feat: add graph layout"]);

    git(p, &["checkout", "main"]);
    fs::write(p.join("status.rs"), "pub fn status() {}\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "feat: add status parser"]);

    git(
        p,
        &[
            "merge",
            "--no-ff",
            "feat/graph",
            "-m",
            "merge: integrate feat/graph",
        ],
    );
    git(p, &["tag", "-a", "v0.1.0", "-m", "Release 0.1.0"]);

    dir
}

#[tokio::test]
async fn detects_system_git_version() {
    let env = detect_git(None).await.expect("detect git");
    assert!(env.supported, "expected git >= 2.30, got {env:?}");
    assert!(env.major >= 2);
}

#[tokio::test]
async fn opens_repo_lists_refs_and_walks_graph_paginated() {
    let dir = init_sample_repo();
    let nested = dir.path().join("nested/sub");
    fs::create_dir_all(&nested).unwrap();

    // Open from nested directory
    let handle = GixRepoHandle::discover(&nested).expect("discover repo");
    let info = handle.repo_info().expect("repo info");
    assert_eq!(info.head_branch.as_deref(), Some("main"));
    assert!(!info.is_bare);
    assert!(!info.is_detached);
    assert_eq!(info.state, RepoState::Clean);

    let refs = handle.list_refs().expect("list refs");
    assert!(refs.iter().any(|r| r.name == "main" && r.is_head));
    assert!(
        refs.iter()
            .any(|r| r.name == "feat/graph" && r.kind == RefKind::LocalBranch)
    );
    assert!(
        refs.iter()
            .any(|r| r.name == "v0.1.0" && r.kind == RefKind::Tag)
    );

    // Paginated Topo walk with page size 2 across 4 commits
    let session = handle.start_graph_session(
        "sess-1".to_string(),
        GraphQuery {
            scope: GraphScope::AllRefs,
            sort: GraphSortOrder::Topo,
            search: None,
        },
    );

    let page1 = session.next_page(2).await.expect("page 1");
    assert_eq!(page1.rows.len(), 2);
    assert!(page1.has_more);
    assert_eq!(page1.rows[0].commit.subject, "merge: integrate feat/graph");
    assert!(page1.rows[0].is_merge);

    let page2 = session.next_page(2).await.expect("page 2");
    assert_eq!(page2.rows.len(), 2);
    assert!(!page2.has_more);

    let mut all_rows = page1.rows;
    all_rows.extend(page2.rows);
    assert_eq!(all_rows.len(), 4);
    assert_eq!(all_rows[3].commit.subject, "chore: initial commit");

    // Verify lane continuity across page boundary!
    for pair in all_rows.windows(2) {
        let bottom_cols: BTreeSet<usize> =
            pair[0].outgoing_lanes.iter().map(|s| s.to_col).collect();
        let top_cols: BTreeSet<usize> = pair[1].incoming_lanes.iter().map(|s| s.from_col).collect();
        assert_eq!(bottom_cols, top_cols);
    }

    // Search filter
    let search_session = handle.start_graph_session(
        "sess-search".to_string(),
        GraphQuery {
            scope: GraphScope::AllRefs,
            sort: GraphSortOrder::CommitTime,
            search: Some("status parser".to_string()),
        },
    );
    let filtered = search_session.next_page(50).await.expect("search page");
    assert_eq!(filtered.rows.len(), 1);
    assert_eq!(filtered.rows[0].commit.subject, "feat: add status parser");
}

#[tokio::test]
async fn handles_unborn_empty_repo_gracefully() {
    let dir = TempDir::new().unwrap();
    git(dir.path(), &["init", "-b", "main"]);

    let handle = GixRepoHandle::discover(dir.path()).expect("discover unborn repo");
    let info = handle.repo_info().expect("repo info");
    assert_eq!(info.head_branch.as_deref(), Some("main"));
    assert_eq!(info.head_oid, None);

    let session = handle.start_graph_session("unborn".to_string(), GraphQuery::default());
    let page = session.next_page(50).await.expect("empty page");
    assert!(page.rows.is_empty());
    assert!(!page.has_more);
}

#[tokio::test]
async fn status_reports_staged_unstaged_untracked_rename_and_conflicts() {
    let dir = init_sample_repo();
    let p = dir.path();

    // Create staged rename, unstaged edit, and untracked unicode file
    git(p, &["mv", "status.rs", "status_renamed.rs"]);
    fs::write(p.join("README.md"), "# Modified\n").unwrap();
    fs::write(p.join("中文笔记.txt"), "hello\n").unwrap();

    let logs = Arc::new(CommandLogStore::new());
    let runner = GitCommandRunner::new(PathBuf::from("git"), logs.clone());

    let status = get_status(&runner, p).await.expect("get status");
    assert_eq!(status.branch_head.as_deref(), Some("main"));
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].path, "status_renamed.rs");
    assert_eq!(status.staged[0].orig_path.as_deref(), Some("status.rs"));
    assert_eq!(status.staged[0].index_status, FileChangeKind::Renamed);

    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.unstaged[0].path, "README.md");

    assert_eq!(status.untracked.len(), 1);
    assert_eq!(status.untracked[0].path, "中文笔记.txt");

    // Verify command was recorded in CommandLogStore
    let recorded = logs.list();
    assert_eq!(recorded.len(), 1);
    assert!(recorded[0].succeeded);
    assert!(recorded[0].command.contains("status"));

    // Reset and simulate a real merge conflict
    git(p, &["reset", "--hard", "HEAD"]);
    fs::remove_file(p.join("中文笔记.txt")).unwrap();

    git(p, &["checkout", "-b", "conflict-branch"]);
    fs::write(p.join("README.md"), "branch version\n").unwrap();
    git(p, &["commit", "-am", "edit on branch"]);

    git(p, &["checkout", "main"]);
    fs::write(p.join("README.md"), "main version\n").unwrap();
    git(p, &["commit", "-am", "edit on main"]);

    let merge_out = Command::new("git")
        .current_dir(p)
        .args(["merge", "conflict-branch"])
        .output()
        .unwrap();
    assert!(!merge_out.status.success());

    let handle = GixRepoHandle::discover(p).unwrap();
    assert_eq!(handle.repo_info().unwrap().state, RepoState::Merging);

    let conflict_status = get_status(&runner, p).await.expect("conflict status");
    assert_eq!(conflict_status.conflicted.len(), 1);
    assert_eq!(conflict_status.conflicted[0].path, "README.md");
    assert_eq!(
        conflict_status.conflicted[0].kind,
        ConflictKind::BothModified
    );
    assert!(conflict_status.conflicted[0].base_oid.is_some());
    assert!(conflict_status.conflicted[0].ours_oid.is_some());
    assert!(conflict_status.conflicted[0].theirs_oid.is_some());
}

#[tokio::test]
async fn diff_stage_unstage_discard_commit_and_amend_workflow() {
    let dir = init_sample_repo();
    let p = dir.path();
    let logs = Arc::new(CommandLogStore::new());
    let runner = GitCommandRunner::new(PathBuf::from("git"), logs);
    let handle = GixRepoHandle::discover(p).unwrap();

    // Compare with the checkout Git produces under the active line ending settings.
    let original_readme = git(p, &["cat-file", "--filters", "HEAD:README.md"]);

    // 1. Modify tracked file + create untracked text & binary files
    fs::write(
        p.join("README.md"),
        "# Sample\nAdded line 1\nAdded line 2\n",
    )
    .unwrap();
    fs::write(p.join("new_feature.txt"), "hello\nworld\n").unwrap();
    fs::write(p.join("raw.bin"), [0u8, 1, 2, 3, 255]).unwrap();

    // Inspect unstaged diff
    let unstaged_diff = get_file_diff(
        &runner,
        p,
        Some(p),
        &DiffTarget::WorktreeUnstaged {
            path: "README.md".to_string(),
        },
        false,
    )
    .await
    .expect("unstaged diff");
    assert_eq!(unstaged_diff.additions, 2);
    assert_eq!(unstaged_diff.deletions, 0);
    assert_eq!(unstaged_diff.hunks.len(), 1);

    // Inspect untracked text + binary diffs
    let untracked_diff = get_file_diff(
        &runner,
        p,
        Some(p),
        &DiffTarget::Untracked {
            path: "new_feature.txt".to_string(),
        },
        false,
    )
    .await
    .expect("untracked text diff");
    assert_eq!(untracked_diff.additions, 2);
    assert!(!untracked_diff.is_binary);

    let untracked_bin = get_file_diff(
        &runner,
        p,
        Some(p),
        &DiffTarget::Untracked {
            path: "raw.bin".to_string(),
        },
        false,
    )
    .await
    .expect("untracked bin diff");
    assert!(untracked_bin.is_binary);
    assert_eq!(untracked_bin.total_bytes, 5);
    assert!(untracked_bin.patch_id.is_none());

    // 2. Stage README.md and inspect staged diff
    stage_files(&runner, p, &["README.md".to_string()])
        .await
        .expect("stage README");
    let staged_diff = get_file_diff(
        &runner,
        p,
        Some(p),
        &DiffTarget::WorktreeStaged {
            path: "README.md".to_string(),
        },
        false,
    )
    .await
    .expect("staged diff");
    assert_eq!(staged_diff.additions, 2);

    // 3. Unstage README.md, verify back in unstaged
    unstage_files(
        &runner,
        p,
        &["README.md".to_string()],
        handle.has_head_commit(),
    )
    .await
    .expect("unstage README");
    let st = get_status(&runner, p).await.unwrap();
    assert!(st.staged.is_empty());
    assert_eq!(st.unstaged.len(), 1);

    // 4. Discard untracked raw.bin and keep new_feature.txt
    discard_files(&runner, p, &[], &["raw.bin".to_string()])
        .await
        .expect("discard untracked");
    assert!(!p.join("raw.bin").exists());

    // 5. Stage all, unstage all, then stage README.md + new_feature.txt and commit
    stage_all(&runner, p).await.expect("stage all");
    assert_eq!(get_status(&runner, p).await.unwrap().staged.len(), 2);
    unstage_all(&runner, p, true).await.expect("unstage all");
    assert!(get_status(&runner, p).await.unwrap().staged.is_empty());

    // Discard README.md back to clean, stage only new_feature.txt
    discard_files(&runner, p, &["README.md".to_string()], &[])
        .await
        .expect("discard tracked");
    assert_eq!(
        fs::read_to_string(p.join("README.md")).unwrap(),
        original_readme
    );

    stage_files(&runner, p, &["new_feature.txt".to_string()])
        .await
        .unwrap();
    let committed = create_commit(
        &runner,
        p,
        "feat: add \"quoted\" 中文 feature\n\nDetailed body line 1.\nBody line 2.",
        false,
    )
    .await
    .expect("create commit");
    let new_oid = committed.oid.expect("commit oid");

    // 6. Inspect commit detail & commit file diff
    let detail = get_commit_detail(&handle, &runner, p, &new_oid)
        .await
        .expect("commit detail");
    assert_eq!(detail.subject, "feat: add \"quoted\" 中文 feature");
    assert_eq!(detail.body, "Detailed body line 1.\nBody line 2.");
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "new_feature.txt");
    assert_eq!(detail.files[0].status, FileChangeKind::Added);
    assert_eq!(detail.files[0].additions, Some(2));

    let commit_file_diff = get_file_diff(
        &runner,
        p,
        Some(p),
        &DiffTarget::CommitFile {
            oid: new_oid.clone(),
            path: "new_feature.txt".to_string(),
            old_path: None,
            parent_index: None,
        },
        false,
    )
    .await
    .expect("commit file diff");
    assert_eq!(commit_file_diff.additions, 2);

    // 7. Amend commit message using last_commit_message
    let prev_msg = handle.last_commit_message().unwrap().unwrap();
    assert!(prev_msg.contains("Detailed body line 1."));
    let amended = create_commit(&runner, p, "feat: amended title", true)
        .await
        .expect("amend");
    assert_ne!(amended.oid.as_deref(), Some(new_oid.as_str()));
    assert_eq!(
        handle.last_commit_message().unwrap().as_deref(),
        Some("feat: amended title")
    );
}

#[tokio::test]
async fn unborn_repo_stage_and_unstage_works() {
    let dir = TempDir::new().unwrap();
    let p = dir.path();
    git(p, &["init", "-b", "main"]);
    fs::write(p.join("first.txt"), "hello\n").unwrap();

    let logs = Arc::new(CommandLogStore::new());
    let runner = GitCommandRunner::new(PathBuf::from("git"), logs);
    let handle = GixRepoHandle::discover(p).unwrap();
    assert!(!handle.has_head_commit());

    stage_files(&runner, p, &["first.txt".to_string()])
        .await
        .expect("stage on unborn");
    assert_eq!(get_status(&runner, p).await.unwrap().staged.len(), 1);

    unstage_files(&runner, p, &["first.txt".to_string()], false)
        .await
        .expect("unstage on unborn");
    let st = get_status(&runner, p).await.unwrap();
    assert!(st.staged.is_empty());
    assert_eq!(st.untracked.len(), 1);
}

#[tokio::test]
async fn file_actions_treat_brackets_in_paths_literally() {
    let dir = init_sample_repo();
    let p = dir.path();
    let runner = GitCommandRunner::new(PathBuf::from("git"), Arc::new(CommandLogStore::new()));
    fs::write(p.join("note[1].txt"), "selected\n").unwrap();
    fs::write(p.join("note1.txt"), "keep\n").unwrap();
    let selected = ["note[1].txt".to_string()];
    stage_files(&runner, p, &selected).await.unwrap();
    let status = get_status(&runner, p).await.unwrap();
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].path, selected[0]);
    stage_all(&runner, p).await.unwrap();
    unstage_files(&runner, p, &selected, true).await.unwrap();
    let status = get_status(&runner, p).await.unwrap();
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].path, "note1.txt");
    unstage_all(&runner, p, true).await.unwrap();
    discard_files(&runner, p, &[], &selected).await.unwrap();
    assert!(p.join("note1.txt").exists(), "unselected file removed");
    assert!(!p.join("note[1].txt").exists());
}

#[tokio::test]
async fn discard_rejects_directories_and_restores_only_the_literal_tracked_file() {
    let dir = init_sample_repo();
    let p = dir.path();
    let runner = GitCommandRunner::new(PathBuf::from("git"), Arc::new(CommandLogStore::new()));
    for name in ["file[2]", "file2"] {
        fs::write(p.join(name), "original").unwrap();
    }
    git(p, &["add", "."]);
    fs::write(p.join("file[2]"), "changed").unwrap();
    fs::write(p.join("file2"), "keep").unwrap();
    let diff = get_file_diff(
        &runner,
        p,
        Some(p),
        &DiffTarget::WorktreeUnstaged {
            path: "file[2]".into(),
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(diff.additions, 1);
    discard_files(&runner, p, &["file[2]".into()], &[])
        .await
        .unwrap();
    assert_eq!(fs::read_to_string(p.join("file[2]")).unwrap(), "original");
    assert_eq!(fs::read_to_string(p.join("file2")).unwrap(), "keep");
    fs::create_dir(p.join("folder")).unwrap();
    fs::write(p.join("folder/child"), "keep").unwrap();
    for name in [".", "folder"] {
        assert!(
            discard_files(&runner, p, &[], &[name.into()])
                .await
                .is_err()
        );
    }
    assert!(p.join("folder/child").exists());
}

fn test_runner() -> GitCommandRunner {
    GitCommandRunner::new("git".into(), Arc::new(CommandLogStore::new()))
}

#[tokio::test]
async fn branch_lifecycle_respects_unmerged_work_and_local_edits() {
    let dir = init_sample_repo();
    let p = dir.path();
    let r = test_runner();
    let repo = GixRepoHandle::discover(p).unwrap();
    let head = git(p, &["rev-parse", "HEAD"]).trim().to_owned();
    apply_ref_action(
        &r,
        p,
        &CreateBranch {
            name: "topic".into(),
            target: head,
            switch: true,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        repo.repo_info().unwrap().head_branch.as_deref(),
        Some("topic")
    );
    apply_ref_action(
        &r,
        p,
        &RenameBranch {
            name: "topic".into(),
            new_name: "feature/edits".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        repo.repo_info().unwrap().head_branch.as_deref(),
        Some("feature/edits")
    );
    let delete = DeleteBranch {
        name: "feature/edits".into(),
    };
    assert!(apply_ref_action(&r, p, &delete).await.is_err());
    fs::write(p.join("README.md"), "topic").unwrap();
    git(p, &["commit", "-am", "unmerged"]);
    let switch = SwitchBranch {
        name: "main".into(),
    };
    fs::write(p.join("README.md"), "keep my work").unwrap();
    assert!(apply_ref_action(&r, p, &switch).await.is_err());
    assert_eq!(
        fs::read_to_string(p.join("README.md")).unwrap(),
        "keep my work"
    );
    git(p, &["restore", "README.md"]);
    apply_ref_action(&r, p, &switch).await.unwrap();
    assert!(apply_ref_action(&r, p, &delete).await.is_err());
    git(p, &["merge", "--ff-only", "feature/edits"]);
    apply_ref_action(&r, p, &delete).await.unwrap();
    assert!(
        !repo
            .list_refs()
            .unwrap()
            .iter()
            .any(|r| r.name == "feature/edits")
    );
    apply_ref_action(
        &r,
        p,
        &CreateBranch {
            name: "side".into(),
            target: "HEAD".into(),
            switch: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        repo.repo_info().unwrap().head_branch.as_deref(),
        Some("main")
    );
}

#[tokio::test]
async fn tag_rename_preserves_annotation_and_rejects_collisions() {
    let dir = init_sample_repo();
    let p = dir.path();
    let r = test_runner();
    for (name, message, kind) in [
        ("light", "", "commit"),
        ("release", "First release\n\n说明", "tag"),
    ] {
        apply_ref_action(
            &r,
            p,
            &CreateTag {
                name: name.into(),
                target: "HEAD".into(),
                message: message.into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(git(p, &["cat-file", "-t", name]).trim(), kind);
    }
    let oid = git(p, &["rev-parse", "refs/tags/release"]);
    let rename = |dest: &str| RenameTag {
        name: "release".into(),
        new_name: dest.into(),
    };
    assert!(apply_ref_action(&r, p, &rename("light")).await.is_err());
    apply_ref_action(&r, p, &rename("v1")).await.unwrap();
    assert_eq!(git(p, &["rev-parse", "refs/tags/v1"]), oid);
    assert!(git(p, &["tag", "-l", "release"]).is_empty());
    apply_ref_action(&r, p, &DeleteTag { name: "v1".into() })
        .await
        .unwrap();
    assert!(git(p, &["tag", "-l", "v1"]).is_empty());
}

#[tokio::test]
async fn configure_and_track_remote_without_network_access() {
    let dir = init_sample_repo();
    let p = dir.path();
    let r = test_runner();
    apply_ref_action(
        &r,
        p,
        &AddRemote {
            name: "origin".into(),
            url: "git@example.com:owner/repo.git".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(list_remotes(&r, p).await.unwrap()[0].name, "origin");
    apply_ref_action(
        &r,
        p,
        &RenameRemote {
            name: "origin".into(),
            new_name: "upstream".into(),
        },
    )
    .await
    .unwrap();
    let url = "https://example.com/repo.git";
    apply_ref_action(
        &r,
        p,
        &SetRemoteUrl {
            name: "upstream".into(),
            url: url.into(),
        },
    )
    .await
    .unwrap();
    git(
        p,
        &[
            "remote",
            "set-url",
            "--push",
            "upstream",
            "https://user:secret@example.com/push?key=private",
        ],
    );
    let remotes = list_remotes(&r, p).await.unwrap();
    assert_eq!(remotes[0].fetch_url, url);
    assert_eq!(remotes[0].push_urls, ["https://***@example.com/push?…"]);
    git(p, &["update-ref", "refs/remotes/upstream/topic", "HEAD"]);
    apply_ref_action(
        &r,
        p,
        &TrackBranch {
            name: "topic".into(),
            upstream: "upstream/topic".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        git(p, &["rev-parse", "--abbrev-ref", "@{upstream}"]).trim(),
        "upstream/topic"
    );
    apply_ref_action(
        &r,
        p,
        &RemoveRemote {
            name: "upstream".into(),
        },
    )
    .await
    .unwrap();
    assert!(list_remotes(&r, p).await.unwrap().is_empty());
    assert_eq!(git(p, &["branch", "--show-current"]).trim(), "topic");
}

#[tokio::test]
async fn reject_invalid_ref_names_targets_and_sensitive_urls() {
    let dir = init_sample_repo();
    let p = dir.path();
    let r = test_runner();
    for name in [
        "--force",
        "x\ndelete refs/heads/main",
        "@{-1}",
        "bad..name",
        "HEAD",
    ] {
        assert!(
            apply_ref_action(&r, p, &DeleteBranch { name: name.into() })
                .await
                .is_err()
        );
    }
    assert!(
        apply_ref_action(
            &r,
            p,
            &CreateTag {
                name: "ok".into(),
                target: "--help".into(),
                message: String::new()
            }
        )
        .await
        .is_err()
    );
    for url in [
        "-f",
        "https://user:secret@example.com",
        "https://example.com?key=secret",
        "ext::example",
    ] {
        assert!(
            apply_ref_action(
                &r,
                p,
                &AddRemote {
                    name: "origin".into(),
                    url: url.into()
                }
            )
            .await
            .is_err()
        );
    }
    assert!(!format!("{:?}", r.log_store().list()).contains("secret"));
    assert!(list_remotes(&r, p).await.unwrap().is_empty());
}

use tine_git::cli::network::{SyncAction, sync};
use tine_git::cli::stash::{self, StashAction};
use tokio::sync::oneshot;

async fn synchronize(path: &Path, action: SyncAction) -> tine_git::error::Result<()> {
    let (_tx, rx) = oneshot::channel();
    sync(&test_runner(), path, &action, rx, |_| {}).await
}

#[tokio::test]
async fn fetch_pull_push_with_real_local_remote_and_divergence() {
    let dir = init_sample_repo();
    let p = dir.path();
    let remote = TempDir::new().unwrap();
    git(remote.path(), &["init", "--bare", "-b", "main"]);
    git(
        p,
        &["remote", "add", "origin", remote.path().to_str().unwrap()],
    );
    let push = || SyncAction::Push {
        remote: "origin".into(),
        local: "main".into(),
        branch: "main".into(),
        set_upstream: true,
    };
    let pull = || SyncAction::Pull {
        remote: "origin".into(),
        local: "main".into(),
        branch: "main".into(),
    };
    synchronize(p, push()).await.unwrap();
    assert_eq!(
        git(p, &["rev-parse", "@{upstream}"]),
        git(p, &["rev-parse", "HEAD"])
    );
    let other = TempDir::new().unwrap();
    git(
        other.path(),
        &["clone", remote.path().to_str().unwrap(), "."],
    );
    let advance = || {
        git(other.path(), &["commit", "--allow-empty", "-m", "advance"]);
        git(other.path(), &["push", "origin", "main"]);
    };
    advance();
    let tip = git(other.path(), &["rev-parse", "HEAD"]);
    synchronize(
        p,
        SyncAction::Fetch {
            remote: "origin".into(),
        },
    )
    .await
    .unwrap();
    assert_ne!(git(p, &["rev-parse", "HEAD"]), tip);
    assert_eq!(git(p, &["rev-parse", "origin/main"]), tip);
    synchronize(p, pull()).await.unwrap();
    assert_eq!(git(p, &["rev-parse", "HEAD"]), tip);
    advance();
    git(p, &["commit", "--allow-empty", "-m", "local"]);
    let local = git(p, &["rev-parse", "HEAD"]);
    assert!(synchronize(p, pull()).await.is_err());
    assert!(synchronize(p, push()).await.is_err());
    assert_eq!(git(p, &["rev-parse", "HEAD"]), local);
    assert_eq!(
        git(remote.path(), &["rev-parse", "HEAD"]),
        git(other.path(), &["rev-parse", "HEAD"])
    );
    assert!(
        synchronize(
            p,
            SyncAction::Fetch {
                remote: "--all".into()
            }
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn stash_checks_identity_before_modifying_the_stack() {
    let dir = init_sample_repo();
    let p = dir.path();
    let r = test_runner();
    let save = StashAction::Save {
        message: "draft 中文".into(),
        include_untracked: true,
        keep_index: false,
    };
    assert!(stash::apply(&r, p, &save).await.is_err());
    fs::write(p.join("draft"), "one").unwrap();
    stash::apply(&r, p, &save).await.unwrap();
    assert!(!p.join("draft").exists());
    let first = stash::list(&r, p).await.unwrap().remove(0);
    assert!(first.subject.contains("draft 中文"));
    fs::write(p.join("README.md"), "two").unwrap();
    stash::apply(&r, p, &save).await.unwrap();
    let drop = StashAction::Drop {
        index: 0,
        oid: first.oid.clone(),
    };
    assert!(stash::apply(&r, p, &drop).await.is_err());
    let second = stash::list(&r, p).await.unwrap().remove(0);
    stash::apply(
        &r,
        p,
        &StashAction::Pop {
            index: 0,
            oid: second.oid,
        },
    )
    .await
    .unwrap();
    assert_eq!(fs::read_to_string(p.join("README.md")).unwrap(), "two");
    stash::apply(
        &r,
        p,
        &StashAction::Apply {
            index: 0,
            oid: first.oid,
        },
    )
    .await
    .unwrap();
    assert_eq!(fs::read_to_string(p.join("draft")).unwrap(), "one");
    stash::apply(&r, p, &drop).await.unwrap();
    assert!(stash::list(&r, p).await.unwrap().is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn cancel_push_terminates_hook_and_its_child() {
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;
    let dir = init_sample_repo();
    let p = dir.path();
    let remote = TempDir::new().unwrap();
    git(remote.path(), &["init", "--bare", "-b", "main"]);
    git(
        p,
        &["remote", "add", "origin", remote.path().to_str().unwrap()],
    );
    let hook = p.join(".git/hooks/pre-push");
    fs::write(
        &hook,
        "#!/bin/sh\n(sleep 1; touch orphan) &\necho started >&2\nwait\n",
    )
    .unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    let (tx, rx) = oneshot::channel();
    let mut tx = Some(tx);
    let r = test_runner();
    let action = SyncAction::Push {
        remote: "origin".into(),
        local: "main".into(),
        branch: "main".into(),
        set_upstream: false,
    };
    let task = sync(&r, p, &action, rx, |progress| {
        if progress.message.contains("started")
            && let Some(tx) = tx.take()
        {
            tx.send(()).unwrap();
        }
    });
    let result = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap();
    assert!(
        matches!(result, Err(tine_git::error::GitError::Cancelled)),
        "{result:?}"
    );
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert!(!p.join("orphan").exists());
    assert!(!r.log_store().list()[0].succeeded);
}

#[tokio::test]
async fn conflicting_pop_keeps_stash_and_reports_conflict() {
    let dir = init_sample_repo();
    let p = dir.path();
    let r = test_runner();
    fs::write(p.join("README.md"), "stashed\n").unwrap();
    stash::apply(
        &r,
        p,
        &StashAction::Save {
            message: "draft".into(),
            include_untracked: false,
            keep_index: false,
        },
    )
    .await
    .unwrap();
    fs::write(p.join("README.md"), "committed\n").unwrap();
    git(p, &["commit", "-am", "overlap"]);
    let entry = stash::list(&r, p).await.unwrap().remove(0);
    assert!(
        stash::apply(
            &r,
            p,
            &StashAction::Pop {
                index: entry.index,
                oid: entry.oid.clone()
            }
        )
        .await
        .is_err()
    );
    assert_eq!(stash::list(&r, p).await.unwrap()[0].oid, entry.oid);
    assert_eq!(get_status(&r, p).await.unwrap().conflicted.len(), 1);
}

#[test]
fn log_retains_diagnostics_beyond_preview_until_cleared() {
    let logs = CommandLogStore::new();
    let text = "细节".repeat(500);
    logs.record(
        None,
        "git fetch".into(),
        Some(1),
        std::time::Duration::ZERO,
        &text,
        false,
    );
    let entry = &logs.list()[0];
    assert_eq!(entry.stderr_preview.as_ref().unwrap().chars().count(), 600);
    assert_eq!(logs.stderr(entry.id), Some(text));
    logs.clear();
    assert!(logs.stderr(entry.id).is_none());
}

use tine_git::patch::{PatchAction, PatchRequest, Selection, apply_selection};

fn patch_repo(name: &str, contents: &str) -> TempDir {
    let dir = init_sample_repo();
    let p = dir.path();
    // Explicitly test raw bytes independently of the developer’s checkout setting.
    fs::write(p.join(".git/info/attributes"), "* -text\n").unwrap();
    fs::write(p.join(name), contents).unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "patch fixture"]);
    dir
}

async fn request(
    p: &Path,
    target: DiffTarget,
    action: PatchAction,
    selection: Selection,
) -> PatchRequest {
    let diff = get_file_diff(&test_runner(), p, Some(p), &target, false)
        .await
        .unwrap();
    PatchRequest {
        target,
        action,
        selection,
        patch_id: diff.patch_id.expect("editable file"),
        context_lines: None,
        ignore_whitespace: None,
    }
}

async fn patch(p: &Path, target: DiffTarget, action: PatchAction, selection: Selection) {
    let req = request(p, target, action, selection).await;
    apply_selection(&test_runner(), p, &req).await.unwrap();
}

fn lines(indices: &[usize]) -> Selection {
    Selection::Lines {
        lines: indices.iter().map(|i| (0, *i)).collect(),
    }
}

#[tokio::test]
async fn patch_roundtrip_mixed_eol_and_no_final_newline() {
    use PatchAction::*;
    let file = "中文 [1] name.txt";
    let original = "first\r\na\nb\r\nend";
    let edited = "first\r\nc\nd\r\nlast";
    let dir = patch_repo(file, original);
    let p = dir.path();
    let index = || git(p, &["show", &format!(":{file}")]);
    let disk = || fs::read_to_string(p.join(file)).unwrap();
    let work = || DiffTarget::WorktreeUnstaged { path: file.into() };
    let staged = || DiffTarget::WorktreeStaged { path: file.into() };
    fs::write(p.join(file), edited).unwrap();
    patch(p, work(), Stage, lines(&[2, 5])).await;
    assert_eq!(index(), "first\r\na\nend\nc\n");
    assert_eq!(disk(), edited);
    patch(p, staged(), Unstage, Selection::Hunk { hunk: 0 }).await;
    assert_eq!(index(), original);
    patch(p, work(), Stage, Selection::Hunk { hunk: 0 }).await;
    assert_eq!(index(), edited);
    patch(p, staged(), Unstage, lines(&[1, 5])).await;
    assert_eq!(index(), "first\r\na\nd\r\nlast");
    assert_eq!(disk(), edited);
    patch(p, work(), Discard, Selection::Hunk { hunk: 0 }).await;
    assert_eq!(disk(), index());
}

#[tokio::test]
async fn partial_add_delete_and_discard_preserve_remaining_lines() {
    use PatchAction::*;
    let file = "fresh.txt";
    let dir = init_sample_repo();
    let p = dir.path();
    // Explicitly test raw bytes independently of the developer’s checkout setting.
    fs::write(p.join(".git/info/attributes"), "* -text\n").unwrap();
    let untracked = || DiffTarget::Untracked { path: file.into() };
    let staged = || DiffTarget::WorktreeStaged { path: file.into() };
    let work = || DiffTarget::WorktreeUnstaged { path: file.into() };
    let index = || git(p, &["show", ":fresh.txt"]);
    let disk = || fs::read_to_string(p.join(file)).unwrap();
    let whole = || Selection::Hunk { hunk: 0 };
    fs::write(p.join(file), "a\r\nb\nc\nd").unwrap();
    patch(p, untracked(), Discard, lines(&[1])).await;
    assert_eq!(disk(), "a\r\nc\nd");
    patch(p, untracked(), Stage, lines(&[0, 2])).await;
    assert_eq!(index(), "a\r\nd");
    patch(p, staged(), Unstage, lines(&[0])).await;
    assert_eq!(index(), "d");
    patch(p, staged(), Unstage, whole()).await;
    assert!(git(p, &["ls-files", "--", file]).is_empty());
    assert_eq!(disk(), "a\r\nc\nd");
    patch(p, untracked(), Stage, whole()).await;
    git(p, &["commit", "-m", "new file"]);
    fs::remove_file(p.join(file)).unwrap();
    patch(p, work(), Stage, lines(&[1])).await;
    assert_eq!(index(), "a\r\nd");
    assert!(!p.join(file).exists());
    patch(p, work(), Stage, whole()).await;
    assert!(git(p, &["ls-files", "--", file]).is_empty());
    patch(p, staged(), Unstage, lines(&[1])).await;
    assert_eq!(index(), "c\n");
    patch(p, work(), Discard, whole()).await;
    assert_eq!(disk(), "c\n");
}

#[tokio::test]
async fn partial_changes_across_distant_hunks_and_stale_selection() {
    use PatchAction::*;
    let file = "many";
    let middle = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";
    let dir = patch_repo(file, middle);
    let p = dir.path();
    let work = || DiffTarget::WorktreeUnstaged { path: file.into() };
    let staged = || DiffTarget::WorktreeStaged { path: file.into() };
    let both = || Selection::Lines {
        lines: vec![(0, 1), (1, 3)],
    };
    let edited = format!("before\nsecond\n{middle}after\nlast\n");
    fs::write(p.join(file), &edited).unwrap();
    let stale = request(p, work(), Discard, both()).await;
    patch(p, work(), Stage, both()).await;
    assert_eq!(
        git(p, &["show", ":many"]),
        format!("second\n{middle}after\n")
    );
    patch(p, staged(), Unstage, Selection::Hunk { hunk: 1 }).await;
    assert_eq!(git(p, &["show", ":many"]), format!("second\n{middle}"));
    fs::write(p.join(file), "external\n").unwrap();
    assert!(apply_selection(&test_runner(), p, &stale).await.is_err());
    assert_eq!(fs::read_to_string(p.join(file)).unwrap(), "external\n");
    fs::write(p.join(file), &edited).unwrap();
    patch(p, work(), Discard, Selection::Hunk { hunk: 0 }).await;
    assert_eq!(
        fs::read_to_string(p.join(file)).unwrap(),
        format!("second\n{middle}after\nlast\n")
    );
}

#[tokio::test]
async fn selection_uses_git_clean_conversion_and_rejects_wrong_action() {
    let dir = init_sample_repo();
    let p = dir.path();
    git(p, &["config", "core.autocrlf", "true"]);
    fs::write(p.join(".git/info/attributes"), "fresh text eol=crlf\n").unwrap();
    fs::write(p.join("fresh"), "a\r\nb\r\nc\r\n").unwrap();
    let mut req = request(
        p,
        DiffTarget::Untracked {
            path: "fresh".into(),
        },
        PatchAction::Unstage,
        lines(&[1]),
    )
    .await;
    assert!(apply_selection(&test_runner(), p, &req).await.is_err());
    req.action = PatchAction::Stage;
    apply_selection(&test_runner(), p, &req).await.unwrap();
    assert_eq!(git(p, &["show", ":fresh"]), "b\n");
    req.action = PatchAction::Discard;
    assert!(apply_selection(&test_runner(), p, &req).await.is_err());
    assert_eq!(fs::read(p.join("fresh")).unwrap(), b"a\r\nb\r\nc\r\n");
}

#[tokio::test]
async fn read_only_diffs_do_not_offer_selection() {
    let dir = init_sample_repo();
    let p = dir.path();
    let runner = test_runner();
    let target = DiffTarget::Untracked {
        path: "sample".into(),
    };
    fs::write(p.join("sample"), b"bad\xff\n").unwrap();
    let diff = get_file_diff(&runner, p, Some(p), &target, false)
        .await
        .unwrap();
    assert!(diff.patch_id.is_none());
    fs::write(p.join("sample"), "line\n".repeat(20_001)).unwrap();
    let diff = get_file_diff(&runner, p, Some(p), &target, false)
        .await
        .unwrap();
    assert!(diff.is_truncated && diff.patch_id.is_none());
    let full = get_file_diff(&runner, p, Some(p), &target, true)
        .await
        .unwrap();
    assert!(!full.is_truncated && full.patch_id.is_some());

    let history = DiffTarget::CommitFile {
        oid: git(p, &["rev-list", "--max-parents=0", "HEAD"])
            .trim()
            .into(),
        path: "README.md".into(),
        old_path: None,
        parent_index: None,
    };
    let diff = get_file_diff(&runner, p, Some(p), &history, false)
        .await
        .unwrap();
    assert!(!diff.hunks.is_empty() && diff.patch_id.is_none());
}

#[tokio::test]
async fn discard_all_checks_the_untracked_snapshot_before_deleting() {
    let dir = init_sample_repo();
    let p = dir.path();
    let target = || DiffTarget::Untracked { path: "-".into() };
    fs::write(p.join("-"), "first\n").unwrap();
    let stale = request(p, target(), PatchAction::Discard, lines(&[0])).await;
    fs::write(p.join("-"), "other\n").unwrap();
    assert!(apply_selection(&test_runner(), p, &stale).await.is_err());
    assert_eq!(fs::read(p.join("-")).unwrap(), b"other\n");
    patch(
        p,
        target(),
        PatchAction::Discard,
        Selection::Hunk { hunk: 0 },
    )
    .await;
    assert!(!p.join("-").exists());
    assert!(p.join("README.md").exists());
}

#[tokio::test]
async fn partial_staging_during_merge_keeps_conflicts_and_worktree_bytes() {
    let dir = init_sample_repo();
    let p = dir.path();
    git(p, &["switch", "-c", "other"]);
    fs::write(p.join("README.md"), "other\n").unwrap();
    git(p, &["commit", "-am", "other change"]);
    git(p, &["switch", "main"]);
    fs::write(p.join("README.md"), "local\n").unwrap();
    git(p, &["commit", "-am", "local change"]);
    let merge = Command::new("git")
        .current_dir(p)
        .args(["merge", "other"])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    let stages = git(p, &["ls-files", "-u"]);
    assert_eq!(stages.lines().count(), 3);
    let conflict = fs::read(p.join("README.md")).unwrap();
    let merge_head = git(p, &["rev-parse", "MERGE_HEAD"]);

    fs::write(p.join(".git/info/attributes"), "extra.txt text eol=crlf\n").unwrap();
    let content = b"one\r\ntwo\r\nthree";
    fs::write(p.join("extra.txt"), content).unwrap();
    patch(
        p,
        DiffTarget::Untracked {
            path: "extra.txt".into(),
        },
        PatchAction::Stage,
        lines(&[0, 2]),
    )
    .await;
    assert_eq!(git(p, &["show", ":extra.txt"]), "one\nthree");
    assert_eq!(git(p, &["ls-files", "-u"]), stages);
    patch(
        p,
        DiffTarget::WorktreeStaged {
            path: "extra.txt".into(),
        },
        PatchAction::Unstage,
        Selection::Hunk { hunk: 0 },
    )
    .await;
    assert!(git(p, &["ls-files", "--", "extra.txt"]).is_empty());
    assert_eq!(fs::read(p.join("extra.txt")).unwrap(), content);
    assert_eq!(git(p, &["ls-files", "-u"]), stages);
    assert_eq!(fs::read(p.join("README.md")).unwrap(), conflict);
    assert_eq!(git(p, &["rev-parse", "MERGE_HEAD"]), merge_head);
}

#[tokio::test]
async fn amend_rechecks_branch_even_if_both_branches_point_to_the_same_commit() {
    use tine_git::cli::write::check_amend_target;
    let dir = init_sample_repo();
    let p = dir.path();
    let runner = test_runner();
    let oid = git(p, &["rev-parse", "HEAD"]);
    let expected = Some(oid.trim());
    check_amend_target(&runner, p, expected, Some("main"))
        .await
        .unwrap();
    git(p, &["switch", "-c", "other"]);
    assert!(matches!(
        check_amend_target(&runner, p, expected, Some("main")).await,
        Err(tine_git::error::GitError::StaleSnapshot { .. })
    ));
    git(p, &["commit", "--allow-empty", "-m", "advance"]);
    assert!(
        check_amend_target(&runner, p, expected, Some("other"))
            .await
            .is_err()
    );
    assert!(
        check_amend_target(&runner, p, None, Some("other"))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn diff_options_context_lines_and_ignore_whitespace_safety() {
    use tine_git::cli::diff::get_file_diff_with_options;
    use tine_git::types::DiffOptions;

    let lines: Vec<String> = (1..=40).map(|i| format!("line {i}")).collect();
    let original = format!("{}\n", lines.join("\n"));
    let dir = patch_repo("sample.txt", &original);
    let p = dir.path();
    let runner = test_runner();

    // Modify line 25 with non-whitespace change and line 2 with whitespace-only change
    // (23 lines apart so even -U6 keeps them as two distinct hunks)
    let mut edited_lines = lines.clone();
    edited_lines[1] = "line   2  ".to_string();
    edited_lines[24] = "line 25 CHANGED".to_string();
    fs::write(
        p.join("sample.txt"),
        format!("{}\n", edited_lines.join("\n")),
    )
    .unwrap();

    let target = DiffTarget::WorktreeUnstaged {
        path: "sample.txt".into(),
    };

    // Context lines = 1 vs 6 should change hunk context size
    let diff_u1 = get_file_diff_with_options(
        &runner,
        p,
        Some(p),
        &target,
        false,
        DiffOptions::sanitized(Some(1), Some(false)),
    )
    .await
    .unwrap();
    let diff_u6 = get_file_diff_with_options(
        &runner,
        p,
        Some(p),
        &target,
        false,
        DiffOptions::sanitized(Some(6), Some(false)),
    )
    .await
    .unwrap();
    assert!(diff_u1.patch_id.is_some());
    assert!(diff_u6.patch_id.is_some());
    assert_ne!(diff_u1.patch_id, diff_u6.patch_id);
    assert!(!diff_u1.ignore_whitespace);
    assert_eq!(diff_u1.hunks.len(), 2);
    assert_eq!(diff_u6.hunks.len(), 2);
    assert!(diff_u6.hunks[0].lines.len() > diff_u1.hunks[0].lines.len());

    // Clamping: 0 -> 1, 255 -> 20
    let clamped_low = DiffOptions::sanitized(Some(0), None);
    let clamped_high = DiffOptions::sanitized(Some(255), None);
    assert_eq!(clamped_low.context_lines, 1);
    assert_eq!(clamped_high.context_lines, 20);

    // Ignore whitespace (-w) hides whitespace-only line 2 hunk AND disables patch_id!
    let diff_w = get_file_diff_with_options(
        &runner,
        p,
        Some(p),
        &target,
        false,
        DiffOptions::sanitized(Some(3), Some(true)),
    )
    .await
    .unwrap();
    assert!(diff_w.ignore_whitespace);
    assert!(
        diff_w.patch_id.is_none(),
        "patch_id MUST be None when ignore_whitespace is true"
    );
    assert_eq!(diff_w.hunks.len(), 1);
    assert_eq!(diff_w.additions, 1);
    assert_eq!(diff_w.deletions, 1);

    // apply_selection explicitly rejects ignore_whitespace = Some(true)
    let err = apply_selection(
        &runner,
        p,
        &PatchRequest {
            action: PatchAction::Stage,
            target: target.clone(),
            patch_id: diff_u1.patch_id.clone().unwrap(),
            selection: Selection::Hunk { hunk: 0 },
            context_lines: Some(3),
            ignore_whitespace: Some(true),
        },
    )
    .await
    .expect_err("apply_selection must reject ignore_whitespace=true");
    assert!(err.to_string().contains("Ignore Whitespace"));

    // apply_selection works cleanly with non-default context_lines = 6 (ignore_whitespace = false)
    apply_selection(
        &runner,
        p,
        &PatchRequest {
            action: PatchAction::Stage,
            target: target.clone(),
            patch_id: diff_u6.patch_id.unwrap(),
            selection: Selection::Hunk { hunk: 1 },
            context_lines: Some(6),
            ignore_whitespace: Some(false),
        },
    )
    .await
    .expect("hunk staging with custom context_lines=6 should succeed");
    assert!(git(p, &["diff", "--cached"]).contains("line 25 CHANGED"));
    assert!(!git(p, &["diff", "--cached"]).contains("line   2  "));
}

#[tokio::test]
async fn discard_rejects_changed_contents_index_head_and_replaced_untracked_files() {
    use tine_git::cli::write::{discard_checked, discard_snapshot};
    let repo = init_sample_repo();
    let root = repo.path();
    let runner = test_runner();
    for (path, untracked) in [("README.md", false), ("new file", true)] {
        let file = root.join(path);
        fs::write(&file, "first").unwrap();
        let token = discard_snapshot(&runner, root, path, untracked)
            .await
            .unwrap();
        fs::remove_file(&file).unwrap();
        fs::write(&file, "other").unwrap();
        assert!(
            discard_checked(&runner, root, path.into(), untracked, &token)
                .await
                .is_err()
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "other");
        let token = discard_snapshot(&runner, root, path, untracked)
            .await
            .unwrap();
        git(root, &["commit", "--allow-empty", "-m", "new head"]);
        assert!(
            discard_checked(&runner, root, path.into(), untracked, &token)
                .await
                .is_err()
        );
        if !untracked {
            let token = discard_snapshot(&runner, root, path, false).await.unwrap();
            fs::write(&file, "index").unwrap();
            git(root, &["add", path]);
            fs::write(&file, "other").unwrap();
            assert!(
                discard_checked(&runner, root, path.into(), false, &token)
                    .await
                    .is_err()
            );
        }
        let token = discard_snapshot(&runner, root, path, untracked)
            .await
            .unwrap();
        discard_checked(&runner, root, path.into(), untracked, &token)
            .await
            .unwrap();
        if untracked {
            assert!(!file.exists());
        } else {
            assert_eq!(fs::read_to_string(file).unwrap(), "index");
        }
    }
}
