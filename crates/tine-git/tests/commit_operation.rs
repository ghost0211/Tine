use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::Arc;

use tempfile::TempDir;
use tine_git::cli::status::get_status;
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::commit_operation::{
    CommitOperationBlockerCode, CommitOperationKind, CommitOperationOutcomeKind,
    CommitOperationPreview, CommitOperationPreviewRequest, CommitOperationRequest,
    CommitOperationResult, execute_commit_operation, preview_commit_operation,
};
use tine_git::conflict::{
    SaveConflictRequest, get_conflict_file, get_conflict_merge_document, save_conflict_result,
};
use tine_git::error::{GitError, Result as GitResult};
use tine_git::read::GixRepoHandle;
use tine_git::rebase::{
    OperationAction, OperationPauseReason, RepoOperationKind, RepoOperationState,
    apply_operation_action, inspect_repo_operation,
};

fn git_run(dir: &Path, args: &[&str], envs: &[(&str, &str)]) -> Output {
    let mut cmd = Command::new("git");
    cmd.current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_AUTHOR_NAME", "Tine Tester")
        .env("GIT_AUTHOR_EMAIL", "tester@tine.dev")
        .env("GIT_COMMITTER_NAME", "Tine Tester")
        .env("GIT_COMMITTER_EMAIL", "tester@tine.dev");
    for (key, value) in envs {
        cmd.env(key, value);
    }
    cmd.output().expect("spawn git")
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

fn git_env_ok(dir: &Path, args: &[&str], envs: &[(&str, &str)]) -> String {
    let out = git_run(dir, args, envs);
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn git_bytes(dir: &Path, args: &[&str]) -> Vec<u8> {
    let out = git_run(dir, args, &[]);
    assert!(out.status.success(), "git {args:?} failed");
    out.stdout
}

struct Fixture {
    dir: TempDir,
    runner: GitCommandRunner,
    log: Arc<CommandLogStore>,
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
        fs::create_dir_all(p.join(".git/info")).unwrap();
        fs::write(p.join(".git/info/attributes"), "* -text\n").unwrap();
        let handle = GixRepoHandle::discover(p).unwrap();
        let log = Arc::new(CommandLogStore::new());
        let runner = GitCommandRunner::new("git".into(), Arc::clone(&log));
        Self {
            dir,
            runner,
            log,
            handle,
        }
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }

    fn git_dir(&self) -> PathBuf {
        fs::canonicalize(self.handle.git_dir())
            .unwrap_or_else(|_| self.handle.git_dir().to_path_buf())
    }

    fn git(&self, args: &[&str]) -> String {
        git_ok(self.path(), args)
    }

    fn write(&self, path: &str, content: &str) {
        let file = self.path().join(path);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(file, content).unwrap();
    }

    fn write_bytes(&self, path: &str, content: &[u8]) {
        let file = self.path().join(path);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(file, content).unwrap();
    }

    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.path().join(path)).unwrap()
    }

    fn head(&self) -> String {
        self.git(&["rev-parse", "HEAD"]).trim().to_string()
    }

    fn branch(&self) -> String {
        self.git(&["branch", "--show-current"]).trim().to_string()
    }

    fn count(&self) -> usize {
        self.git(&["rev-list", "--count", "HEAD"])
            .trim()
            .parse()
            .unwrap()
    }

    fn status(&self) -> String {
        self.git(&["status", "--porcelain"])
    }

    fn unmerged(&self) -> String {
        self.git(&["ls-files", "-u"])
    }

    fn commit_all(&self, message: &str) {
        self.git(&["add", "--", "."]);
        self.git(&["commit", "-q", "-m", message]);
    }

    async fn preview_for(
        &self,
        kind: CommitOperationKind,
        oid: &str,
    ) -> GitResult<CommitOperationPreview> {
        self.preview_with_session(kind, oid, false).await
    }

    async fn preview_with_session(
        &self,
        kind: CommitOperationKind,
        oid: &str,
        session_active: bool,
    ) -> GitResult<CommitOperationPreview> {
        preview_commit_operation(
            &self.runner,
            &self.handle,
            Some(self.path()),
            &self.git_dir(),
            &CommitOperationPreviewRequest {
                mainline_parent: None,
                kind,
                source_oid: oid.to_string(),
            },
            session_active,
        )
        .await
    }

    fn request(
        &self,
        preview: &CommitOperationPreview,
        mainline_parent: Option<u32>,
        record_source: bool,
    ) -> CommitOperationRequest {
        CommitOperationRequest {
            kind: preview.kind,
            source_oid: preview.source_oid.clone(),
            mainline_parent,
            record_source,
            expected_repo_identity: preview.repo_identity.clone(),
            expected_head_oid: preview.target_head_oid.clone().unwrap_or_default(),
            expected_branch: preview.target_branch.clone().unwrap_or_default(),
        }
    }

    async fn execute(&self, request: CommitOperationRequest) -> GitResult<CommitOperationResult> {
        self.execute_with_session(request, false).await
    }

    async fn execute_with_session(
        &self,
        request: CommitOperationRequest,
        session_active: bool,
    ) -> GitResult<CommitOperationResult> {
        execute_commit_operation(
            &self.runner,
            &self.handle,
            self.path(),
            &self.git_dir(),
            &request,
            session_active,
        )
        .await
    }

    async fn inspect(&self) -> GitResult<Option<RepoOperationState>> {
        inspect_repo_operation(
            &self.runner,
            self.path(),
            &self.git_dir(),
            Some(&self.handle),
        )
        .await
    }
}

fn init_conflict_fixture() -> (Fixture, String) {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "side"]);
    f.write("f.txt", "theirs\n");
    f.commit_all("side change");
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    f.write("f.txt", "ours\n");
    f.commit_all("main change");
    (f, source)
}

fn blocker_codes(preview: &CommitOperationPreview) -> Vec<CommitOperationBlockerCode> {
    preview.blockers.iter().map(|b| b.code).collect()
}

