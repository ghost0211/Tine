use std::fs;
use std::path::Path;
use std::process::{Command, Output};
use std::sync::Arc;
use std::time::Duration;

use tempfile::TempDir;
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::history::{
    BlameOptions, BlameRequest, BlameScope, BlameStatus, FileHistoryRequest, FileHistorySession,
    HistoricalFileDiffRequest, HistoricalFileKind, HistoricalFileRequest, PreviousBlameRequest,
    get_file_blame, get_historical_file, get_historical_file_diff, get_previous_blame_target,
};
use tine_git::read::GixRepoHandle;
use tine_git::types::{DiffTarget, FileChangeKind};

fn git_output(dir: &Path, args: &[&str], envs: &[(&str, &str)]) -> Output {
    let mut cmd = Command::new("git");
    cmd.current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "Tine Tester")
        .env("GIT_AUTHOR_EMAIL", "tester@tine.dev")
        .env("GIT_COMMITTER_NAME", "Tine Tester")
        .env("GIT_COMMITTER_EMAIL", "tester@tine.dev");
    for (key, value) in envs {
        cmd.env(key, value);
    }
    cmd.output().expect("spawn git")
}

fn git_run(dir: &Path, args: &[&str], envs: &[(&str, &str)]) -> Output {
    git_output(dir, args, envs)
}

fn git_ok(dir: &Path, args: &[&str]) -> String {
    let out = git_run(dir, args, &[]);
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

struct Fixture {
    dir: TempDir,
    runner: GitCommandRunner,
    handle: GixRepoHandle,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        git_ok(p, &["init", "-b", "main"]);
        git_ok(p, &["config", "user.name", "Tine Tester"]);
        git_ok(p, &["config", "user.email", "tester@tine.dev"]);
        git_ok(p, &["config", "core.autocrlf", "false"]);
        git_ok(p, &["config", "commit.gpgsign", "false"]);
        git_ok(p, &["config", "tag.gpgsign", "false"]);
        git_ok(p, &["config", "protocol.file.allow", "always"]);
        fs::create_dir_all(p.join(".git/info")).unwrap();
        fs::write(p.join(".git/info/attributes"), "* -text\n").unwrap();
        let handle = GixRepoHandle::discover(p).unwrap();
        let log = Arc::new(CommandLogStore::new());
        let runner = GitCommandRunner::new("git".into(), Arc::clone(&log));
        Self {
            dir,
            runner,
            handle,
        }
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }

    fn git(&self, args: &[&str]) -> String {
        git_ok(self.path(), args)
    }

    fn write(&self, path: &str, content: &[u8]) {
        let file = self.path().join(path);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(file, content).unwrap();
    }

    fn commit_as(&self, author: &str, email: &str, message: &str) {
        let envs = [
            ("GIT_AUTHOR_NAME", author),
            ("GIT_AUTHOR_EMAIL", email),
            ("GIT_COMMITTER_NAME", author),
            ("GIT_COMMITTER_EMAIL", email),
        ];
        let out = git_run(self.path(), &["commit", "-q", "-m", message], &envs);
        assert!(
            out.status.success(),
            "commit failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn commit_all_as(&self, author: &str, email: &str, message: &str) {
        self.git(&["add", "-A"]);
        self.commit_as(author, email, message);
    }

    fn commit_all(&self, message: &str) {
        self.commit_all_as("Tine Tester", "tester@tine.dev", message);
    }

    fn head(&self) -> String {
        self.git(&["rev-parse", "HEAD"]).trim().to_string()
    }

    fn history_request(&self, start_oid: Option<String>, path: &str) -> FileHistoryRequest {
        FileHistoryRequest {
            start_oid,
            path: path.to_string(),
        }
    }

    async fn start_history(&self, start_oid: Option<String>, path: &str) -> FileHistorySession {
        FileHistorySession::start(
            self.runner.clone(),
            &self.handle,
            self.path(),
            &self.history_request(start_oid, path),
        )
        .await
        .expect("start history session")
    }

    async fn collect_history(
        &self,
        start_oid: Option<String>,
        path: &str,
        page_size: usize,
    ) -> (
        Vec<tine_git::history::FileHistoryEntry>,
        Vec<tine_git::history::FileHistoryPage>,
    ) {
        let session = self.start_history(start_oid, path).await;
        let mut entries = Vec::new();
        let mut pages = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let page = session
                .next_page(page_size, cursor)
                .await
                .expect("history page");
            assert_eq!(page.session_id, session.session_id());
            entries.extend(page.entries.clone());
            cursor = page.next_cursor.clone();
            let has_more = page.has_more;
            pages.push(page);
            if !has_more {
                break;
            }
            assert!(cursor.is_some());
        }
        (entries, pages)
    }

    async fn blame(
        &self,
        oid: Option<String>,
        path: &str,
        options: BlameOptions,
        force_large: bool,
    ) -> tine_git::history::BlameResult {
        get_file_blame(
            &self.runner,
            &self.handle,
            self.path(),
            Some(self.path()),
            &BlameRequest {
                oid,
                path: path.to_string(),
                options,
                force_large,
            },
            None,
        )
        .await
        .expect("blame")
    }

    async fn blame_result(
        &self,
        oid: Option<String>,
        path: &str,
    ) -> tine_git::history::BlameResult {
        self.blame(oid, path, BlameOptions::default(), false).await
    }
}

fn history_oids(entries: &[tine_git::history::FileHistoryEntry]) -> Vec<String> {
    entries.iter().map(|e| e.oid.clone()).collect()
}

