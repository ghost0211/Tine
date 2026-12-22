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