async fn resolve_conflict(
    f: &Fixture,
    path: &str,
    content: &str,
) -> tine_git::conflict::SaveConflictResult {
    let file = get_conflict_file(&f.runner, &f.handle, f.path(), &f.git_dir(), path)
        .await
        .unwrap();
    let doc = get_conflict_merge_document(&f.runner, &f.handle, f.path(), &f.git_dir(), path, true)
        .await
        .unwrap();
    assert_eq!(
        doc.file.snapshot.snapshot_id, file.snapshot.snapshot_id,
        "conflict document snapshot should match conflict file"
    );
    save_conflict_result(
        &f.runner,
        &f.handle,
        f.path(),
        &f.git_dir(),
        &SaveConflictRequest {
            path: path.to_string(),
            snapshot_id: file.snapshot.snapshot_id,
            content: content.to_string(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn cherry_pick_preserves_author_message_and_source_branch() {
    let f = Fixture::new();
    f.write("base.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "feature"]);
    f.write("feature.txt", "hello\n");
    f.git(&["add", "--", "."]);
    git_env_ok(
        f.path(),
        &["commit", "-q", "-m", "feat: add greeting\n\nbody line"],
        &[
            ("GIT_AUTHOR_NAME", "Alice Author"),
            ("GIT_AUTHOR_EMAIL", "alice@example.com"),
        ],
    );
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    f.write("main.txt", "main\n");
    f.commit_all("main base");
    let before_count = f.count();
    let before_head = f.head();
    let before_status = f.status();

    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert_eq!(preview.source_oid, source);
    assert_eq!(preview.source_short_oid, source[..7]);
    assert_eq!(preview.source_subject, "feat: add greeting");
    assert_eq!(preview.source_author_name, "Alice Author");
    assert_eq!(preview.source_author_email, "alice@example.com");
    assert_eq!(preview.target_branch.as_deref(), Some("main"));
    assert_eq!(
        preview.target_head_oid.as_deref(),
        Some(before_head.as_str())
    );
    assert!(!preview.is_merge);
    assert!(!preview.is_root);
    assert!(!preview.requires_mainline_parent);
    assert_eq!(preview.parents.len(), 1);
    assert_eq!(preview.changed_files.len(), 1);
    assert_eq!(preview.changed_files[0].path, "feature.txt");
    assert_eq!(preview.additions, 1);
    assert_eq!(preview.deletions, 0);
    assert!(preview.blockers.is_empty());
    assert!(preview.can_execute);
    assert!(preview.supports_record_source);
    // Preview is strictly read-only.
    assert_eq!(f.head(), before_head);
    assert_eq!(f.status(), before_status);
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());

    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::Completed);
    assert_eq!(result.kind, CommitOperationKind::CherryPick);
    assert_eq!(result.conflict_count, 0);
    assert!(result.operation.is_none());
    let new_head = result.new_commit_oid.clone().unwrap();
    assert_eq!(new_head, f.head());
    assert_ne!(new_head, source);
    assert_eq!(f.count(), before_count + 1);
    assert_eq!(f.read("feature.txt"), "hello\n");
    assert_eq!(f.status(), "");
    assert_eq!(f.branch(), "main");
    assert_eq!(
        f.git(&["rev-parse", "feature"]).trim(),
        source,
        "source branch must not move"
    );
    assert_eq!(
        f.git(&["log", "-1", "--format=%an <%ae>"]).trim(),
        "Alice Author <alice@example.com>"
    );
    let body = f.git(&["log", "-1", "--format=%B"]);
    assert_eq!(body.trim_end(), "feat: add greeting\n\nbody line");
    assert!(!body.contains("cherry picked from commit"));
    assert_eq!(f.git(&["log", "-1", "--format=%P"]).trim(), before_head);
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    assert!(f.log.list().iter().any(|entry| {
        entry.command.contains("cherry-pick") && entry.command.contains(&source) && entry.succeeded
    }));
}

#[tokio::test]
async fn cherry_pick_from_tag_and_remote_ref_records_x_source() {
    let f = Fixture::new();
    f.write("base.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "topic"]);
    f.write("topic.txt", "topic\n");
    f.commit_all("topic work");
    let source = f.head();
    f.git(&["tag", "v-topic", &source]);
    f.git(&["update-ref", "refs/remotes/origin/topic", &source]);
    f.git(&["checkout", "-q", "main"]);
    let main_before = f.head();

    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert!(preview.blockers.is_empty());
    let result = f.execute(f.request(&preview, None, true)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::Completed);
    let body = f.git(&["log", "-1", "--format=%B"]);
    assert!(
        body.contains(&format!("(cherry picked from commit {source})")),
        "record source missing: {body}"
    );
    assert_eq!(f.git(&["rev-parse", "main"]).trim(), f.head());
    assert_eq!(f.git(&["rev-parse", "main~1"]).trim(), main_before);
    assert_eq!(f.git(&["rev-parse", "topic"]).trim(), source);
    assert_eq!(f.git(&["rev-parse", "refs/tags/v-topic"]).trim(), source);
    assert_eq!(
        f.git(&["rev-parse", "refs/remotes/origin/topic"]).trim(),
        source
    );
}

#[tokio::test]
async fn revert_creates_reverse_commit_and_preserves_history() {
    let f = Fixture::new();
    f.write("f.txt", "line1\nline2\n");
    f.commit_all("base");
    f.write("f.txt", "line1\nchanged\n");
    f.commit_all("update line2");
    let target = f.head();
    let before_count = f.count();

    let preview = f
        .preview_for(CommitOperationKind::Revert, &target)
        .await
        .unwrap();
    assert_eq!(preview.kind, CommitOperationKind::Revert);
    assert!(preview.blockers.is_empty());
    assert!(!preview.supports_record_source);
    assert_eq!(preview.changed_files.len(), 1);
    assert_eq!(preview.additions, 1);
    assert_eq!(preview.deletions, 1);

    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::Completed);
    let new_head = result.new_commit_oid.clone().unwrap();
    assert_eq!(new_head, f.head());
    assert_eq!(f.count(), before_count + 1);
    assert_eq!(f.read("f.txt"), "line1\nline2\n");
    assert_eq!(f.status(), "");
    assert_eq!(f.git(&["rev-parse", "HEAD^"]).trim(), target);
    assert_eq!(
        f.git(&["cat-file", "-t", &target]).trim(),
        "commit",
        "original commit must remain in history"
    );
    let subject = f.git(&["log", "-1", "--format=%s"]);
    assert_eq!(subject.trim(), "Revert \"update line2\"");
    let body = f.git(&["log", "-1", "--format=%B"]);
    assert!(
        body.contains(&format!("This reverts commit {target}.")),
        "unexpected revert message: {body}"
    );
}

#[tokio::test]
async fn merge_commit_cherry_pick_and_revert_require_valid_mainline() {
    let f = Fixture::new();
    f.write("base.txt", "base\n");
    f.commit_all("base");
    let base = f.head();
    f.git(&["checkout", "-qb", "feat"]);
    f.write("feat.txt", "feat\n");
    f.commit_all("feat work");
    let feat_oid = f.head();
    f.git(&["checkout", "-q", "main"]);
    f.write("main.txt", "main\n");
    f.commit_all("main work");
    let parent1 = f.head();
    f.git(&["branch", "main-parent", &parent1]);
    f.git(&["merge", "--no-ff", "feat", "-m", "Merge feat into main"]);
    let merge_oid = f.head();

    f.git(&["checkout", "-qb", "target", &base]);
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &merge_oid)
        .await
        .unwrap();
    assert!(preview.is_merge);
    assert!(preview.requires_mainline_parent);
    assert_eq!(preview.parents.len(), 2);
    assert_eq!(preview.parents[0].number, 1);
    assert_eq!(preview.parents[0].oid, parent1);
    assert_eq!(preview.parents[0].short_oid, parent1[..7]);
    assert_eq!(preview.parents[0].subject, "main work");
    assert!(
        preview.parents[0]
            .refs
            .iter()
            .any(|r| r.name == "main-parent")
    );
    assert_eq!(preview.parents[1].number, 2);
    assert_eq!(preview.parents[1].oid, feat_oid);
    assert!(preview.parents[1].refs.iter().any(|r| r.name == "feat"));
    assert!(
        preview
            .blockers
            .iter()
            .any(|b| b.code == CommitOperationBlockerCode::MainlineRequired)
    );
    assert!(!preview.can_execute);

    let err = f
        .execute(f.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(matches!(err, GitError::InvalidInput { ref message } if message.contains("mainline")));
    for invalid in [Some(0), Some(3), Some(99)] {
        let err = f
            .execute(f.request(&preview, invalid, false))
            .await
            .unwrap_err();
        assert!(
            matches!(err, GitError::InvalidInput { ref message } if message.contains("between 1 and 2")),
            "unexpected error for {invalid:?}: {err}"
        );
    }
    assert_eq!(f.head(), base, "rejected attempts must not move HEAD");
    assert_eq!(f.status(), "");

    // Mainline is rejected for a non-merge commit.
    let regular_preview = f
        .preview_for(CommitOperationKind::CherryPick, &parent1)
        .await
        .unwrap();
    assert!(!regular_preview.requires_mainline_parent);
    assert!(
        !regular_preview
            .blockers
            .iter()
            .any(|b| b.code == CommitOperationBlockerCode::MainlineRequired)
    );
    let err = f
        .execute(f.request(&regular_preview, Some(1), false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("only valid for merge"))
    );

    // Picking with -m 1 applies changes relative to the first parent.
    let result = f
        .execute(f.request(&preview, Some(1), false))
        .await
        .unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::Completed);
    assert_eq!(f.read("feat.txt"), "feat\n");
    assert!(!f.path().join("main.txt").exists());
    assert_eq!(
        f.git(&["log", "-1", "--format=%s"]).trim(),
        "Merge feat into main"
    );
    assert_eq!(
        f.git(&["rev-list", "--parents", "-n", "1", "HEAD"])
            .split_whitespace()
            .count(),
        2
    );

    // Picking with -m 2 applies changes relative to the second parent.
    f.git(&["checkout", "-qb", "target2", &base]);
    let preview2 = f
        .preview_for(CommitOperationKind::CherryPick, &merge_oid)
        .await
        .unwrap();
    let result2 = f
        .execute(f.request(&preview2, Some(2), false))
        .await
        .unwrap();
    assert_eq!(result2.outcome, CommitOperationOutcomeKind::Completed);
    assert_eq!(f.read("main.txt"), "main\n");
    assert!(!f.path().join("feat.txt").exists());

    // Revert the merge commit on main; missing mainline must be rejected first.
    f.git(&["checkout", "-q", "main"]);
    let revert_preview = f
        .preview_for(CommitOperationKind::Revert, &merge_oid)
        .await
        .unwrap();
    assert!(revert_preview.is_merge);
    assert!(revert_preview.requires_mainline_parent);
    assert!(
        revert_preview
            .blockers
            .iter()
            .any(|b| b.code == CommitOperationBlockerCode::MainlineRequired)
    );
    let err = f
        .execute(f.request(&revert_preview, None, false))
        .await
        .unwrap_err();
    assert!(matches!(err, GitError::InvalidInput { ref message } if message.contains("mainline")));
    assert_eq!(f.head(), merge_oid);
    assert_eq!(f.read("feat.txt"), "feat\n");

    let revert_result = f
        .execute(f.request(&revert_preview, Some(1), false))
        .await
        .unwrap();
    assert_eq!(revert_result.outcome, CommitOperationOutcomeKind::Completed);
    assert!(!f.path().join("feat.txt").exists());
    assert_eq!(f.read("main.txt"), "main\n");
    assert_eq!(f.git(&["rev-parse", "HEAD^"]).trim(), merge_oid);
    assert_eq!(
        f.git(&["log", "-1", "--format=%s"]).trim(),
        "Revert \"Merge feat into main\""
    );
    assert_eq!(f.status(), "");
}

#[tokio::test]
async fn root_commit_cherry_pick_and_revert_do_not_require_mainline() {
    let f = Fixture::new();
    f.write("root.txt", "root\n");
    f.commit_all("root commit");
    let root = f.head();
    let root_preview = f
        .preview_for(CommitOperationKind::CherryPick, &root)
        .await
        .unwrap();
    assert!(root_preview.is_root);
    assert!(!root_preview.is_merge);
    assert!(!root_preview.requires_mainline_parent);
    assert!(root_preview.parents.is_empty());
    assert!(
        !root_preview
            .blockers
            .iter()
            .any(|b| b.code == CommitOperationBlockerCode::MainlineRequired)
    );

    f.git(&["checkout", "--orphan", "other"]);
    f.git(&["rm", "-rf", "--ignore-unmatch", "."]);
    f.write("other.txt", "other\n");
    f.commit_all("other base");
    let other_base = f.head();
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &root)
        .await
        .unwrap();
    assert!(preview.is_root);
    assert!(preview.parents.is_empty());
    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::Completed);
    assert_eq!(f.read("root.txt"), "root\n");
    assert_eq!(f.read("other.txt"), "other\n");
    assert_eq!(f.git(&["rev-parse", "HEAD^"]).trim(), other_base);

    f.git(&["checkout", "-q", "main"]);
    let revert_preview = f
        .preview_for(CommitOperationKind::Revert, &root)
        .await
        .unwrap();
    assert!(revert_preview.is_root);
    assert!(revert_preview.parents.is_empty());
    assert!(!revert_preview.requires_mainline_parent);
    let revert_result = f
        .execute(f.request(&revert_preview, None, false))
        .await
        .unwrap();
    assert_eq!(revert_result.outcome, CommitOperationOutcomeKind::Completed);
    assert!(!f.path().join("root.txt").exists());
    assert_eq!(f.git(&["rev-parse", "HEAD^"]).trim(), root);
    assert_eq!(
        f.git(&["log", "-1", "--format=%s"]).trim(),
        "Revert \"root commit\""
    );
}