#[tokio::test]
async fn file_history_tracks_renames_across_pagination_and_fixed_head() {
    let fx = Fixture::new();
    fx.write("src/a.txt", b"one\ntwo\nthree\n");
    fx.commit_all_as("Alice", "alice@example.com", "add a");
    fx.write("src/a.txt", b"one\ntwo\nthree\nfour\n");
    fx.commit_all_as("Bob", "bob@example.com", "edit a");
    // Rename and edit at the same time.
    fs::create_dir_all(fx.path().join("src/utils")).unwrap();
    fs::rename(
        fx.path().join("src/a.txt"),
        fx.path().join("src/utils/a.txt"),
    )
    .unwrap();
    fx.write("src/utils/a.txt", b"one\ntwo\nthree\nfour\nfive\n");
    fx.commit_all_as("Carol", "carol@example.com", "rename and edit a");
    // Rename again into a different directory.
    fs::create_dir_all(fx.path().join("src/lib")).unwrap();
    fs::rename(
        fx.path().join("src/utils/a.txt"),
        fx.path().join("src/lib/helper.txt"),
    )
    .unwrap();
    fx.commit_all_as("Carol", "carol@example.com", "move helper");
    fx.write("src/lib/helper.txt", b"one\nTWO\nthree\nfour\nfive\n");
    fx.commit_all_as("Dave", "dave@example.com", "final edit helper");

    let head = fx.head();
    let old_history = fx
        .collect_history(Some(head.clone()), "src/lib/helper.txt", 2)
        .await;
    let entries = &old_history.0;
    assert_eq!(entries.len(), 5);
    assert_eq!(
        entries
            .iter()
            .map(|e| e.subject.as_str())
            .collect::<Vec<_>>(),
        vec![
            "final edit helper",
            "move helper",
            "rename and edit a",
            "edit a",
            "add a"
        ]
    );
    // Real path in each historical commit, including rename source mapping.
    assert_eq!(entries[0].path, "src/lib/helper.txt");
    assert_eq!(entries[0].status, FileChangeKind::Modified);
    assert_eq!(entries[0].additions, Some(1));
    assert_eq!(entries[0].deletions, Some(1));

    assert_eq!(entries[1].path, "src/lib/helper.txt");
    assert_eq!(entries[1].orig_path.as_deref(), Some("src/utils/a.txt"));
    assert_eq!(entries[1].status, FileChangeKind::Renamed);

    assert_eq!(entries[2].path, "src/utils/a.txt");
    assert_eq!(entries[2].orig_path.as_deref(), Some("src/a.txt"));
    assert_eq!(entries[2].status, FileChangeKind::Renamed);
    assert_eq!(entries[2].subject, "rename and edit a");
    assert_eq!(entries[2].additions, Some(1));

    assert_eq!(entries[3].path, "src/a.txt");
    assert_eq!(entries[3].orig_path, None);
    assert_eq!(entries[4].path, "src/a.txt");
    assert_eq!(entries[4].status, FileChangeKind::Added);
    assert!(entries.iter().all(|e| e.file_exists));

    // Pages were split across rename boundaries and contain no duplicates.
    assert!(old_history.1.len() >= 3);
    let mut unique = history_oids(entries);
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), entries.len());

    // A fixed session is unaffected by HEAD changes between pages.
    let session = fx.start_history(None, "src/lib/helper.txt").await;
    let page1 = session.next_page(2, None).await.unwrap();
    assert_eq!(page1.entries.len(), 2);
    assert!(page1.has_more);
    assert_eq!(page1.start.oid, head);
    assert!(page1.start.from_head);
    fx.write("src/lib/helper.txt", b"new head line\n");
    fx.commit_all_as("Eve", "eve@example.com", "new head commit");
    let page2 = session
        .next_page(2, page1.next_cursor.clone())
        .await
        .unwrap();
    assert_eq!(page2.entries.len(), 2);
    assert_eq!(page2.entries[0].subject, "rename and edit a");
    assert_eq!(page2.entries[1].subject, "edit a");
    let page3 = session
        .next_page(10, page2.next_cursor.clone())
        .await
        .unwrap();
    assert_eq!(page3.entries.len(), 1);
    assert_eq!(page3.entries[0].subject, "add a");
    assert!(!page3.has_more);
    assert!(page3.next_cursor.is_none());
    let all_old = [page1.entries, page2.entries, page3.entries].concat();
    assert_eq!(all_old.len(), 5);
    assert!(all_old.iter().all(|e| e.subject != "new head commit"));

    // Stale/out-of-order cursor is rejected.
    let err = session.next_page(2, page1.next_cursor.clone()).await;
    assert!(err.is_err(), "stale cursor must be rejected");

    // A new session at HEAD sees the new commit, and old cursor cannot be reused.
    let new_page = fx
        .start_history(Some(fx.head()), "src/lib/helper.txt")
        .await
        .next_page(10, None)
        .await
        .unwrap();
    assert_eq!(new_page.entries[0].subject, "new head commit");

    // Explicitly closing/shutting down stops further page requests.
    session.shutdown();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let closed = session.next_page(1, None).await;
    assert!(
        closed.is_err(),
        "closed history session must reject requests"
    );
}

#[tokio::test]
async fn file_history_handles_root_delete_recreate_and_branch_starts() {
    let fx = Fixture::new();
    fx.write("f.txt", b"v1\n");
    fx.commit_all_as("Alice", "alice@example.com", "root add f");
    let root = fx.head();
    fx.write("f.txt", b"v2\n");
    fx.commit_all_as("Bob", "bob@example.com", "modify f");
    let modify_oid = fx.head();
    // Side branch history must stay isolated when started from its commit.
    fx.git(&["checkout", "-q", "-b", "feature"]);
    fx.write("side.txt", b"side\n");
    fx.commit_all("side branch commit");
    fx.write("f.txt", b"side v3\n");
    fx.commit_all("side edit f");
    let side_oid = fx.head();
    fx.git(&["checkout", "-q", "main"]);
    fx.git(&["rm", "-q", "f.txt"]);
    fx.commit_all("delete f");
    let delete_oid = fx.head();

    // History from HEAD (where file is deleted) includes the deletion commit.
    let (entries, _) = fx.collect_history(None, "f.txt", 2).await;
    assert_eq!(entries[0].subject, "delete f");
    assert_eq!(entries[0].status, FileChangeKind::Deleted);
    assert!(!entries[0].file_exists);
    assert_eq!(entries[1].subject, "modify f");
    assert_eq!(entries[1].path, "f.txt");
    assert_eq!(entries[2].subject, "root add f");

    // Deletion commit content is missing with an explicit parent fallback.
    let missing = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: delete_oid.clone(),
            path: "f.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert!(!missing.exists);
    assert_eq!(missing.kind, HistoricalFileKind::Missing);
    let fallback = missing.fallback.expect("parent fallback");
    assert_eq!(fallback.oid, modify_oid);
    assert_eq!(fallback.path, "f.txt");
    let prev_content = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: fallback.oid,
            path: fallback.path,
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(prev_content.content.as_deref(), Some("v2\n"));

    // Start history from the historical deletion commit.
    let (from_delete, _) = fx.collect_history(Some(delete_oid), "f.txt", 10).await;
    assert_eq!(from_delete[0].subject, "delete f");
    assert_eq!(from_delete.len(), 3);

    // Recreate the same path after deletion; history distinguishes Added/Deleted records.
    fx.write("f.txt", b"recreated\n");
    fx.commit_all("recreate f");
    let (recreated, _) = fx.collect_history(None, "f.txt", 2).await;
    assert_eq!(recreated[0].subject, "recreate f");
    assert_eq!(recreated[0].status, FileChangeKind::Added);
    assert_eq!(recreated[1].status, FileChangeKind::Deleted);
    assert_eq!(recreated[2].subject, "modify f");

    // Start at a commit on another branch that has its own path/content.
    let (side_history, _) = fx
        .collect_history(Some(side_oid.clone()), "f.txt", 10)
        .await;
    assert_eq!(side_history[0].subject, "side edit f");
    assert_eq!(side_history[1].subject, "modify f");
    assert_eq!(side_history[2].subject, "root add f");

    // Root commit as start, added file entry.
    let (root_history, _) = fx.collect_history(Some(root.clone()), "f.txt", 10).await;
    assert_eq!(root_history.len(), 1);
    assert_eq!(root_history[0].status, FileChangeKind::Added);
    assert_eq!(root_history[0].oid, root);

    // Detached HEAD still resolves HEAD once for a fixed history session.
    fx.git(&["checkout", "-q", "--detach", &side_oid]);
    let (detached, _) = fx.collect_history(None, "f.txt", 10).await;
    assert_eq!(detached[0].subject, "side edit f");
    assert_eq!(detached[0].oid, side_oid);
}

