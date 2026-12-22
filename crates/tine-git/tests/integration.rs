use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use tempfile::TempDir;
use tine_git::cli::status::get_status;
use tine_git::cli::{CommandLogStore, GitCommandRunner, detect_git};
use tine_git::read::GixRepoHandle;
use tine_git::types::{
    ConflictKind, FileChangeKind, GraphQuery, GraphScope, GraphSortOrder, RefKind, RepoState,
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