#[tokio::test]
async fn rejects_invalid_oids_and_operation_parameters() {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    let head = f.head();
    let blob = f.git(&["rev-parse", "HEAD:f.txt"]).trim().to_string();
    let tree = f.git(&["rev-parse", "HEAD^{tree}"]).trim().to_string();
    let valid_preview = f
        .preview_for(CommitOperationKind::CherryPick, &head)
        .await
        .unwrap();

    let invalid_oids = [
        "HEAD".to_string(),
        "main".to_string(),
        "abc1234".to_string(),
        "a".repeat(39),
        "a".repeat(41),
        "z".repeat(40),
        "0123456789abcdef0123456789abcdef01234567".to_string(),
        blob.clone(),
        tree.clone(),
        format!("{head} --no-edit"),
    ];
    for oid in &invalid_oids {
        let err = f
            .preview_for(CommitOperationKind::CherryPick, oid)
            .await
            .unwrap_err();
        assert!(
            matches!(err, GitError::InvalidInput { .. }),
            "preview accepted invalid oid {oid:?}: {err}"
        );
        let mut request = f.request(&valid_preview, None, false);
        request.source_oid = oid.clone();
        let err = f.execute(request).await.unwrap_err();
        assert!(
            matches!(err, GitError::InvalidInput { .. }),
            "execute accepted invalid oid {oid:?}: {err}"
        );
    }

    // Mainline on a non-merge commit is rejected.
    let err = f
        .execute(f.request(&valid_preview, Some(1), false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("only valid for merge"))
    );

    // -x is a cherry-pick-only option.
    let revert_preview = f
        .preview_for(CommitOperationKind::Revert, &head)
        .await
        .unwrap();
    let mut request = f.request(&revert_preview, None, true);
    request.record_source = true;
    let err = f.execute(request).await.unwrap_err();
    assert!(matches!(err, GitError::InvalidInput { ref message } if message.contains("-x")));

    assert_eq!(f.head(), head);
    assert_eq!(f.status(), "");
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    assert!(!f.git_dir().join("REVERT_HEAD").exists());
}

#[tokio::test]
async fn dirty_worktree_kinds_are_blocked_without_losing_data() {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "side"]);
    f.write("side.txt", "side\n");
    f.commit_all("side change");
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    let head = f.head();
    let count = f.count();

    // Staged changes.
    f.write("staged.txt", "staged content\n");
    f.git(&["add", "--", "staged.txt"]);
    let status_before = f.status();
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::StagedChanges));
    assert!(!preview.can_execute);
    let err = f
        .execute(f.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::StaleSnapshot { ref message } if message.contains("staged changes"))
    );
    assert_eq!(f.head(), head);
    assert_eq!(f.count(), count);
    assert_eq!(f.read("staged.txt"), "staged content\n");
    assert_eq!(f.status(), status_before);
    assert_eq!(f.unmerged(), "");
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());

    f.git(&["reset", "--hard", "HEAD"]);

    // Unstaged changes.
    f.write("f.txt", "unstaged edit\n");
    let status_before = f.status();
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::UnstagedChanges));
    let err = f
        .execute(f.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::StaleSnapshot { ref message } if message.contains("unstaged changes"))
    );
    assert_eq!(f.read("f.txt"), "unstaged edit\n");
    assert_eq!(f.status(), status_before);
    assert_eq!(f.head(), head);
    assert_eq!(f.count(), count);

    f.git(&["reset", "--hard", "HEAD"]);

    // Untracked files.
    f.write("untracked note.txt", "keep me\n");
    let status_before = f.status();
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::UntrackedFiles));
    let err = f
        .execute(f.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::StaleSnapshot { ref message } if message.contains("untracked files"))
    );
    assert_eq!(f.read("untracked note.txt"), "keep me\n");
    assert_eq!(f.status(), status_before);
    assert_eq!(f.head(), head);
    assert_eq!(f.count(), count);
    assert_eq!(f.unmerged(), "");
}