#[tokio::test]
async fn file_history_validates_inputs_and_special_filenames() {
    let fx = Fixture::new();
    let name = "文档 notes [1].txt";
    fx.write(name, b"hello\n");
    fx.commit_all_as("Alice", "alice@example.com", "add unicode name");
    fx.write(name, b"hello\nworld\n");
    fx.commit_all_as("Bob", "bob@example.com", "edit unicode name");
    let (entries, _) = fx.collect_history(None, name, 10).await;
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].path, name);
    assert_eq!(entries[0].additions, Some(1));

    let invalid_paths = ["", "../x", "/abs/x", ".git/config", "a/.git/config", "a//b"];
    for path in invalid_paths {
        let session = FileHistorySession::start(
            fx.runner.clone(),
            &fx.handle,
            fx.path(),
            &FileHistoryRequest {
                start_oid: None,
                path: path.to_string(),
            },
        )
        .await;
        assert!(session.is_err(), "path should be rejected: {path:?}");
    }
    for oid in [
        "",
        "xyz",
        "1234",
        "0".repeat(39).as_str(),
        "0".repeat(41).as_str(),
    ] {
        let session = FileHistorySession::start(
            fx.runner.clone(),
            &fx.handle,
            fx.path(),
            &FileHistoryRequest {
                start_oid: Some(oid.to_string()),
                path: name.to_string(),
            },
        )
        .await;
        assert!(session.is_err(), "oid should be rejected: {oid}");
    }
    // Valid full but non-existent commit OID is rejected.
    let bad = "a".repeat(40);
    let session = FileHistorySession::start(
        fx.runner.clone(),
        &fx.handle,
        fx.path(),
        &FileHistoryRequest {
            start_oid: Some(bad),
            path: name.to_string(),
        },
    )
    .await;
    assert!(session.is_err());

    // Unborn repository has no history.
    let empty = tempfile::tempdir().unwrap();
    git_ok(empty.path(), &["init", "-b", "main"]);
    let empty_handle = GixRepoHandle::discover(empty.path()).unwrap();
    let empty_session = FileHistorySession::start(
        fx.runner.clone(),
        &empty_handle,
        empty.path(),
        &FileHistoryRequest {
            start_oid: None,
            path: "x".into(),
        },
    )
    .await;
    assert!(empty_session.is_err());

    // Leading dash paths are passed after `--` and must stay literal.
    let dash_name = "-dash file.txt";
    fx.write(dash_name, b"one\n");
    fx.commit_all("add dash filename");
    fx.write(dash_name, b"two\n");
    fx.commit_all("edit dash filename");
    let (dash_history, _) = fx.collect_history(None, dash_name, 10).await;
    assert_eq!(dash_history.len(), 2);
    assert_eq!(dash_history[0].path, dash_name);
    let dash_blame = fx.blame_result(None, dash_name).await;
    assert_eq!(dash_blame.status, BlameStatus::Ok);
    assert_eq!(dash_blame.lines[0].content, "two");

    #[cfg(unix)]
    {
        let newline_name = "line\nbreak.txt";
        fx.write(newline_name, b"first\n");
        fx.commit_all("add newline filename");
        fx.write(newline_name, b"second\n");
        fx.commit_all("edit newline filename");
        let (entries, _) = fx.collect_history(None, newline_name, 10).await;
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].path, newline_name);
    }
}

#[tokio::test]
async fn file_history_handles_merge_commit_history() {
    let fx = Fixture::new();
    fx.write("f.txt", b"base\n");
    fx.commit_all_as("Alice", "alice@example.com", "base");
    fx.git(&["checkout", "-q", "-b", "side"]);
    fx.write("f.txt", b"side change\n");
    fx.commit_all_as("Bob", "bob@example.com", "side modifies f");
    fx.git(&["checkout", "-q", "main"]);
    fx.write("other.txt", b"main only\n");
    fx.commit_all_as("Carol", "carol@example.com", "main adds other");
    let merge_out = Command::new("git")
        .current_dir(fx.path())
        .args(["merge", "side", "-m", "merge side"])
        .env("LC_ALL", "C")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "Carol")
        .env("GIT_AUTHOR_EMAIL", "carol@example.com")
        .env("GIT_COMMITTER_NAME", "Carol")
        .env("GIT_COMMITTER_EMAIL", "carol@example.com")
        .output()
        .unwrap();
    assert!(
        merge_out.status.success(),
        "merge failed: {}",
        String::from_utf8_lossy(&merge_out.stderr)
    );
    let merge_oid = fx.head();
    let parents = fx.git(&["rev-list", "--parents", "-n", "1", &merge_oid]);
    assert_eq!(parents.split_whitespace().count(), 3);

    // History started at the merge commit traverses the side commit without duplicates.
    let (entries, _) = fx
        .collect_history(Some(merge_oid.clone()), "f.txt", 1)
        .await;
    assert!(entries.iter().any(|e| e.subject == "side modifies f"));
    assert!(entries.iter().any(|e| e.subject == "base"));
    assert!(entries.iter().all(|e| e.path == "f.txt"));
    let mut oids = history_oids(&entries);
    oids.sort();
    oids.dedup();
    assert_eq!(oids.len(), entries.len());

    let content = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: merge_oid.clone(),
            path: "f.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(content.content.as_deref(), Some("side change\n"));
}

#[tokio::test]
async fn blame_tracks_multiple_authors_groups_previous_and_renames() {
    let fx = Fixture::new();
    fx.write(
        "old/a.txt",
        b"root line\nsecond line\nthird line\nfourth line\n",
    );
    fx.commit_all_as("Alice", "alice@example.com", "root add");
    let root = fx.head();
    fx.write(
        "old/a.txt",
        b"root line\nbob changed second\nthird line\nbob changed fourth\n",
    );
    fx.commit_all_as("Bob", "bob@example.com", "bob edits two lines");
    let bob_commit = fx.head();
    fs::create_dir_all(fx.path().join("new")).unwrap();
    fs::rename(fx.path().join("old/a.txt"), fx.path().join("new/b.txt")).unwrap();
    fx.commit_all_as("Carol", "carol@example.com", "rename file");
    let rename_commit = fx.head();
    fx.write(
        "new/b.txt",
        b"root line\nbob changed second\ncarol third\nbob changed fourth\ncarol fifth\n",
    );
    fx.commit_all_as("Dave", "dave@example.com", "add fifth");
    let head = fx.head();

    let result = fx.blame_result(Some(head.clone()), "new/b.txt").await;
    assert_eq!(result.scope, BlameScope::Commit);
    assert_eq!(result.status, BlameStatus::Ok);
    assert_eq!(result.oid.as_deref(), Some(head.as_str()));
    assert_eq!(result.lines.len(), 5);
    assert_eq!(result.uncommitted_lines, 0);
    assert_eq!(
        result
            .lines
            .iter()
            .map(|l| l.final_line_no)
            .collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5]
    );
    assert_eq!(result.lines[0].original_line_no, 1);
    assert_eq!(result.lines[2].original_line_no, 3);
    assert_eq!(result.lines[2].content, "carol third");
    assert_eq!(result.lines[2].eol, "\n");
    // Commit metadata is deduplicated and zero OIDs are never fabricated.
    assert!(result.commits.len() <= 3);
    assert!(result.commits.iter().all(|c| c.oid != "0".repeat(40)));
    let line_group = |idx: usize| &result.groups[result.lines[idx].group_index as usize];
    let first_commit = result.commits[line_group(0).commit_index.unwrap() as usize].clone();
    assert_eq!(first_commit.author_name, "Alice");
    assert!(line_group(0).boundary);
    // Lines from before the rename retain their historical filename path.
    assert_eq!(line_group(0).path, "old/a.txt");
    assert_eq!(line_group(1).previous.as_ref().unwrap().oid, root);
    let bob_idx = line_group(1).commit_index.unwrap() as usize;
    assert_eq!(result.commits[bob_idx].author_name, "Bob");
    let shead = result.groups[result.lines[2].group_index as usize]
        .commit_index
        .unwrap() as usize;
    assert_eq!(result.commits[shead].author_name, "Dave");
    // Different commits get distinct groups; non-contiguous occurrences of the
    // same commit get distinct origin groups as well.
    assert_ne!(result.lines[0].group_index, result.lines[1].group_index);
    assert_ne!(result.lines[1].group_index, result.lines[2].group_index);
    assert_ne!(result.lines[1].group_index, result.lines[3].group_index);
    let group_a = &result.groups[result.lines[1].group_index as usize];
    let group_b = &result.groups[result.lines[3].group_index as usize];
    assert_eq!(group_a.commit_index, group_b.commit_index);

    // Blame at an older historical commit uses the path valid at that commit.
    let old = fx.blame_result(Some(root.clone()), "old/a.txt").await;
    assert_eq!(old.status, BlameStatus::Ok);
    assert_eq!(old.lines.len(), 4);
    assert_eq!(old.oid.as_deref(), Some(root.as_str()));
    assert!(old.groups.iter().all(|g| g.boundary));
    assert_eq!(old.commits.len(), 1);
    assert_eq!(old.commits[0].author_name, "Alice");
    // Consecutive lines of the same commit share one origin group.
    assert_eq!(old.lines[0].group_index, old.lines[1].group_index);

    // Blame at the rename commit using its real path works and keeps old origin paths.
    let renamed = fx
        .blame_result(Some(rename_commit.clone()), "new/b.txt")
        .await;
    assert_eq!(renamed.status, BlameStatus::Ok);
    assert_eq!(renamed.lines.len(), 4);
    assert_eq!(renamed.groups[0].path, "old/a.txt");

    // Previous revision mapping uses the exact commit/path pair from porcelain.
    let line2_group = &result.groups[result.lines[1].group_index as usize];
    let previous = line2_group.previous.clone().expect("previous");
    assert_eq!(previous.oid, root);
    let target = get_previous_blame_target(
        &fx.handle,
        &PreviousBlameRequest {
            commit_oid: result.commits[bob_idx].oid.clone(),
            previous_oid: previous.oid.clone(),
            path: line2_group.path.clone(),
            previous_path: previous.path.clone(),
            original_line_no: result.lines[1].original_line_no,
        },
    )
    .unwrap();
    assert_eq!(target.oid, previous.oid);
    assert_eq!(target.path, previous.path);
    // The changed line was rewritten in Bob's commit, so the mapping is deliberately
    // marked as approximate rather than claiming an unverified exact line.
    assert!(!target.exact);
    assert!(target.line.is_some());
    assert!(target.notice.is_some());
    assert_ne!(bob_commit, root);

    // Bad previous-revision requests are rejected clearly.
    assert!(
        get_previous_blame_target(
            &fx.handle,
            &PreviousBlameRequest {
                commit_oid: bob_commit,
                previous_oid: "f".repeat(40),
                path: "old/a.txt".into(),
                previous_path: "old/a.txt".into(),
                original_line_no: 1,
            }
        )
        .is_err()
    );
    assert!(
        get_previous_blame_target(
            &fx.handle,
            &PreviousBlameRequest {
                commit_oid: head,
                previous_oid: rename_commit,
                path: "new/b.txt".into(),
                previous_path: "new/b.txt".into(),
                original_line_no: 999,
            }
        )
        .is_err()
    );
}