#[tokio::test]
async fn detached_unborn_and_bare_repositories_are_blocked() {
    // Detached HEAD.
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    let head = f.head();
    f.git(&["checkout", "-q", "--detach", &head]);
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &head)
        .await
        .unwrap();
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::DetachedHead));
    assert!(!preview.can_execute);
    let request = CommitOperationRequest {
        kind: CommitOperationKind::CherryPick,
        source_oid: head.clone(),
        mainline_parent: None,
        record_source: false,
        expected_repo_identity: preview.repo_identity.clone(),
        expected_head_oid: head.clone(),
        expected_branch: "main".into(),
    };
    let err = f.execute(request).await.unwrap_err();
    assert!(matches!(err, GitError::InvalidInput { ref message } if message.contains("Detached")));
    assert_eq!(f.head(), head);
    assert_eq!(f.status(), "");

    // Unborn HEAD while another branch has commits.
    let u = Fixture::new();
    u.write("f.txt", "base\n");
    u.commit_all("base");
    let source = u.head();
    u.git(&["checkout", "--orphan", "fresh"]);
    u.git(&["rm", "-rf", "--ignore-unmatch", "."]);
    let preview = u
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::UnbornHead));
    assert!(!preview.can_execute);
    let request = CommitOperationRequest {
        kind: CommitOperationKind::CherryPick,
        source_oid: source.clone(),
        mainline_parent: None,
        record_source: false,
        expected_repo_identity: preview.repo_identity.clone(),
        expected_head_oid: String::new(),
        expected_branch: "fresh".into(),
    };
    let err = u.execute(request).await.unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("no commits"))
    );
    assert!(!u.path().join("f.txt").exists());
    assert_eq!(u.status(), "");

    // Bare repository.
    let b = Fixture::new();
    b.write("f.txt", "base\n");
    b.commit_all("base");
    let source = b.head();
    let parent = tempfile::tempdir().unwrap();
    let bare_path = parent.path().join("repo.git");
    git_ok(
        parent.path(),
        &[
            "clone",
            "--bare",
            b.path().to_str().unwrap(),
            bare_path.to_str().unwrap(),
        ],
    );
    let handle = GixRepoHandle::discover(&bare_path).unwrap();
    assert!(handle.workdir().is_none());
    let log = Arc::new(CommandLogStore::new());
    let runner = GitCommandRunner::new("git".into(), Arc::clone(&log));
    let git_dir = fs::canonicalize(handle.git_dir()).unwrap();
    let preview = preview_commit_operation(
        &runner,
        &handle,
        None,
        &git_dir,
        &CommitOperationPreviewRequest {
            mainline_parent: None,
            kind: CommitOperationKind::CherryPick,
            source_oid: source.clone(),
        },
        false,
    )
    .await
    .unwrap();
    assert!(preview.is_bare);
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::BareRepository));
    assert!(!preview.can_execute);
    let request = CommitOperationRequest {
        kind: CommitOperationKind::CherryPick,
        source_oid: source,
        mainline_parent: None,
        record_source: false,
        expected_repo_identity: preview.repo_identity.clone(),
        expected_head_oid: preview.target_head_oid.clone().unwrap_or_default(),
        expected_branch: preview.target_branch.clone().unwrap_or_default(),
    };
    let err = execute_commit_operation(&runner, &handle, &bare_path, &git_dir, &request, false)
        .await
        .unwrap_err();
    assert!(matches!(err, GitError::InvalidInput { ref message } if message.contains("Bare")));
}

#[tokio::test]
async fn existing_operations_and_active_sessions_are_blocked() {
    let (f, source) = init_conflict_fixture();
    let merge_side = f.git(&["rev-parse", "side"]).trim().to_string();
    let out = git_run(f.path(), &["merge", "side"], &[]);
    assert!(!out.status.success());
    let conflict_before = fs::read(f.path().join("f.txt")).unwrap();
    assert!(conflict_before.windows(7).any(|w| w == b"<<<<<<<"));
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::OperationInProgress));
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::UnresolvedConflicts));
    assert!(!preview.can_execute);
    let err = f
        .execute(f.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::StaleSnapshot { ref message } if message.contains("operation state"))
    );
    assert_eq!(fs::read(f.path().join("f.txt")).unwrap(), conflict_before);
    assert!(f.git_dir().join("MERGE_HEAD").is_file());
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    let _ = merge_side;

    // External cherry-pick already paused in conflict.
    let (c, source2) = init_conflict_fixture();
    let out = git_run(c.path(), &["cherry-pick", &source2], &[]);
    assert!(!out.status.success());
    let preview = c
        .preview_for(CommitOperationKind::Revert, &source2)
        .await
        .unwrap();
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::OperationInProgress));
    let conflict_before = fs::read(c.path().join("f.txt")).unwrap();
    let request = CommitOperationRequest {
        kind: CommitOperationKind::Revert,
        source_oid: source2.clone(),
        mainline_parent: None,
        record_source: false,
        expected_repo_identity: preview.repo_identity.clone(),
        expected_head_oid: preview.target_head_oid.clone().unwrap_or_default(),
        expected_branch: preview.target_branch.clone().unwrap_or_default(),
    };
    let err = c.execute(request).await.unwrap_err();
    assert!(matches!(err, GitError::StaleSnapshot { .. }));
    assert_eq!(fs::read(c.path().join("f.txt")).unwrap(), conflict_before);
    assert!(c.git_dir().join("CHERRY_PICK_HEAD").is_file());

    // Active in-app rebase editor session is reported as a blocker.
    let clean = Fixture::new();
    clean.write("f.txt", "base\n");
    clean.commit_all("base");
    let head = clean.head();
    let preview = clean
        .preview_with_session(CommitOperationKind::Revert, &head, true)
        .await
        .unwrap();
    assert!(blocker_codes(&preview).contains(&CommitOperationBlockerCode::ActiveSession));
    assert!(!preview.can_execute);
    let err = clean
        .execute_with_session(clean.request(&preview, None, false), true)
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("rebase editor"))
    );
    assert_eq!(clean.head(), head);
    assert_eq!(clean.status(), "");
}

#[tokio::test]
async fn stale_preview_rejects_head_branch_and_repository_changes() {
    // HEAD changes after preview.
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "side"]);
    f.write("side.txt", "side\n");
    f.commit_all("side change");
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    f.write("new.txt", "new\n");
    f.commit_all("main moved");
    let moved_head = f.head();
    let err = f
        .execute(f.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::StaleSnapshot { ref message } if message.contains("HEAD changed"))
    );
    assert_eq!(f.head(), moved_head);
    assert!(!f.path().join("side.txt").exists());
    assert_eq!(f.status(), "");
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());

    // Branch switch to another branch pointing at the same HEAD.
    let b = Fixture::new();
    b.write("f.txt", "base\n");
    b.commit_all("base");
    b.git(&["checkout", "-qb", "side"]);
    b.write("side.txt", "side\n");
    b.commit_all("side change");
    let source = b.head();
    b.git(&["checkout", "-q", "main"]);
    let head = b.head();
    b.git(&["branch", "alias"]);
    let preview = b
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    b.git(&["checkout", "-q", "alias"]);
    assert_eq!(b.head(), head);
    let err = b
        .execute(b.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::StaleSnapshot { ref message } if message.contains("branch changed"))
    );
    assert_eq!(b.branch(), "alias");
    assert_eq!(b.head(), head);
    assert!(!b.path().join("side.txt").exists());
    assert_eq!(b.status(), "");

    // Repository identity mismatch (old preview sent to another repository).
    let other = Fixture::new();
    other.write("f.txt", "base\n");
    other.commit_all("base");
    let other_head = other.head();
    let mut request = f.request(&preview, None, false);
    request.expected_repo_identity = preview.repo_identity.clone();
    let err = other.execute(request).await.unwrap_err();
    assert!(
        matches!(err, GitError::StaleSnapshot { ref message } if message.contains("repository changed"))
    );
    assert_eq!(other.head(), other_head);
    assert_eq!(other.status(), "");
}

#[tokio::test]
async fn duplicate_cherry_pick_is_empty_and_supports_skip_and_abort() {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "side"]);
    f.write("side.txt", "side\n");
    f.commit_all("side change");
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    let first = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(first.outcome, CommitOperationOutcomeKind::Completed);
    let head_after_first = f.head();
    let count_after_first = f.count();

    let preview2 = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert!(preview2.blockers.is_empty());
    let duplicate = f.execute(f.request(&preview2, None, false)).await.unwrap();
    assert_eq!(duplicate.outcome, CommitOperationOutcomeKind::Empty);
    assert_eq!(duplicate.conflict_count, 0);
    assert_eq!(
        duplicate.head_oid.as_deref(),
        Some(head_after_first.as_str())
    );
    assert_eq!(f.head(), head_after_first);
    assert_eq!(f.count(), count_after_first);
    assert_eq!(f.status(), "");
    assert_eq!(f.unmerged(), "");
    let operation = duplicate.operation.clone().unwrap();
    assert_eq!(operation.kind, RepoOperationKind::CherryPick);
    assert_eq!(operation.pause_reason, Some(OperationPauseReason::Empty));
    assert!(!operation.can_continue);
    assert!(operation.can_skip);
    assert!(operation.can_abort);
    assert!(f.git_dir().join("CHERRY_PICK_HEAD").is_file());
    assert_eq!(
        f.inspect().await.unwrap().unwrap().pause_reason,
        Some(OperationPauseReason::Empty)
    );

    // Continue refuses to create an empty commit.
    let err = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("no changes"))
    );
    assert_eq!(f.head(), head_after_first);

    let after_skip = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Skip,
    )
    .await
    .unwrap();
    assert!(after_skip.is_none());
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    assert_eq!(f.head(), head_after_first);
    assert_eq!(f.count(), count_after_first);
    assert_eq!(f.status(), "");
    assert!(f.inspect().await.unwrap().is_none());

    // Same duplicate scenario followed by Abort.
    let duplicate2 = f.execute(f.request(&preview2, None, false)).await.unwrap();
    assert_eq!(duplicate2.outcome, CommitOperationOutcomeKind::Empty);
    assert!(f.git_dir().join("CHERRY_PICK_HEAD").is_file());
    let after_abort = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Abort,
    )
    .await
    .unwrap();
    assert!(after_abort.is_none());
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    assert_eq!(f.head(), head_after_first);
    assert_eq!(f.count(), count_after_first);
    assert_eq!(f.status(), "");
}

#[tokio::test]
async fn empty_source_cherry_pick_and_empty_revert_report_empty_without_mutation() {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.git(&["commit", "--allow-empty", "-qm", "empty commit"]);
    let empty_commit = f.head();
    let head = f.head();
    let count = f.count();

    // Cherry-pick of an empty commit leaves CHERRY_PICK_HEAD paused.
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &empty_commit)
        .await
        .unwrap();
    assert_eq!(preview.changed_files.len(), 0);
    assert_eq!(preview.additions, 0);
    assert!(preview.blockers.is_empty());
    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::Empty);
    assert_eq!(f.head(), head);
    assert_eq!(f.count(), count);
    assert_eq!(f.status(), "");
    let op = result.operation.unwrap();
    assert_eq!(op.pause_reason, Some(OperationPauseReason::Empty));
    assert!(!op.can_continue);
    assert!(op.can_skip);
    assert!(f.git_dir().join("CHERRY_PICK_HEAD").is_file());
    apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Abort,
    )
    .await
    .unwrap();
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());

    // Revert of an empty commit leaves no operation metadata.
    let revert_preview = f
        .preview_for(CommitOperationKind::Revert, &empty_commit)
        .await
        .unwrap();
    let revert_result = f
        .execute(f.request(&revert_preview, None, false))
        .await
        .unwrap();
    assert_eq!(revert_result.outcome, CommitOperationOutcomeKind::Empty);
    assert!(revert_result.operation.is_none());
    assert_eq!(f.head(), head);
    assert_eq!(f.count(), count);
    assert_eq!(f.status(), "");
    assert!(f.inspect().await.unwrap().is_none());
    assert!(!f.git_dir().join("REVERT_HEAD").exists());
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    let err = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("No Git operation"))
    );
}

#[tokio::test]
async fn cherry_pick_conflict_resolves_with_merge_editor_and_continues() {
    let (f, source) = init_conflict_fixture();
    let head_before = f.head();
    let count_before = f.count();
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
    assert_eq!(result.conflict_count, 1);
    assert_eq!(result.head_oid.as_deref(), Some(head_before.as_str()));
    assert!(result.new_commit_oid.is_none());
    assert_eq!(f.head(), head_before);
    assert_eq!(f.count(), count_before);
    assert!(!f.unmerged().is_empty());
    assert!(f.git_dir().join("CHERRY_PICK_HEAD").is_file());
    let operation = result.operation.clone().unwrap();
    assert_eq!(operation.kind, RepoOperationKind::CherryPick);
    assert_eq!(operation.pause_reason, Some(OperationPauseReason::Conflict));
    assert_eq!(operation.conflict_count, 1);
    assert!(operation.can_continue);
    assert!(operation.can_skip);
    assert!(operation.can_abort);
    assert_eq!(operation.stopped_oid.as_deref(), Some(source.as_str()));

    let file = get_conflict_file(&f.runner, &f.handle, f.path(), &f.git_dir(), "f.txt")
        .await
        .unwrap();
    assert_eq!(
        file.sources.operation_kind,
        Some(RepoOperationKind::CherryPick)
    );
    let doc =
        get_conflict_merge_document(&f.runner, &f.handle, f.path(), &f.git_dir(), "f.txt", true)
            .await
            .unwrap();
    assert_eq!(doc.blocks.len(), 1);
    // Saving without marking resolved preserves the draft while keeping the conflict.
    let draft = save_conflict_result(
        &f.runner,
        &f.handle,
        f.path(),
        &f.git_dir(),
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id.clone(),
            content: "draft resolution\n".into(),
            mark_resolved: false,
            confirm_unresolved: true,
        },
    )
    .await
    .unwrap();
    assert!(draft.saved);
    assert!(!draft.resolved);
    assert_eq!(f.read("f.txt"), "draft resolution\n");
    assert!(!f.unmerged().is_empty());
    let still_conflicted = get_status(&f.runner, f.path()).await.unwrap();
    assert_eq!(still_conflicted.conflicted.len(), 1);
    let err = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("Resolve all conflicts"))
    );

    let saved = save_conflict_result(
        &f.runner,
        &f.handle,
        f.path(),
        &f.git_dir(),
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: draft.snapshot.snapshot_id,
            content: "resolved by merge editor\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert_eq!(f.unmerged(), "");
    assert_eq!(f.read("f.txt"), "resolved by merge editor\n");
    let paused = f.inspect().await.unwrap().unwrap();
    assert_eq!(paused.pause_reason, Some(OperationPauseReason::Stopped));
    assert!(paused.can_continue);

    let after = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(f.count(), count_before + 1);
    assert_eq!(f.git(&["rev-parse", "HEAD^"]).trim(), head_before);
    assert_eq!(f.read("f.txt"), "resolved by merge editor\n");
    assert_eq!(f.git(&["show", "HEAD:f.txt"]), "resolved by merge editor\n");
    assert_eq!(f.status(), "");
    assert_eq!(f.unmerged(), "");
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    assert_eq!(f.git(&["log", "-1", "--format=%s"]).trim(), "side change");
    assert_eq!(f.branch(), "main");
}

#[tokio::test]
async fn cherry_pick_conflict_can_be_aborted_or_skipped() {
    for action in [OperationAction::Abort, OperationAction::Skip] {
        let (f, source) = init_conflict_fixture();
        let head_before = f.head();
        let count_before = f.count();
        let preview = f
            .preview_for(CommitOperationKind::CherryPick, &source)
            .await
            .unwrap();
        let result = f.execute(f.request(&preview, None, false)).await.unwrap();
        assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
        // Partial user edits during the pause must not break cleanup.
        f.write("f.txt", "unsaved partial resolution\n");
        let after =
            apply_operation_action(&f.runner, f.path(), &f.git_dir(), Some(&f.handle), action)
                .await
                .unwrap();
        assert!(after.is_none(), "action {action:?} should clear operation");
        assert_eq!(f.head(), head_before);
        assert_eq!(f.count(), count_before);
        assert_eq!(f.read("f.txt"), "ours\n");
        assert_eq!(f.status(), "");
        assert_eq!(f.unmerged(), "");
        assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
        assert!(!f.git_dir().join("sequencer").exists());
    }
}