#[tokio::test]
async fn blame_handles_crlf_no_newline_tabs_unicode_empty_and_ignore_whitespace() {
    let fx = Fixture::new();
    fx.write(
        "eol.txt",
        b"\tindented\r\nunicode \xe4\xb8\x96\xe7\x95\x8c\r\n\r\nlast no newline",
    );
    fx.commit_all_as("Alice", "alice@example.com", "crlf file");
    let result = fx.blame_result(None, "eol.txt").await;
    assert_eq!(result.status, BlameStatus::Ok);
    assert_eq!(result.lines.len(), 4);
    assert_eq!(result.lines[0].content, "\tindented");
    assert_eq!(result.lines[0].eol, "\r\n");
    assert_eq!(result.lines[1].content, "unicode 世界");
    assert_eq!(result.lines[1].eol, "\r\n");
    assert_eq!(result.lines[2].content, "");
    assert_eq!(result.lines[2].eol, "\r\n");
    assert_eq!(result.lines[3].content, "last no newline");
    assert_eq!(result.lines[3].eol, "");

    // Empty file.
    fx.write("empty.txt", b"");
    fx.commit_all("empty file");
    let empty = fx.blame_result(None, "empty.txt").await;
    assert_eq!(empty.status, BlameStatus::Ok);
    assert_eq!(empty.line_count, Some(0));
    assert!(empty.lines.is_empty());
    assert!(empty.commits.is_empty());

    // Ignore-whitespace changes line attribution.
    fx.write("ws.txt", b"alpha\nbeta\ngamma\n");
    fx.commit_all_as("Alice", "alice@example.com", "ws base");
    let base_commit = fx.head();
    fx.write("ws.txt", b"  alpha\nbeta\ngamma\n");
    fx.commit_all_as("Bob", "bob@example.com", "indent alpha");
    let bob = fx.head();
    let default_blame = fx.blame_result(None, "ws.txt").await;
    let bob_line_commit =
        match default_blame.groups[default_blame.lines[0].group_index as usize].commit_index {
            Some(i) => default_blame.commits[i as usize].author_name.clone(),
            None => "uncommitted".into(),
        };
    assert_eq!(bob_line_commit, "Bob");
    let ignored = fx
        .blame(
            None,
            "ws.txt",
            BlameOptions {
                ignore_whitespace: true,
                detect_moved: false,
                detect_copied: false,
            },
            false,
        )
        .await;
    let ignored_line_commit = ignored.groups[ignored.lines[0].group_index as usize]
        .commit_index
        .map(|i| ignored.commits[i as usize].author_name.clone());
    assert_eq!(ignored_line_commit.as_deref(), Some("Alice"));
    assert_eq!(ignored.commits[0].oid, base_commit);
    assert_ne!(bob, base_commit);

    // Moved lines option is accepted and does not change defaults.
    let moved = fx
        .blame(
            None,
            "ws.txt",
            BlameOptions {
                ignore_whitespace: false,
                detect_moved: true,
                detect_copied: false,
            },
            false,
        )
        .await;
    assert_eq!(moved.status, BlameStatus::Ok);
    assert_eq!(moved.lines.len(), 3);
    // Copied-line detection is opt-in and must be accepted explicitly.
    let copied = fx
        .blame(
            None,
            "ws.txt",
            BlameOptions {
                ignore_whitespace: false,
                detect_moved: false,
                detect_copied: true,
            },
            false,
        )
        .await;
    assert_eq!(copied.status, BlameStatus::Ok);
    assert_eq!(copied.lines.len(), 3);
}

#[tokio::test]
async fn blame_worktree_uncommitted_zero_oid_and_missing_file() {
    let fx = Fixture::new();
    fx.write("tracked.txt", b"one\ntwo\nthree\n");
    fx.commit_all_as("Alice", "alice@example.com", "base");
    let head = fx.head();
    fx.write("tracked.txt", b"one\nlocal change\nthree\nlocal new\n");
    let result = fx.blame_result(None, "tracked.txt").await;
    assert_eq!(result.scope, BlameScope::Worktree);
    assert_eq!(result.status, BlameStatus::Ok);
    assert_eq!(result.head_oid.as_deref(), Some(head.as_str()));
    assert_eq!(result.oid, None);
    assert_eq!(result.lines.len(), 4);
    assert_eq!(result.uncommitted_lines, 2);
    assert_eq!(result.lines[1].content, "local change");
    let uncommitted_group = &result.groups[result.lines[1].group_index as usize];
    assert!(uncommitted_group.commit_index.is_none());
    let uncommitted_group2 = &result.groups[result.lines[3].group_index as usize];
    assert!(uncommitted_group2.commit_index.is_none());
    assert!(result.groups.iter().all(|g| g.previous.is_none()));
    assert!(
        result
            .commits
            .iter()
            .all(|c| c.author_name != "Not Committed Yet")
    );
    assert!(
        result
            .commits
            .iter()
            .all(|c| c.oid.bytes().any(|b| b != b'0'))
    );

    // A worktree missing file returns a structured result with a HEAD fallback.
    fs::remove_file(fx.path().join("tracked.txt")).unwrap();
    let missing = fx.blame_result(None, "tracked.txt").await;
    assert_eq!(missing.status, BlameStatus::WorktreeMissing);
    let fallback = missing.fallback.expect("HEAD fallback");
    assert_eq!(fallback.oid, head);
    assert_eq!(fallback.path, "tracked.txt");
    assert_eq!(fallback.label, "HEAD");
    assert!(missing.lines.is_empty());

    // Untracked path does not fabricate history; invalid path/line breaks rejected.
    fx.write("untracked.txt", b"hello\n");
    let untracked = fx.blame_result(None, "untracked.txt").await;
    assert_ne!(untracked.status, BlameStatus::Ok);
    let newline_err = get_file_blame(
        &fx.runner,
        &fx.handle,
        fx.path(),
        Some(fx.path()),
        &BlameRequest {
            oid: None,
            path: "line\nbreak.txt".into(),
            options: BlameOptions::default(),
            force_large: false,
        },
        None,
    )
    .await;
    assert!(newline_err.is_err());
}

#[tokio::test]
async fn blame_handles_deletion_binary_nonutf8_large_and_repository_isolation() {
    let fx = Fixture::new();
    fx.write("deleted.txt", b"line\n");
    fx.commit_all_as("Alice", "alice@example.com", "add deleted file");
    let add_commit = fx.head();
    fx.git(&["rm", "-q", "deleted.txt"]);
    fx.commit_all_as("Bob", "bob@example.com", "delete file");
    let delete_commit = fx.head();
    let missing = fx
        .blame_result(Some(delete_commit.clone()), "deleted.txt")
        .await;
    assert_eq!(missing.status, BlameStatus::FileMissing);
    let fallback = missing.fallback.expect("parent fallback");
    assert_eq!(fallback.oid, add_commit);

    fx.write("bin.dat", b"abc\0def");
    fx.commit_all("binary");
    let binary = fx.blame_result(None, "bin.dat").await;
    assert_eq!(binary.status, BlameStatus::Binary);
    assert!(binary.is_binary);
    assert!(binary.lines.is_empty());

    fx.write("bad.txt", b"ok\n\xff\xfe\n");
    fx.commit_all("non utf8");
    let nonutf8 = fx.blame_result(None, "bad.txt").await;
    assert_eq!(nonutf8.status, BlameStatus::NonUtf8);
    assert!(nonutf8.lines.is_empty());

    // A small file with >20k lines is blocked by the line threshold.
    let many_lines: String = (0..20_001).map(|i| format!("line {i}\n")).collect();
    fx.write("many.txt", many_lines.as_bytes());
    fx.commit_all("many lines");
    let large = fx.blame_result(None, "many.txt").await;
    assert_eq!(large.status, BlameStatus::LargeFile);
    assert!(large.can_force_large);
    assert!(large.is_large);
    assert!(large.lines.is_empty());
    assert_eq!(large.line_count, Some(20_001));
    let forced = fx
        .blame(None, "many.txt", BlameOptions::default(), true)
        .await;
    assert_eq!(forced.status, BlameStatus::Ok);
    assert_eq!(forced.lines.len(), 20_001);
    assert_eq!(forced.lines[0].content, "line 0");

    // Payload over the default byte threshold is blocked before invoking blame.
    let mut large_payload = Vec::new();
    for _ in 0..2100 {
        large_payload.extend(std::iter::repeat_n(b'a', 1020));
        large_payload.push(b'\n');
    }
    fx.write("large-bytes.txt", &large_payload);
    fx.commit_all("large bytes");
    let large_bytes = fx.blame_result(None, "large-bytes.txt").await;
    assert_eq!(large_bytes.status, BlameStatus::LargeFile);
    assert!(large_bytes.can_force_large);
    assert!(large_bytes.size_bytes as usize > 2 * 1024 * 1024);

    // A single overlong line is protected separately from byte/line thresholds.
    let long_line = "y".repeat(100_000);
    fx.write("long-line.txt", long_line.as_bytes());
    fx.commit_all("long single line");
    let long_line_result = fx.blame_result(None, "long-line.txt").await;
    assert_eq!(long_line_result.status, BlameStatus::LargeFile);
    assert!(long_line_result.can_force_large);
    assert!(
        long_line_result
            .reason
            .as_deref()
            .unwrap()
            .contains("per-line")
    );
    let long_line_forced = fx
        .blame(None, "long-line.txt", BlameOptions::default(), true)
        .await;
    assert_eq!(long_line_forced.status, BlameStatus::Ok);
    assert_eq!(long_line_forced.lines.len(), 1);
    assert_eq!(long_line_forced.lines[0].content.len(), 100_000);

    // Directory and gitlink/symlink degrade clearly.
    fs::create_dir_all(fx.path().join("dir")).unwrap();
    let directory = fx.blame_result(None, "dir").await;
    assert_eq!(directory.status, BlameStatus::UnsupportedFile);

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "secret\n").unwrap();
        symlink(
            outside.path().join("secret.txt"),
            fx.path().join("link.txt"),
        )
        .unwrap();
        let link = fx.blame_result(None, "link.txt").await;
        assert_eq!(link.status, BlameStatus::UnsupportedFile);
        assert!(link.lines.is_empty());
    }

    // Same path in another repository must not leak metadata/content.
    let other = Fixture::new();
    other.write("deleted.txt", b"other repo\n");
    other.commit_all_as("Other", "other@example.com", "other commit");
    let other_blame = other.blame_result(None, "deleted.txt").await;
    assert_eq!(other_blame.status, BlameStatus::Ok);
    assert_eq!(other_blame.commits[0].author_name, "Other");
    assert_eq!(other_blame.lines[0].content, "other repo");
}