#[tokio::test]
async fn cherry_pick_conflict_resolved_to_head_is_empty_pause() {
    let (f, source) = init_conflict_fixture();
    let head_before = f.head();
    let count_before = f.count();
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
    let saved = resolve_conflict(&f, "f.txt", "ours\n").await;
    assert!(saved.resolved);
    assert_eq!(f.read("f.txt"), "ours\n");
    assert_eq!(f.unmerged(), "");
    assert_eq!(f.status(), "");
    let paused = f.inspect().await.unwrap().unwrap();
    assert_eq!(paused.pause_reason, Some(OperationPauseReason::Empty));
    assert!(!paused.can_continue);
    assert!(paused.can_skip);
    assert!(paused.can_abort);
    assert!(f.git_dir().join("CHERRY_PICK_HEAD").is_file());

    let err = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("no changes"))
    );
    assert_eq!(f.head(), head_before);
    assert_eq!(f.count(), count_before);

    let after = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Skip,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(f.head(), head_before);
    assert_eq!(f.count(), count_before);
    assert_eq!(f.read("f.txt"), "ours\n");
    assert_eq!(f.status(), "");
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
}

#[tokio::test]
async fn revert_conflict_resolves_with_merge_editor_and_continues() {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.write("f.txt", "value A\n");
    f.commit_all("commit A");
    let target = f.head();
    f.write("f.txt", "value B\n");
    f.commit_all("commit B");
    let head_before = f.head();
    let count_before = f.count();

    let preview = f
        .preview_for(CommitOperationKind::Revert, &target)
        .await
        .unwrap();
    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
    assert_eq!(result.conflict_count, 1);
    let operation = result.operation.clone().unwrap();
    assert_eq!(operation.kind, RepoOperationKind::Revert);
    assert_eq!(operation.pause_reason, Some(OperationPauseReason::Conflict));
    assert_eq!(operation.stopped_oid.as_deref(), Some(target.as_str()));
    assert!(f.git_dir().join("REVERT_HEAD").is_file());
    assert_eq!(f.head(), head_before);
    assert!(!f.unmerged().is_empty());

    let file = get_conflict_file(&f.runner, &f.handle, f.path(), &f.git_dir(), "f.txt")
        .await
        .unwrap();
    assert_eq!(file.sources.operation_kind, Some(RepoOperationKind::Revert));
    assert!(file.sources.theirs.title.contains("Reverted commit"));
    let saved = resolve_conflict(&f, "f.txt", "reverted result\n").await;
    assert!(saved.resolved);
    let after = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(f.count(), count_before + 1);
    assert_eq!(f.git(&["rev-parse", "HEAD^"]).trim(), head_before);
    assert_eq!(f.read("f.txt"), "reverted result\n");
    assert_eq!(f.status(), "");
    assert!(!f.git_dir().join("REVERT_HEAD").exists());
    assert!(f.git(&["log", "--format=%s"]).contains("commit A"));
    assert!(f.git(&["log", "--format=%s"]).contains("commit B"));
    assert_eq!(
        f.git(&["log", "-1", "--format=%s"]).trim(),
        "Revert \"commit A\""
    );
}

#[tokio::test]
async fn revert_conflict_can_be_aborted_or_skipped() {
    for action in [OperationAction::Abort, OperationAction::Skip] {
        let f = Fixture::new();
        f.write("f.txt", "base\n");
        f.commit_all("base");
        f.write("f.txt", "value A\n");
        f.commit_all("commit A");
        let target = f.head();
        f.write("f.txt", "value B\n");
        f.commit_all("commit B");
        let head_before = f.head();
        let count_before = f.count();
        let preview = f
            .preview_for(CommitOperationKind::Revert, &target)
            .await
            .unwrap();
        let result = f.execute(f.request(&preview, None, false)).await.unwrap();
        assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
        f.write("f.txt", "partial edit\n");
        let after =
            apply_operation_action(&f.runner, f.path(), &f.git_dir(), Some(&f.handle), action)
                .await
                .unwrap();
        assert!(after.is_none(), "action {action:?} should clear operation");
        assert_eq!(f.head(), head_before);
        assert_eq!(f.count(), count_before);
        assert_eq!(f.read("f.txt"), "value B\n");
        assert_eq!(f.status(), "");
        assert_eq!(f.unmerged(), "");
        assert!(!f.git_dir().join("REVERT_HEAD").exists());
        assert!(!f.git_dir().join("sequencer").exists());
    }
}

#[tokio::test]
async fn multiple_conflict_files_support_partial_resolution_preservation() {
    let f = Fixture::new();
    f.write("a.txt", "base a\n");
    f.write("b.txt", "base b\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "side"]);
    f.write("a.txt", "side a\n");
    f.write("b.txt", "side b\n");
    f.commit_all("side changes");
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    f.write("a.txt", "main a\n");
    f.write("b.txt", "main b\n");
    f.commit_all("main changes");
    let head_before = f.head();
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
    assert_eq!(result.conflict_count, 2);
    let unmerged_entries = f.unmerged();
    assert!(unmerged_entries.contains("a.txt"));
    assert!(unmerged_entries.contains("b.txt"));

    let saved = resolve_conflict(&f, "a.txt", "resolved a\n").await;
    assert!(saved.resolved);
    assert_eq!(f.read("a.txt"), "resolved a\n");
    assert_eq!(f.git(&["show", ":a.txt"]), "resolved a\n");
    let remaining = get_status(&f.runner, f.path()).await.unwrap();
    assert_eq!(remaining.conflicted.len(), 1);
    assert_eq!(remaining.conflicted[0].path, "b.txt");
    assert_eq!(remaining.staged.len(), 1);
    assert_eq!(remaining.staged[0].path, "a.txt");
    let err = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("Resolve all conflicts"))
    );
    assert_eq!(f.head(), head_before);
    assert_eq!(f.read("a.txt"), "resolved a\n");
    assert_eq!(f.git(&["show", ":a.txt"]), "resolved a\n");
    assert!(f.unmerged().contains("b.txt"));

    let saved_b = resolve_conflict(&f, "b.txt", "resolved b\n").await;
    assert!(saved_b.resolved);
    let after = apply_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_ne!(f.head(), head_before);
    assert_eq!(f.git(&["show", "HEAD:a.txt"]), "resolved a\n");
    assert_eq!(f.git(&["show", "HEAD:b.txt"]), "resolved b\n");
    assert_eq!(f.read("a.txt"), "resolved a\n");
    assert_eq!(f.read("b.txt"), "resolved b\n");
    assert_eq!(f.status(), "");
    assert_eq!(f.unmerged(), "");
}