#[tokio::test]
async fn blame_handles_bare_repository_historical_commit() {
    let fx = Fixture::new();
    fx.write("f.txt", b"bare content\n");
    fx.commit_all_as("Alice", "alice@example.com", "bare base");
    let oid = fx.head();
    let bare_dir = tempfile::tempdir().unwrap();
    git_ok(
        bare_dir.path(),
        &["clone", "--bare", fx.path().to_str().unwrap(), "repo.git"],
    );
    let bare_path = bare_dir.path().join("repo.git");
    let bare_handle = GixRepoHandle::discover(&bare_path).unwrap();
    let bare_runner = GitCommandRunner::new("git".into(), Arc::new(CommandLogStore::new()));
    let result = get_file_blame(
        &bare_runner,
        &bare_handle,
        &bare_path,
        None,
        &BlameRequest {
            oid: Some(oid),
            path: "f.txt".into(),
            options: BlameOptions::default(),
            force_large: false,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(result.status, BlameStatus::Ok);
    assert_eq!(result.lines[0].content, "bare content");
    let worktree = get_file_blame(
        &bare_runner,
        &bare_handle,
        &bare_path,
        None,
        &BlameRequest {
            oid: None,
            path: "f.txt".into(),
            options: BlameOptions::default(),
            force_large: false,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(worktree.status, BlameStatus::UnsupportedFile);
    let history = FileHistorySession::start(
        bare_runner.clone(),
        &bare_handle,
        &bare_path,
        &FileHistoryRequest {
            start_oid: Some(fx.head()),
            path: "f.txt".into(),
        },
    )
    .await
    .unwrap();
    let page = history.next_page(10, None).await.unwrap();
    assert_eq!(page.entries.len(), 1);
    let content = get_historical_file(
        &bare_handle,
        &HistoricalFileRequest {
            oid: fx.head(),
            path: "f.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(content.content.as_deref(), Some("bare content\n"));
    let diff = get_historical_file_diff(
        &bare_runner,
        &bare_handle,
        &bare_path,
        &HistoricalFileDiffRequest {
            oid: fx.head(),
            path: "f.txt".into(),
            old_path: Some("f.txt".into()),
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(diff.status, FileChangeKind::Added);
    assert_eq!(diff.base_oid, None);
    assert_eq!(diff.diff.additions, 1);
}

#[tokio::test]
async fn history_and_content_and_diff_are_read_only_and_handle_edge_files() {
    let fx = Fixture::new();
    fx.write("src/a.txt", b"one\r\ntwo\r\n");
    fx.commit_all_as("Alice", "alice@example.com", "add a");
    let add_oid = fx.head();
    fx.write("src/a.txt", b"one\r\ntwo changed");
    fx.commit_all_as("Bob", "bob@example.com", "modify a no newline");
    let modify_oid = fx.head();
    fs::create_dir_all(fx.path().join("dst")).unwrap();
    fs::rename(fx.path().join("src/a.txt"), fx.path().join("dst/a.txt")).unwrap();
    fx.commit_all_as("Carol", "carol@example.com", "rename file");
    let rename_oid = fx.head();

    let snapshot = |fx: &Fixture| {
        let head = fx.head();
        let refs = fx.git(&["for-each-ref"]);
        let index = fs::read(fx.path().join(".git/index")).unwrap();
        let status = fx.git(&["status", "--porcelain"]);
        let staged = fx.git(&["ls-files", "--stage"]);
        let file = fs::read(fx.path().join("dst/a.txt")).ok();
        (head, refs, index, status, staged, file)
    };
    let before = snapshot(&fx);

    // Historical content at the initial commit preserves CRLF and no trailing newline.
    let v1 = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: add_oid.clone(),
            path: "src/a.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert!(v1.exists);
    assert_eq!(v1.kind, HistoricalFileKind::Text);
    assert_eq!(v1.content.as_deref(), Some("one\r\ntwo\r\n"));
    assert_eq!(v1.line_count, Some(2));
    assert!(!v1.is_truncated);
    // Rename commit uses the new path; old path is missing with parent fallback.
    let renamed = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: rename_oid.clone(),
            path: "dst/a.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(renamed.content.as_deref(), Some("one\r\ntwo changed"));
    let old_path_missing = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: rename_oid.clone(),
            path: "src/a.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert!(!old_path_missing.exists);
    assert!(old_path_missing.fallback.is_some());

    // Historical diff: root/add, modify, rename, delete.
    let add_diff = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: add_oid.clone(),
            path: "src/a.txt".into(),
            old_path: None,
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(add_diff.status, FileChangeKind::Added);
    assert_eq!(add_diff.base_oid, None);
    assert_eq!(add_diff.diff.additions, 2);
    assert_eq!(add_diff.diff.old_path, None);
    assert_eq!(add_diff.diff.new_path.as_deref(), Some("src/a.txt"));

    let mod_diff = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: modify_oid.clone(),
            path: "src/a.txt".into(),
            old_path: Some("src/a.txt".into()),
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(mod_diff.status, FileChangeKind::Modified);
    assert_eq!(mod_diff.base_oid.as_deref(), Some(add_oid.as_str()));
    assert_eq!(mod_diff.diff.deletions, 1);
    assert_eq!(mod_diff.diff.additions, 1);

    let rename_diff = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: rename_oid.clone(),
            path: "dst/a.txt".into(),
            old_path: Some("src/a.txt".into()),
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(rename_diff.status, FileChangeKind::Renamed);
    assert_eq!(rename_diff.diff.old_path.as_deref(), Some("src/a.txt"));
    assert_eq!(rename_diff.diff.new_path.as_deref(), Some("dst/a.txt"));
    assert_eq!(rename_diff.base_oid.as_deref(), Some(modify_oid.as_str()));

    // Delete file and check deletion diff and missing content fallback.
    fx.git(&["rm", "-q", "dst/a.txt"]);
    fx.commit_all_as("Dave", "dave@example.com", "delete a");
    let delete_oid = fx.head();
    let deleted_diff = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: delete_oid.clone(),
            path: "dst/a.txt".into(),
            old_path: None,
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(deleted_diff.status, FileChangeKind::Deleted);
    assert_eq!(deleted_diff.diff.new_path, None);
    let deleted_content = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: delete_oid.clone(),
            path: "dst/a.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert!(!deleted_content.exists);
    assert_eq!(deleted_content.fallback.as_ref().unwrap().oid, rename_oid);
    let _ = snapshot(&fx);
    // Read-only APIs must not have changed HEAD, refs, index, status, or worktree file.
    // (The deletion/commit above is the only intentional change; re-create snapshot baseline
    // for read-only sub-assertions below.)
    let before_reads = snapshot(&fx);
    let _ = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: rename_oid.clone(),
            path: "dst/a.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    let _ = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: rename_oid.clone(),
            path: "dst/a.txt".into(),
            old_path: Some("src/a.txt".into()),
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    let after_reads = snapshot(&fx);
    assert_eq!(before_reads, after_reads);
    let _ = before;

    // Symlink, gitlink, directory, non-UTF8, binary, large, nonexistent paths.
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink("dst/a.txt", fx.path().join("link")).unwrap();
        fx.commit_all("symlink entry");
        let symlink_oid = fx.head();
        let link = get_historical_file(
            &fx.handle,
            &HistoricalFileRequest {
                oid: symlink_oid,
                path: "link".into(),
                force_large: false,
            },
        )
        .unwrap();
        assert_eq!(link.kind, HistoricalFileKind::Symlink);
        assert_eq!(link.content.as_deref(), Some("dst/a.txt"));
    }
    // Gitlink is created directly in the index/tree.
    fx.git(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("160000,{add_oid},submodule"),
    ]);
    fx.git(&["commit", "-q", "-m", "add gitlink"]);
    let gitlink_oid = fx.head();
    let gitlink = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: gitlink_oid,
            path: "submodule".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(gitlink.kind, HistoricalFileKind::Gitlink);
    assert_eq!(gitlink.object_oid.as_deref(), Some(add_oid.as_str()));

    fx.write(
        "pointer.bin",
        b"version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 123\n",
    );
    fx.commit_all("lfs pointer");
    let pointer_oid = fx.head();
    let pointer = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: pointer_oid,
            path: "pointer.bin".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(pointer.kind, HistoricalFileKind::Text);
    assert!(pointer.is_lfs_pointer);
    assert!(
        pointer
            .content
            .as_deref()
            .unwrap()
            .starts_with("version https://git-lfs.github.com/spec/v1")
    );

    fx.write("bad.txt", b"valid\n\xff\n");
    fx.commit_all("non utf8");
    let nonutf8_oid = fx.head();
    let nonutf8 = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: nonutf8_oid,
            path: "bad.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(nonutf8.kind, HistoricalFileKind::NonUtf8);
    assert!(nonutf8.content.is_none());

    fx.write("bin.dat", b"a\0b");
    fx.commit_all("binary");
    let bin_oid = fx.head();
    let binary = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: bin_oid,
            path: "bin.dat".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(binary.kind, HistoricalFileKind::Binary);
    assert!(binary.is_binary);

    let mut large_bytes = Vec::new();
    for _ in 0..2100 {
        large_bytes.extend(std::iter::repeat_n(b'x', 1020));
        large_bytes.push(b'\n');
    }
    assert!(large_bytes.len() > 2 * 1024 * 1024);
    fx.write("large.txt", &large_bytes);
    fx.commit_all("large file");
    let large_oid = fx.head();
    let large = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: large_oid.clone(),
            path: "large.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert!(large.is_large);
    assert!(large.is_truncated);
    assert!(large.can_force_large);
    assert!(large.content.is_none());
    let loaded = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: large_oid.clone(),
            path: "large.txt".into(),
            force_large: true,
        },
    )
    .unwrap();
    assert_eq!(loaded.content.as_ref().unwrap().len(), large_bytes.len());

    let long_line = "z".repeat(100_000);
    fx.write("long-line.txt", long_line.as_bytes());
    fx.commit_all("long single line file");
    let long_line_oid = fx.head();
    let long_line_protected = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: long_line_oid.clone(),
            path: "long-line.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert!(long_line_protected.is_large);
    assert!(long_line_protected.can_force_large);
    assert!(long_line_protected.content.is_none());
    let long_line_loaded = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: long_line_oid,
            path: "long-line.txt".into(),
            force_large: true,
        },
    )
    .unwrap();
    assert_eq!(
        long_line_loaded.content.as_deref(),
        Some(long_line.as_str())
    );

    let missing = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: large_oid.clone(),
            path: "does-not-exist.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert!(!missing.exists);
    assert!(missing.fallback.is_none());
    assert!(
        get_historical_file(
            &fx.handle,
            &HistoricalFileRequest {
                oid: "not-an-oid".into(),
                path: "x".into(),
                force_large: false,
            },
        )
        .is_err()
    );
    assert!(
        get_historical_file(
            &fx.handle,
            &HistoricalFileRequest {
                oid: large_oid,
                path: "../outside".into(),
                force_large: false,
            },
        )
        .is_err()
    );
}

#[tokio::test]
async fn historical_diff_uses_explicit_first_parent_for_merge_commits() {
    let fx = Fixture::new();
    fx.write("f.txt", b"base\n");
    fx.commit_all_as("Alice", "alice@example.com", "base");
    fx.git(&["checkout", "-q", "-b", "side"]);
    fx.write("f.txt", b"side parent\n");
    fx.commit_all_as("Bob", "bob@example.com", "side edit");
    let side_oid = fx.head();
    fx.git(&["checkout", "-q", "main"]);
    fx.write("f.txt", b"main parent\n");
    fx.commit_all_as("Carol", "carol@example.com", "main edit");
    let first_parent = fx.head();
    let merge = Command::new("git")
        .current_dir(fx.path())
        .args(["merge", "side", "-m", "merge side"])
        .env("LC_ALL", "C")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "Carol")
        .env("GIT_AUTHOR_EMAIL", "carol@example.com")
        .env("GIT_COMMITTER_NAME", "Carol")
        .env("GIT_COMMITTER_EMAIL", "carol@example.com")
        .output()
        .unwrap();
    assert!(!merge.status.success());
    fx.write("f.txt", b"resolved\n");
    fx.commit_all_as("Carol", "carol@example.com", "merge resolved");
    let merge_oid = fx.head();
    assert_eq!(
        fx.git(&["rev-list", "--parents", "-n", "1", &merge_oid])
            .split_whitespace()
            .count(),
        3
    );

    // Default compare is against parent 1 only, not a mix of both parents.
    let first = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: merge_oid.clone(),
            path: "f.txt".into(),
            old_path: None,
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert!(first.is_merge);
    assert_eq!(first.parent_index, Some(1));
    assert_eq!(first.base_oid.as_deref(), Some(first_parent.as_str()));
    assert_eq!(first.diff.additions, 1);
    assert_eq!(first.diff.deletions, 1);
    let all_content: String = first
        .diff
        .hunks
        .iter()
        .flat_map(|h| h.lines.iter())
        .map(|l| l.content.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(all_content.contains("main parent"));
    assert!(!all_content.contains("side parent"));
    assert_eq!(first.diff.old_path.as_deref(), Some("f.txt"));

    // Parent 2 selection is explicit and validated.
    let second = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: merge_oid.clone(),
            path: "f.txt".into(),
            old_path: None,
            parent_index: Some(2),
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(second.parent_index, Some(2));
    assert_eq!(second.base_oid.as_deref(), Some(side_oid.as_str()));
    let second_content: String = second
        .diff
        .hunks
        .iter()
        .flat_map(|h| h.lines.iter())
        .map(|l| l.content.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(second_content.contains("side parent"));

    for bad_parent in [0u32, 3] {
        assert!(
            get_historical_file_diff(
                &fx.runner,
                &fx.handle,
                fx.path(),
                &HistoricalFileDiffRequest {
                    oid: merge_oid.clone(),
                    path: "f.txt".into(),
                    old_path: None,
                    parent_index: Some(bad_parent),
                    force_large: false,
                    context_lines: None,
                    ignore_whitespace: None,
                },
                None,
            )
            .await
            .is_err()
        );
    }
    assert!(
        get_historical_file_diff(
            &fx.runner,
            &fx.handle,
            fx.path(),
            &HistoricalFileDiffRequest {
                oid: base_root_commit(&fx, &merge_oid),
                path: "f.txt".into(),
                old_path: None,
                parent_index: Some(1),
                force_large: false,
                context_lines: None,
                ignore_whitespace: None,
            },
            None,
        )
        .await
        .is_err()
    );

    // Existing DiffTarget::CommitFile uses the same explicit first-parent semantics
    // and supports rename old_path so renamed commits are not shown as new files.
    use tine_git::cli::diff::get_file_diff;
    let commit_diff = get_file_diff(
        &fx.runner,
        fx.path(),
        Some(fx.path()),
        &DiffTarget::CommitFile {
            oid: merge_oid.clone(),
            path: "f.txt".into(),
            old_path: None,
            parent_index: None,
        },
        false,
    )
    .await
    .unwrap();
    let text: String = commit_diff
        .hunks
        .iter()
        .flat_map(|h| h.lines.iter())
        .map(|l| l.content.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text.contains("main parent"));
    assert!(!text.contains("side parent"));

    // Rename via DiffTarget::CommitFile with explicit old_path.
    fx.git(&["mv", "f.txt", "renamed.txt"]);
    fx.commit_all("rename f");
    let rename_oid = fx.head();
    let rename_diff = get_file_diff(
        &fx.runner,
        fx.path(),
        Some(fx.path()),
        &DiffTarget::CommitFile {
            oid: rename_oid.clone(),
            path: "renamed.txt".into(),
            old_path: Some("f.txt".into()),
            parent_index: None,
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(rename_diff.status, FileChangeKind::Renamed);
    assert_eq!(rename_diff.old_path.as_deref(), Some("f.txt"));
    assert_eq!(rename_diff.new_path.as_deref(), Some("renamed.txt"));

    // Commit detail for a merge must not mix second-parent file changes either.
    let detail =
        tine_git::cli::diff::get_commit_detail(&fx.handle, &fx.runner, fx.path(), &merge_oid)
            .await
            .unwrap();
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "f.txt");
    assert_eq!(detail.files[0].additions, Some(1));
    assert_eq!(detail.files[0].deletions, Some(1));
}

fn base_root_commit(fx: &Fixture, _tip: &str) -> String {
    fx.git(&["rev-list", "--max-parents=0", "HEAD"])
        .trim()
        .to_string()
}

#[tokio::test]
async fn all_history_read_apis_keep_repository_state_unchanged() {
    let fx = Fixture::new();
    fx.write("src/a.txt", b"one\ntwo\nthree\n");
    fx.commit_all_as("Alice", "alice@example.com", "add a");
    let base = fx.head();
    fx.write("src/a.txt", b"one\nTWO\nthree\n");
    fx.commit_all_as("Bob", "bob@example.com", "edit line two");
    let edit_oid = fx.head();
    fs::create_dir_all(fx.path().join("src/lib")).unwrap();
    fs::rename(fx.path().join("src/a.txt"), fx.path().join("src/lib/a.txt")).unwrap();
    fx.commit_all_as("Carol", "carol@example.com", "rename a");
    let head = fx.head();
    // Include uncommitted working tree modifications to exercise worktree blame.
    fx.write("src/lib/a.txt", b"one\nTWO\nthree\nlocal\n");

    let snapshot = |fx: &Fixture| {
        let index = fs::read(fx.path().join(".git/index")).unwrap();
        let head_oid = fx.git(&["rev-parse", "HEAD"]);
        let refs = fx.git(&["for-each-ref"]);
        let status = fx.git(&["status", "--porcelain=v2", "-z"]);
        let staged = fx.git(&["ls-files", "--stage"]);
        let worktree = fs::read(fx.path().join("src/lib/a.txt")).unwrap();
        (head_oid, refs, index, status, staged, worktree)
    };
    let before = snapshot(&fx);

    // History session pagination (read-only persistent git log).
    let session = fx.start_history(Some(head.clone()), "src/lib/a.txt").await;
    let page = session.next_page(2, None).await.unwrap();
    assert!(!page.entries.is_empty());
    if page.has_more {
        let _ = session
            .next_page(10, page.next_cursor.clone())
            .await
            .unwrap();
    }
    session.shutdown();
    tokio::time::sleep(Duration::from_millis(30)).await;

    // Historical blame, worktree blame, historical file content and diff.
    let _ = &edit_oid;
    let commit_blame = fx.blame_result(Some(head.clone()), "src/lib/a.txt").await;
    assert_eq!(commit_blame.status, BlameStatus::Ok);
    let worktree_blame = fx.blame_result(None, "src/lib/a.txt").await;
    assert_eq!(worktree_blame.status, BlameStatus::Ok);
    assert_eq!(worktree_blame.uncommitted_lines, 1);
    let content = get_historical_file(
        &fx.handle,
        &HistoricalFileRequest {
            oid: base.clone(),
            path: "src/a.txt".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert_eq!(content.content.as_deref(), Some("one\ntwo\nthree\n"));
    let diff = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: head.clone(),
            path: "src/lib/a.txt".into(),
            old_path: Some("src/a.txt".into()),
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(diff.status, FileChangeKind::Renamed);
    // Previous revision mapping is read-only too.
    let row_group = &commit_blame.groups[commit_blame.lines[1].group_index as usize];
    if let Some(previous) = row_group.previous.clone() {
        let target = get_previous_blame_target(
            &fx.handle,
            &PreviousBlameRequest {
                commit_oid: commit_blame.commits[row_group.commit_index.unwrap() as usize]
                    .oid
                    .clone(),
                previous_oid: previous.oid,
                path: row_group.path.clone(),
                previous_path: previous.path,
                original_line_no: commit_blame.lines[1].original_line_no,
            },
        )
        .unwrap();
        assert!(!target.path.is_empty());
    }

    let after = snapshot(&fx);
    assert_eq!(
        before, after,
        "read-only history APIs changed repository state"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn blame_uses_real_paths_for_git_quoted_rename_and_previous() {
    let fx = Fixture::new();
    let old = "old\t名.txt";
    let new = "now\"\\名.txt";
    fx.write(old, b"one\ntwo\nthree\nfour\n");
    fx.commit_all("first");
    let root = fx.head();
    fx.git(&["mv", old, new]);
    fx.write(new, b"one\nNEW\nthree\nfour\n");
    fx.commit_all("change while renaming");
    let result = fx.blame_result(Some(fx.head()), new).await;
    let group = &result.groups[result.lines[1].group_index as usize];
    assert_eq!(group.path, new);
    let previous = group.previous.as_ref().unwrap();
    assert_eq!(previous.path, old);
    let target = get_previous_blame_target(
        &fx.handle,
        &PreviousBlameRequest {
            commit_oid: fx.head(),
            previous_oid: previous.oid.clone(),
            path: group.path.clone(),
            previous_path: previous.path.clone(),
            original_line_no: 2,
        },
    )
    .unwrap();
    assert_eq!(target.oid, root);
    assert_eq!(target.path, old);
    assert_eq!(target.line, Some(2));
}

#[tokio::test]
async fn history_allows_record_separator_in_subject() {
    let fx = Fixture::new();
    fx.write("f", b"one\n");
    fx.commit_all("\u{1e}literal subject");
    let (entries, _) = fx.collect_history(None, "f", 1).await;
    assert_eq!(entries[0].subject, "\u{1e}literal subject");
}

#[tokio::test]
async fn history_blame_disables_textconv() {
    let fx = Fixture::new();
    fx.write("f.txt", b"one\ntwo\n");
    fx.write(".gitattributes", b"*.txt diff=convert\n");
    fx.git(&["config", "diff.convert.textconv", "git version"]);
    fx.commit_all("original");
    let result = fx.blame_result(Some(fx.head()), "f.txt").await;
    assert_eq!(result.lines[0].content, "one");
    assert_eq!(result.lines[1].content, "two");
}

#[tokio::test]
async fn shallow_boundary_is_a_local_root_for_both_diff_views() {
    let fx = Fixture::new();
    fx.write("f", b"base\n");
    fx.commit_all("base");
    fx.write("f", b"changed\n");
    fx.commit_all("boundary");
    let oid = fx.head();
    // Model a shallow boundary even when another ref has retained the parent object.
    fs::write(fx.handle.git_dir().join("shallow"), format!("{oid}\n")).unwrap();
    let detail = tine_git::cli::diff::get_commit_detail(&fx.handle, &fx.runner, fx.path(), &oid)
        .await
        .unwrap();
    assert!(detail.parents.is_empty());
    let diff = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid,
            path: "f".to_string(),
            old_path: None,
            parent_index: None,
            force_large: false,
            context_lines: None,
            ignore_whitespace: None,
        },
        None,
    )
    .await
    .unwrap();
    assert!(diff.base_oid.is_none());
    assert_eq!(diff.diff.additions, 1);
    assert_eq!(diff.diff.deletions, 0);
}

#[tokio::test]
async fn historical_diff_respects_context_lines_and_ignore_whitespace() {
    let fx = Fixture::new();
    let lines: Vec<String> = (1..=20).map(|i| format!("row {i}")).collect();
    fx.write("f.txt", format!("{}\n", lines.join("\n")).as_bytes());
    fx.commit_all("base");
    let mut edited = lines;
    edited[1] = "row   2".to_string();
    edited[14] = "row 15 edited".to_string();
    fx.write("f.txt", format!("{}\n", edited.join("\n")).as_bytes());
    fx.commit_all("edit");
    let oid = fx.head();

    let normal = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid: oid.clone(),
            path: "f.txt".into(),
            old_path: None,
            parent_index: None,
            force_large: false,
            context_lines: Some(1),
            ignore_whitespace: Some(false),
        },
        None,
    )
    .await
    .unwrap();
    assert!(!normal.diff.ignore_whitespace);
    assert_eq!(normal.diff.hunks.len(), 2);

    let ws_ignored = get_historical_file_diff(
        &fx.runner,
        &fx.handle,
        fx.path(),
        &HistoricalFileDiffRequest {
            oid,
            path: "f.txt".into(),
            old_path: None,
            parent_index: None,
            force_large: false,
            context_lines: Some(5),
            ignore_whitespace: Some(true),
        },
        None,
    )
    .await
    .unwrap();
    assert!(ws_ignored.diff.ignore_whitespace);
    assert!(ws_ignored.diff.patch_id.is_none());
    assert_eq!(ws_ignored.diff.hunks.len(), 1);
    assert!(ws_ignored.diff.hunks[0].lines.len() > normal.diff.hunks[1].lines.len());
}