#[tokio::test]
async fn external_operations_are_recovered_and_external_changes_refresh_cleanly() {
    // External cherry-pick conflict -> fresh handle sees state after "restart".
    let (f, source) = init_conflict_fixture();
    let out = git_run(f.path(), &["cherry-pick", &source], &[]);
    assert!(!out.status.success());
    let fresh_handle = GixRepoHandle::discover(f.path()).unwrap();
    let fresh_git_dir = fs::canonicalize(fresh_handle.git_dir()).unwrap();
    let operation =
        inspect_repo_operation(&f.runner, f.path(), &fresh_git_dir, Some(&fresh_handle))
            .await
            .unwrap()
            .unwrap();
    assert_eq!(operation.kind, RepoOperationKind::CherryPick);
    assert_eq!(operation.pause_reason, Some(OperationPauseReason::Conflict));
    assert_eq!(operation.stopped_oid.as_deref(), Some(source.as_str()));
    assert_eq!(operation.conflict_count, 1);
    assert!(operation.can_continue);
    assert!(operation.can_skip);
    assert!(operation.can_abort);
    let file = get_conflict_file(&f.runner, &fresh_handle, f.path(), &fresh_git_dir, "f.txt")
        .await
        .unwrap();
    let saved = save_conflict_result(
        &f.runner,
        &fresh_handle,
        f.path(),
        &fresh_git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "recovered\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    let after = apply_operation_action(
        &f.runner,
        f.path(),
        &fresh_git_dir,
        Some(&fresh_handle),
        OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(f.read("f.txt"), "recovered\n");
    assert_eq!(f.status(), "");

    // External continue clears the banner state.
    let (c, source_c) = init_conflict_fixture();
    let preview = c
        .preview_for(CommitOperationKind::CherryPick, &source_c)
        .await
        .unwrap();
    let result = c.execute(c.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
    c.write("f.txt", "external resolved\n");
    c.git(&["add", "f.txt"]);
    git_env_ok(
        c.path(),
        &["cherry-pick", "--continue"],
        &[("GIT_EDITOR", ":")],
    );
    assert!(c.inspect().await.unwrap().is_none());
    assert_eq!(c.read("f.txt"), "external resolved\n");
    assert_eq!(c.status(), "");
    assert!(!c.git_dir().join("CHERRY_PICK_HEAD").exists());
    let err = apply_operation_action(
        &c.runner,
        c.path(),
        &c.git_dir(),
        Some(&c.handle),
        OperationAction::Continue,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(err, GitError::InvalidInput { ref message } if message.contains("No Git operation"))
    );

    // External abort clears the banner state.
    let (a, source_a) = init_conflict_fixture();
    let head_before = a.head();
    let preview = a
        .preview_for(CommitOperationKind::CherryPick, &source_a)
        .await
        .unwrap();
    let result = a.execute(a.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
    a.git(&["cherry-pick", "--abort"]);
    assert!(a.inspect().await.unwrap().is_none());
    assert_eq!(a.head(), head_before);
    assert_eq!(a.status(), "");
    assert!(!a.git_dir().join("CHERRY_PICK_HEAD").exists());
}

#[tokio::test]
async fn linked_worktree_uses_its_actual_git_dir_for_operations() {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "side"]);
    f.write("f.txt", "theirs\n");
    f.commit_all("side change");
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    f.write("f.txt", "ours\n");
    f.commit_all("main change");
    let main_head = f.head();
    f.git(&["branch", "wt-branch", "main"]);

    let wt_parent = tempfile::tempdir().unwrap();
    let wt_path = wt_parent.path().join("linked worktree");
    git_ok(
        f.path(),
        &["worktree", "add", wt_path.to_str().unwrap(), "wt-branch"],
    );
    let wt_handle = GixRepoHandle::discover(&wt_path).unwrap();
    let wt_git_dir = fs::canonicalize(wt_handle.git_dir()).unwrap();
    assert_ne!(wt_git_dir, f.git_dir());
    assert!(wt_git_dir.join("HEAD").is_file());
    let wt_log = Arc::new(CommandLogStore::new());
    let wt_runner = GitCommandRunner::new("git".into(), Arc::clone(&wt_log));

    let preview = preview_commit_operation(
        &wt_runner,
        &wt_handle,
        Some(&wt_path),
        &wt_git_dir,
        &CommitOperationPreviewRequest {
            mainline_parent: None,
            kind: CommitOperationKind::CherryPick,
            source_oid: source.clone(),
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(preview.target_branch.as_deref(), Some("wt-branch"));
    let request = CommitOperationRequest {
        kind: preview.kind,
        source_oid: preview.source_oid.clone(),
        mainline_parent: None,
        record_source: false,
        expected_repo_identity: preview.repo_identity.clone(),
        expected_head_oid: preview.target_head_oid.clone().unwrap(),
        expected_branch: preview.target_branch.clone().unwrap(),
    };
    let result = execute_commit_operation(
        &wt_runner,
        &wt_handle,
        &wt_path,
        &wt_git_dir,
        &request,
        false,
    )
    .await
    .unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::PausedConflict);
    assert!(wt_git_dir.join("CHERRY_PICK_HEAD").is_file());
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    let operation = inspect_repo_operation(&wt_runner, &wt_path, &wt_git_dir, Some(&wt_handle))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(operation.kind, RepoOperationKind::CherryPick);
    assert_eq!(operation.head_branch.as_deref(), Some("wt-branch"));

    let file = get_conflict_file(&wt_runner, &wt_handle, &wt_path, &wt_git_dir, "f.txt")
        .await
        .unwrap();
    let saved = save_conflict_result(
        &wt_runner,
        &wt_handle,
        &wt_path,
        &wt_git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "worktree resolved\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    let after = apply_operation_action(
        &wt_runner,
        &wt_path,
        &wt_git_dir,
        Some(&wt_handle),
        OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(
        fs::read_to_string(wt_path.join("f.txt")).unwrap(),
        "worktree resolved\n"
    );
    assert_eq!(git_ok(&wt_path, &["status", "--porcelain"]), "");
    assert!(!wt_git_dir.join("CHERRY_PICK_HEAD").exists());
    assert_eq!(f.head(), main_head);
    assert_eq!(
        fs::read_to_string(f.path().join("f.txt")).unwrap(),
        "ours\n"
    );
    assert_eq!(f.status(), "");
    assert_eq!(f.git(&["branch", "--show-current"]).trim(), "main");
}

#[tokio::test]
async fn core_autocrlf_crlf_and_special_paths_work_with_cherry_pick_and_revert() {
    // CRLF checkout/index conversion.
    let f = Fixture::new();
    fs::remove_file(f.path().join(".git/info/attributes")).unwrap();
    f.git(&["config", "core.autocrlf", "true"]);
    f.write_bytes("crlf.txt", b"line1\r\nline2\r\n");
    f.git(&["add", "--", "crlf.txt"]);
    f.git(&["commit", "-qm", "base crlf"]);
    f.git(&["checkout", "-qb", "crlf-side"]);
    f.write_bytes("crlf.txt", b"line1\r\nline2 changed\r\n");
    f.git(&["add", "--", "crlf.txt"]);
    f.git(&["commit", "-qm", "crlf side"]);
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    let result = f.execute(f.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::Completed);
    let worktree_bytes = fs::read(f.path().join("crlf.txt")).unwrap();
    assert_eq!(worktree_bytes, b"line1\r\nline2 changed\r\n");
    let blob = git_bytes(f.path(), &["cat-file", "blob", ":crlf.txt"]);
    assert_eq!(blob, b"line1\nline2 changed\n");
    assert_eq!(f.status(), "");
    let picked = f.head();
    let revert_preview = f
        .preview_for(CommitOperationKind::Revert, &picked)
        .await
        .unwrap();
    let revert_result = f
        .execute(f.request(&revert_preview, None, false))
        .await
        .unwrap();
    assert_eq!(revert_result.outcome, CommitOperationOutcomeKind::Completed);
    assert_eq!(
        fs::read(f.path().join("crlf.txt")).unwrap(),
        b"line1\r\nline2\r\n"
    );
    assert_eq!(f.git(&["cat-file", "blob", ":crlf.txt"]), "line1\nline2\n");
    assert_eq!(f.status(), "");

    // Paths with spaces, Unicode, brackets, and a leading dash.
    let s = Fixture::new();
    s.write("keep.txt", "keep\n");
    s.commit_all("base keep");
    s.git(&["checkout", "-qb", "specials"]);
    let unicode_path = "docs/résumé [draft] notes.txt";
    let dash_path = "-leading file.txt";
    s.write(unicode_path, "unicode content\n");
    s.write(dash_path, "dash content\n");
    s.git(&["add", "--", "."]);
    s.git(&["commit", "-qm", "special paths"]);
    let specials_source = s.head();
    s.git(&["checkout", "-q", "main"]);
    let preview = s
        .preview_for(CommitOperationKind::CherryPick, &specials_source)
        .await
        .unwrap();
    assert_eq!(preview.changed_files.len(), 2);
    let result = s.execute(s.request(&preview, None, false)).await.unwrap();
    assert_eq!(result.outcome, CommitOperationOutcomeKind::Completed);
    assert_eq!(s.read(unicode_path), "unicode content\n");
    assert_eq!(s.read(dash_path), "dash content\n");
    assert_eq!(s.status(), "");
    let picked = s.head();
    let revert_preview = s
        .preview_for(CommitOperationKind::Revert, &picked)
        .await
        .unwrap();
    let revert_result = s
        .execute(s.request(&revert_preview, None, false))
        .await
        .unwrap();
    assert_eq!(revert_result.outcome, CommitOperationOutcomeKind::Completed);
    assert!(!s.path().join(unicode_path).exists());
    assert!(!s.path().join(dash_path).exists());
    assert_eq!(s.read("keep.txt"), "keep\n");
    assert_eq!(s.status(), "");
}

#[tokio::test]
async fn rejected_operations_do_not_rewrite_history_or_touch_untracked_files() {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "side"]);
    f.write("side.txt", "side\n");
    f.commit_all("side change");
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    let head = f.head();
    let count = f.count();
    let refs_before = f.git(&["show-ref"]);
    let log_before = f.git(&["log", "--format=%H %s"]);
    let staged_content = "staged only\n";
    f.write("staged-only.txt", staged_content);
    f.git(&["add", "--", "staged-only.txt"]);
    let index_before = f.git(&["ls-files", "-s"]);
    f.write("notes untracked.txt", "untracked keep\n");
    let status_before = f.status();

    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    assert!(!preview.can_execute);
    let err = f
        .execute(f.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(matches!(err, GitError::StaleSnapshot { .. }));
    let err = f
        .execute(f.request(&preview, None, true))
        .await
        .unwrap_err();
    assert!(matches!(err, GitError::StaleSnapshot { .. }));

    assert_eq!(f.head(), head);
    assert_eq!(f.count(), count);
    assert_eq!(f.git(&["show-ref"]), refs_before);
    assert_eq!(f.git(&["log", "--format=%H %s"]), log_before);
    assert_eq!(f.git(&["ls-files", "-s"]), index_before);
    assert_eq!(f.read("staged-only.txt"), staged_content);
    assert_eq!(f.read("notes untracked.txt"), "untracked keep\n");
    assert_eq!(f.status(), status_before);
    assert_eq!(f.unmerged(), "");
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    assert!(!f.git_dir().join("REVERT_HEAD").exists());
}

#[tokio::test]
async fn ordinary_git_failure_is_not_misclassified_as_empty() {
    let f = Fixture::new();
    f.write("f.txt", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "side"]);
    f.write("side.txt", "side\n");
    f.commit_all("side change");
    let source = f.head();
    f.git(&["checkout", "-q", "main"]);
    let head = f.head();
    let preview = f
        .preview_for(CommitOperationKind::CherryPick, &source)
        .await
        .unwrap();
    // An index lock makes Git fail before applying anything; state remains clean.
    let lock = f.git_dir().join("index.lock");
    fs::write(&lock, "held by test\n").unwrap();
    let err = f
        .execute(f.request(&preview, None, false))
        .await
        .unwrap_err();
    assert!(
        matches!(err, GitError::CommandFailed { .. }),
        "expected CommandFailed, got {err:?}"
    );
    assert!(!matches!(err, GitError::InvalidInput { .. }));
    assert_eq!(f.head(), head);
    assert!(!f.path().join("side.txt").exists());
    assert_eq!(f.status(), "");
    assert!(!f.git_dir().join("CHERRY_PICK_HEAD").exists());
    assert!(lock.is_file());
    fs::remove_file(&lock).unwrap();
}

#[tokio::test]
async fn preview_uses_selected_parent_and_operation_direction() {
    let f = Fixture::new();
    f.write("base", "base\n");
    f.commit_all("base");
    f.git(&["checkout", "-qb", "topic"]);
    f.write("topic.txt", "topic\n");
    f.commit_all("topic");
    f.git(&["checkout", "-q", "main"]);
    f.write("main.txt", "one\ntwo\n");
    f.commit_all("main");
    f.git(&["merge", "--no-ff", "topic", "-m", "merge"]);
    let merge = f.head();
    for (kind, parent, path, added, deleted) in [
        (CommitOperationKind::CherryPick, 2, "main.txt", 2, 0),
        (CommitOperationKind::CherryPick, 1, "topic.txt", 1, 0),
        (CommitOperationKind::Revert, 1, "topic.txt", 0, 1),
        (CommitOperationKind::Revert, 2, "main.txt", 0, 2),
    ] {
        let preview = preview_commit_operation(
            &f.runner,
            &f.handle,
            Some(f.path()),
            &f.git_dir(),
            &CommitOperationPreviewRequest {
                kind,
                source_oid: merge.clone(),
                mainline_parent: Some(parent),
            },
            false,
        )
        .await
        .unwrap();
        assert_eq!(preview.changed_files.len(), 1);
        assert_eq!(preview.changed_files[0].path, path);
        assert_eq!((preview.additions, preview.deletions), (added, deleted));
        assert!(preview.can_execute);
    }
    assert_eq!(f.head(), merge);
    assert_eq!(f.status(), "");
}

#[tokio::test]
async fn malformed_expected_oid_is_rejected_without_panicking() {
    let f = Fixture::new();
    f.write("base", "base\n");
    f.commit_all("base");
    let preview = f
        .preview_for(CommitOperationKind::Revert, &f.head())
        .await
        .unwrap();
    let mut request = f.request(&preview, None, false);
    request.expected_head_oid = "123456错误".into();
    assert!(matches!(
        f.execute(request).await,
        Err(GitError::InvalidInput { .. })
    ));
}

#[tokio::test]
async fn symbolic_head_outside_local_branches_is_not_a_target() {
    let f = Fixture::new();
    f.write("base", "base\n");
    f.commit_all("base");
    let before = f.head();
    f.git(&["tag", "stable"]);
    f.git(&["symbolic-ref", "HEAD", "refs/tags/stable"]);
    let preview = f
        .preview_for(CommitOperationKind::Revert, &before)
        .await
        .unwrap();
    assert!(!preview.can_execute);
    assert!(f.execute(f.request(&preview, None, false)).await.is_err());
    assert_eq!(f.head(), before);
}

#[tokio::test]
async fn stale_abort_must_not_cancel_a_new_merge() {
    let (f, source) = init_conflict_fixture();
    assert!(
        !git_run(f.path(), &["cherry-pick", &source], &[])
            .status
            .success()
    );
    let old = f.inspect().await.unwrap().unwrap();
    f.git(&["cherry-pick", "--abort"]);
    assert!(!git_run(f.path(), &["merge", "side"], &[]).status.success());
    let index = f.unmerged();
    let err = tine_git::rebase::state::apply_checked_operation_action(
        &f.runner,
        f.path(),
        &f.git_dir(),
        Some(&f.handle),
        OperationAction::Abort,
        Some(&old),
    )
    .await
    .unwrap_err();
    assert!(matches!(err, GitError::StaleSnapshot { .. }));
    assert_eq!(f.unmerged(), index);
    assert!(f.git_dir().join("MERGE_HEAD").is_file());
}

#[tokio::test]
async fn partial_sequencer_metadata_blocks_new_operations() {
    let f = Fixture::new();
    f.write("base", "base\n");
    f.commit_all("base");
    let head = f.head();
    let dir = f.git_dir().join("sequencer");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("head"), format!("{head}\n")).unwrap();
    let preview = f
        .preview_for(CommitOperationKind::Revert, &head)
        .await
        .unwrap();
    assert!(!preview.can_execute);
    assert!(f.execute(f.request(&preview, None, false)).await.is_err());
    assert_eq!(f.head(), head);
    assert!(dir.join("head").is_file());
}
