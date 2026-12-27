#[path = "common/mod.rs"]
mod common;
#[path = "common/lfs_server.rs"]
mod lfs_server;

use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{configure_test_identity, init_bare_repo, init_work_repo, make_runner, run_git};
use lfs_server::{LfsServerBehavior, MockLfsServer, require_git_lfs_or_skip};
use sha2::{Digest, Sha256};
use tine_git::cli::network::SyncAction;
use tine_git::cli::proxy::ProxyConfigResolution;
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::error::GitError;
use tine_git::history::{HistoricalFileRequest, get_historical_file};
use tine_git::lfs::{
    LFS_STALL_TIMEOUT, LfsCapabilityState, LfsCheckoutMode, LfsConfigScope, LfsErrorKind,
    LfsFileStatus, LfsHookState, LfsPointerStatus, LfsVersionProbe, apply_track_rule,
    apply_untrack_rule, detect_lfs_version, execute_lfs_checkout_or_pull, execute_renormalize,
    fetch_historical_lfs_object, get_lfs_file_detail, init_lfs_local, inspect_lfs_env,
    inspect_pointer_file, lfs_fetch, list_lfs_files, list_lfs_rules, preview_init_local,
    preview_lfs_pull_or_checkout, preview_renormalize, preview_track_rule, preview_untrack_rule,
};
use tine_git::read::GixRepoHandle;
use tine_git::worktree::canonical_common_dir;
use tokio::sync::watch;

fn sha256_bytes(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn run_git_lfs(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(dir)
        .arg("lfs")
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("spawn git lfs");
    assert!(
        output.status.success(),
        "git lfs {:?} failed in {}: stdout={} stderr={}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

async fn env_for(
    runner: &GitCommandRunner,
    repo_dir: &Path,
    probe: LfsVersionProbe,
) -> (
    GixRepoHandle,
    std::path::PathBuf,
    std::path::PathBuf,
    tine_git::lfs::LfsEnvironment,
) {
    let handle = GixRepoHandle::discover(repo_dir).unwrap();
    let git_dir = fs::canonicalize(handle.git_dir()).unwrap();
    let common_dir = canonical_common_dir(&git_dir);
    let is_bare = handle.workdir().is_none();
    let is_unborn = !handle.has_head_commit();
    let is_linked = git_dir != common_dir;
    let env = inspect_lfs_env(
        runner,
        &handle,
        repo_dir,
        &git_dir,
        &common_dir,
        is_bare,
        is_unborn,
        is_linked,
        probe,
    )
    .await
    .unwrap();
    (handle, git_dir, common_dir, env)
}

#[tokio::test]
async fn lfs_degrades_gracefully_when_git_lfs_not_installed() {
    let tmp = tempfile::tempdir().unwrap();
    let repo_dir = tmp.path().join("repo");
    init_work_repo(&repo_dir, true);

    // Commit a valid LFS pointer and a .gitattributes rule without calling git-lfs.
    let oid = "a".repeat(64);
    fs::write(
        repo_dir.join(".gitattributes"),
        "*.bin filter=lfs diff=lfs merge=lfs -text\n",
    )
    .unwrap();
    let ptr = format!("version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize 4096\n");
    fs::write(repo_dir.join("asset.bin"), &ptr).unwrap();
    run_git(&repo_dir, &["add", ".gitattributes", "asset.bin"]);
    run_git(&repo_dir, &["commit", "-qm", "add pointer"]);

    let (runner, _) = make_runner();
    let fake_probe = LfsVersionProbe::not_installed("Simulated missing git-lfs");
    let (handle, _, common_dir, env) = env_for(&runner, &repo_dir, fake_probe).await;

    assert!(!env.installed);
    assert_eq!(env.state, LfsCapabilityState::NotInstalled);
    assert!(env.has_track_rules);
    assert!(env.has_lfs_pointers);
    assert!(env.repo_uses_lfs);
    assert!(!env.can_auto_init_local);
    assert!(env.install_guidance.official_url.starts_with("https://"));

    // Fallback scan still finds the pointer file and reports it missing from cache.
    let list = list_lfs_files(
        &runner,
        &handle,
        &repo_dir,
        Some(&repo_dir),
        &common_dir,
        &env,
    )
    .await
    .unwrap();
    assert!(list.used_fallback_scan);
    assert_eq!(list.total_count, 1);
    assert_eq!(list.files[0].path, "asset.bin");
    assert_eq!(list.files[0].status, LfsFileStatus::MissingObject);
    assert!(!list.files[0].can_fetch);
    assert!(!list.files[0].can_checkout);

    // Historical viewer still parses full pointer metadata offline.
    let head_oid = run_git(&repo_dir, &["rev-parse", "HEAD"]);
    let hist = get_historical_file(
        &handle,
        &HistoricalFileRequest {
            oid: head_oid,
            path: "asset.bin".into(),
            force_large: false,
        },
    )
    .unwrap();
    assert!(hist.is_lfs_pointer);
    assert_eq!(hist.lfs_pointer.unwrap().size, 4096);
    assert_eq!(hist.lfs_object_cached, Some(false));
}

#[tokio::test]
async fn lfs_init_local_protects_custom_hooks_shared_hooks_and_bare_repos() {
    if !require_git_lfs_or_skip(
        "lfs_init_local_protects_custom_hooks_and_shared_hooks_and_bare_repos",
    ) {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let repo_dir = tmp.path().join("repo");
    init_work_repo(&repo_dir, true);
    let (runner, _) = make_runner();
    let probe = detect_lfs_version(&runner, &repo_dir).await;
    assert!(probe.installed && probe.supported);

    // 1. Custom pre-push hook blocks automatic local init without modifying hook or config.
    let hooks_dir = repo_dir.join(".git").join("hooks");
    fs::create_dir_all(&hooks_dir).unwrap();
    let custom_hook = "#!/bin/sh\necho keep-my-custom-hook\nexit 0\n";
    fs::write(hooks_dir.join("pre-push"), custom_hook).unwrap();

    let (handle, git_dir, common_dir, env) = env_for(&runner, &repo_dir, probe.clone()).await;
    assert_eq!(env.hook_state, LfsHookState::CustomHook);
    assert!(!env.can_auto_init_local);
    assert!(env.can_init_config_only);

    let preview = preview_init_local(&common_dir, &env, false);
    assert!(!preview.allowed);
    assert!(preview.manual_instructions.is_some());

    // Calling init with wrong expected_hook_state returns StaleSnapshot.
    let stale_err = init_lfs_local(
        &runner,
        &handle,
        &repo_dir,
        &git_dir,
        &common_dir,
        false,
        false,
        false,
        probe.clone(),
        false,
        LfsHookState::Missing,
    )
    .await
    .unwrap_err();
    assert!(matches!(stale_err, GitError::StaleSnapshot { .. }));

    // Explicit config-only init (--skip-repo) succeeds and leaves custom hook untouched.
    let cfg_only = init_lfs_local(
        &runner,
        &handle,
        &repo_dir,
        &git_dir,
        &common_dir,
        false,
        false,
        false,
        probe.clone(),
        true,
        LfsHookState::CustomHook,
    )
    .await
    .unwrap();
    assert!(cfg_only.ok);
    assert!(cfg_only.hook_skipped);
    assert!(cfg_only.environment.filter_configured);
    assert_eq!(
        fs::read_to_string(hooks_dir.join("pre-push")).unwrap(),
        custom_hook
    );

    // 2. Clean repo initializes cleanly with local scope only.
    let clean_repo = tmp.path().join("clean");
    init_work_repo(&clean_repo, true);
    let (ch, cg, cc, cenv) = env_for(&runner, &clean_repo, probe.clone()).await;
    assert_eq!(cenv.hook_state, LfsHookState::Missing);
    assert!(cenv.can_auto_init_local);
    let ok_res = init_lfs_local(
        &runner,
        &ch,
        &clean_repo,
        &cg,
        &cc,
        false,
        false,
        false,
        probe.clone(),
        false,
        LfsHookState::Missing,
    )
    .await
    .unwrap();
    assert!(ok_res.ok);
    assert!(ok_res.environment.configured_ok);
    assert_eq!(ok_res.environment.hook_state, LfsHookState::LfsManaged);
    assert_eq!(ok_res.environment.filter_scope, LfsConfigScope::Local);
    assert_eq!(ok_res.environment.filter_required, Some(true));

    // 3. Shared core.hooksPath outside repo blocks auto hook install.
    let shared_hooks = tmp.path().join("shared-hooks");
    fs::create_dir_all(&shared_hooks).unwrap();
    let shared_repo = tmp.path().join("shared-repo");
    init_work_repo(&shared_repo, true);
    run_git(
        &shared_repo,
        &["config", "core.hooksPath", &shared_hooks.to_string_lossy()],
    );
    let (_, _, _, senv) = env_for(&runner, &shared_repo, probe.clone()).await;
    assert!(senv.hooks_path_is_shared);
    assert_eq!(senv.hook_state, LfsHookState::SharedHooksDir);
    assert!(!senv.can_auto_init_local);

    // 4. Bare repo degrades safely.
    let bare = init_bare_repo(tmp.path(), "bare.git");
    let (_, _, _, benv) = env_for(&runner, &bare, probe).await;
    assert!(benv.is_bare);
    assert_eq!(benv.hook_state, LfsHookState::NotApplicable);
    assert!(!benv.can_auto_init_local);
}

#[tokio::test]
async fn lfs_track_untrack_and_renormalize_protect_existing_files_and_partial_staging() {
    if !require_git_lfs_or_skip(
        "lfs_track_untrack_and_renormalize_protect_existing_files_and_partial_staging",
    ) {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let repo_dir = tmp.path().join("repo");
    init_work_repo(&repo_dir, true);
    run_git_lfs(&repo_dir, &["install", "--local"]);

    let (runner, _) = make_runner();
    let handle = GixRepoHandle::discover(&repo_dir).unwrap();
    let git_dir = fs::canonicalize(handle.git_dir()).unwrap();
    let common_dir = canonical_common_dir(&git_dir);

    // Commit regular binary files BEFORE staging .gitattributes.
    let payload = b"binary-content-\x00\x01\x02\x03-payload".to_vec();
    let payload_oid = sha256_bytes(&payload);
    fs::write(repo_dir.join("model.bin"), &payload).unwrap();
    fs::create_dir_all(repo_dir.join("dir")).unwrap();
    fs::write(repo_dir.join("dir/中文 [1],a.dat"), b"special\x00data").unwrap();
    run_git(&repo_dir, &["add", "model.bin", "dir/中文 [1],a.dat"]);
    run_git(&repo_dir, &["commit", "-qm", "add raw binaries"]);

    // Existing .gitattributes with comment, unrelated rule, and staged edit.
    let attrs_initial = "# keep comment\n*.txt text eol=lf\n";
    fs::write(repo_dir.join(".gitattributes"), attrs_initial).unwrap();
    run_git(&repo_dir, &["add", ".gitattributes"]);

    // Track *.bin (wildcard) and literal special filename.
    let prev = preview_track_rule(
        &runner,
        &repo_dir,
        &git_dir,
        &common_dir,
        "*.bin",
        false,
        false,
    )
    .await
    .unwrap();
    assert!(prev.valid);
    assert_eq!(prev.affected_tracked_count, 1);
    assert!(!prev.warnings.is_empty());

    // Stale hash is rejected.
    let stale = apply_track_rule(
        &runner,
        &repo_dir,
        &git_dir,
        &common_dir,
        "*.bin",
        false,
        false,
        Some("deadbeef"),
    )
    .await;
    assert!(matches!(stale, Err(GitError::StaleSnapshot { .. })));

    let snap = apply_track_rule(
        &runner,
        &repo_dir,
        &git_dir,
        &common_dir,
        "*.bin",
        false,
        false,
        prev.expected_root_attributes_hash.as_deref(),
    )
    .await
    .unwrap();
    assert!(snap.root_attributes_staged);
    assert!(snap.root_attributes_unstaged);

    let prev_lit = preview_track_rule(
        &runner,
        &repo_dir,
        &git_dir,
        &common_dir,
        "dir/中文 [1],a.dat",
        true,
        false,
    )
    .await
    .unwrap();
    assert!(prev_lit.valid);
    apply_track_rule(
        &runner,
        &repo_dir,
        &git_dir,
        &common_dir,
        "dir/中文 [1],a.dat",
        true,
        false,
        prev_lit.expected_root_attributes_hash.as_deref(),
    )
    .await
    .unwrap();

    let attrs_after = fs::read_to_string(repo_dir.join(".gitattributes")).unwrap();
    assert!(attrs_after.contains("# keep comment"));
    assert!(attrs_after.contains("*.txt text eol=lf"));

    // Renormalize selected file only -> verify index blob is a valid LFS pointer.
    let renorm_prev = preview_renormalize(
        &runner,
        &handle,
        &repo_dir,
        &["model.bin".into(), "dir/中文 [1],a.dat".into()],
    )
    .await
    .unwrap();
    assert!(renorm_prev.valid);
    assert_eq!(renorm_prev.eligible_count, 2);
    let renorm_res = execute_renormalize(
        &runner,
        &handle,
        &repo_dir,
        &["model.bin".into(), "dir/中文 [1],a.dat".into()],
        &renorm_prev.snapshot_id,
    )
    .await
    .unwrap();
    assert!(renorm_res.ok);
    assert_eq!(renorm_res.converted_count, 2);
    assert_eq!(
        renorm_res.files[0].pointer_oid.as_deref(),
        Some(payload_oid.as_str())
    );

    // Verify partial staging protection on another file.
    fs::write(repo_dir.join("partial.bin"), b"v1\x00").unwrap();
    run_git(&repo_dir, &["add", "partial.bin"]);
    run_git(&repo_dir, &["commit", "-qm", "commit staged and partial"]);
    fs::write(repo_dir.join("partial.bin"), b"v2\x00").unwrap();
    run_git(&repo_dir, &["add", "partial.bin"]);
    fs::write(repo_dir.join("partial.bin"), b"v3\x00").unwrap();
    let partial_prev = preview_renormalize(&runner, &handle, &repo_dir, &["partial.bin".into()])
        .await
        .unwrap();
    assert!(!partial_prev.valid);
    assert_eq!(partial_prev.blocked_count, 1);

    // Line-level patch staging is blocked for LFS-filtered files.
    let patch_err = tine_git::patch::apply_selection(
        &runner,
        &repo_dir,
        &tine_git::patch::PatchRequest {
            action: tine_git::patch::PatchAction::Stage,
            target: tine_git::types::DiffTarget::WorktreeUnstaged {
                path: "partial.bin".into(),
            },
            patch_id: "dummy".into(),
            selection: tine_git::patch::Selection::Hunk { hunk: 0 },
            context_lines: None,
            ignore_whitespace: None,
        },
    )
    .await;
    assert!(patch_err.is_err());

    // Untrack *.bin removes only the *.bin rule, preserving comments, *.txt, and literal rule.
    let untrack_prev = preview_untrack_rule(&runner, &repo_dir, &git_dir, &common_dir, "*.bin")
        .await
        .unwrap();
    assert!(untrack_prev.valid);
    let after_untrack = apply_untrack_rule(
        &runner,
        &repo_dir,
        &git_dir,
        &common_dir,
        "*.bin",
        untrack_prev.expected_root_attributes_hash.as_deref(),
    )
    .await
    .unwrap();
    assert!(after_untrack.rules.iter().all(|r| r.pattern != "*.bin"));
    let final_attrs = fs::read_to_string(repo_dir.join(".gitattributes")).unwrap();
    assert!(final_attrs.contains("# keep comment"));
    assert!(final_attrs.contains("*.txt text eol=lf"));
    assert!(final_attrs.contains("中文"));
    let _ = list_lfs_rules(&runner, Some(&repo_dir), &git_dir, &common_dir)
        .await
        .unwrap();
}

#[tokio::test]
async fn lfs_real_http_push_fetch_pull_checkout_and_safety_guards() {
    if !require_git_lfs_or_skip("lfs_real_http_push_fetch_pull_checkout_and_safety_guards") {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let git_root = tmp.path().join("git-http");
    let _bare = init_bare_repo(&git_root, "origin.git");
    let git_server = common::MockGitHttpServer::start(git_root.clone());
    let lfs_server = MockLfsServer::start(tmp.path().join("lfs-objects"));

    // Producer repo: create & push 2 LFS files + a historical version of file1.
    let producer = tmp.path().join("producer");
    init_work_repo(&producer, true);
    run_git_lfs(&producer, &["install", "--local"]);
    run_git(
        &producer,
        &["remote", "add", "origin", &git_server.url_for("origin.git")],
    );
    run_git(
        &producer,
        &["config", "remote.origin.lfsurl", &lfs_server.endpoint_url()],
    );
    run_git_lfs(&producer, &["track", "*.bin"]);
    let data_v1 = b"version-one-\x00payload-bytes-111".to_vec();
    let oid_v1 = sha256_bytes(&data_v1);
    let data_b = b"second-file-\x00payload-bytes-222".to_vec();
    let oid_b = sha256_bytes(&data_b);
    let data_special = b"special-bracket-comma-\x00333".to_vec();
    fs::write(producer.join("one.bin"), &data_v1).unwrap();
    fs::write(producer.join("two.bin"), &data_b).unwrap();
    fs::write(producer.join("dir [1],name.bin"), &data_special).unwrap();
    run_git(
        &producer,
        &[
            "add",
            ".gitattributes",
            "one.bin",
            "two.bin",
            "dir [1],name.bin",
        ],
    );
    run_git(&producer, &["commit", "-qm", "add lfs v1"]);
    let commit_v1 = run_git(&producer, &["rev-parse", "HEAD"]);

    // Update one.bin to v2.
    let data_v2 = b"version-two-\x00payload-bytes-444444".to_vec();
    let oid_v2 = sha256_bytes(&data_v2);
    fs::write(producer.join("one.bin"), &data_v2).unwrap();
    run_git(&producer, &["add", "one.bin"]);
    run_git(&producer, &["commit", "-qm", "bump one.bin v2"]);

    // Push through real Git + git-lfs pre-push hook!
    let (runner, logs) = make_runner();
    let follow = ProxyConfigResolution::Valid(tine_git::cli::proxy::ProxyConfig::follow_system());
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
    tine_git::cli::network::sync_with_proxy(
        &runner,
        &producer,
        &SyncAction::Push {
            remote: "origin".into(),
            local: "main".into(),
            branch: "main".into(),
            set_upstream: true,
        },
        &follow,
        cancel_rx,
        |_| {},
    )
    .await
    .unwrap();
    drop(cancel_tx);
    assert!(lfs_server.has_object(&oid_v1));
    assert!(lfs_server.has_object(&oid_v2));
    assert!(lfs_server.has_object(&oid_b));

    // Verify diff metadata between v1 and v2.
    let diff = tine_git::cli::diff::get_file_diff(
        &runner,
        &producer,
        Some(&producer),
        &tine_git::types::DiffTarget::CommitFile {
            oid: run_git(&producer, &["rev-parse", "HEAD"]),
            path: "one.bin".into(),
            old_path: None,
            parent_index: None,
        },
        false,
    )
    .await
    .unwrap();
    let lfs_diff = diff.lfs_diff.expect("expected lfsDiff metadata");
    assert_eq!(lfs_diff.previous_oid.as_deref(), Some(oid_v1.as_str()));
    assert_eq!(lfs_diff.current_oid.as_deref(), Some(oid_v2.as_str()));
    assert_eq!(
        lfs_diff.size_delta,
        Some(data_v2.len() as i128 - data_v1.len() as i128)
    );

    // Consumer clone with smudge skipped so worktree holds pointers only.
    let consumer = tmp.path().join("consumer");
    let out = Command::new("git")
        .args([
            "clone",
            "-q",
            &git_server.url_for("origin.git"),
            &consumer.to_string_lossy(),
        ])
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("LC_ALL", "C")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "clone failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    configure_test_identity(&consumer);
    run_git_lfs(&consumer, &["install", "--local"]);
    run_git(
        &consumer,
        &["config", "remote.origin.lfsurl", &lfs_server.endpoint_url()],
    );

    let probe = detect_lfs_version(&runner, &consumer).await;
    let (handle, git_dir, common_dir, env) = env_for(&runner, &consumer, probe.clone()).await;

    // List confirms all 3 files are MissingObject pointers.
    let list = list_lfs_files(
        &runner,
        &handle,
        &consumer,
        Some(&consumer),
        &common_dir,
        &env,
    )
    .await
    .unwrap();
    assert_eq!(list.total_count, 3);
    assert!(
        list.files
            .iter()
            .all(|f| f.status == LfsFileStatus::MissingObject)
    );

    // Local-only checkout refuses because objects are missing from cache.
    let local_prev = preview_lfs_pull_or_checkout(
        &runner,
        &handle,
        &consumer,
        Some(&consumer),
        &git_dir,
        &common_dir,
        &env,
        &follow,
        "origin",
        None,
        Some(&["one.bin".into()]),
        "localOnly",
    )
    .await
    .unwrap();
    let miss_res = execute_lfs_checkout_or_pull(
        &runner,
        &handle,
        &consumer,
        &consumer,
        &git_dir,
        &common_dir,
        &env,
        &follow,
        LfsCheckoutMode::LocalOnly,
        Some("origin"),
        None,
        Some(&["one.bin".into()]),
        &local_prev.snapshot_id,
        "t-miss",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(!miss_res.succeeded);
    assert_eq!(miss_res.error_kind, Some(LfsErrorKind::ObjectMissing));
    assert_eq!(miss_res.files_still_pointer, 1);

    // Fetch downloads one.bin into cache WITHOUT modifying the working tree.
    let mut progress_events = 0usize;
    let fetch_res = lfs_fetch(
        &runner,
        &consumer,
        &env,
        &follow,
        "origin",
        None,
        &["one.bin".into()],
        "t-fetch",
        LFS_STALL_TIMEOUT,
        None,
        |_| progress_events += 1,
    )
    .await
    .unwrap();
    assert!(fetch_res.succeeded);
    assert!(progress_events > 0);
    let (_, ptr_check) = inspect_pointer_file(&consumer.join("one.bin")).unwrap();
    assert_eq!(
        ptr_check.status,
        LfsPointerStatus::Valid,
        "fetch must not touch worktree"
    );

    // Selected checkout materializes ONLY one.bin (two.bin remains pointer).
    let sel_prev = preview_lfs_pull_or_checkout(
        &runner,
        &handle,
        &consumer,
        Some(&consumer),
        &git_dir,
        &common_dir,
        &env,
        &follow,
        "origin",
        None,
        Some(&["one.bin".into()]),
        "localOnly",
    )
    .await
    .unwrap();
    let chk_res = execute_lfs_checkout_or_pull(
        &runner,
        &handle,
        &consumer,
        &consumer,
        &git_dir,
        &common_dir,
        &env,
        &follow,
        LfsCheckoutMode::LocalOnly,
        Some("origin"),
        None,
        Some(&["one.bin".into()]),
        &sel_prev.snapshot_id,
        "t-chk",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(chk_res.succeeded);
    assert_eq!(fs::read(consumer.join("one.bin")).unwrap(), data_v2);
    assert_eq!(
        inspect_pointer_file(&consumer.join("two.bin"))
            .unwrap()
            .1
            .status,
        LfsPointerStatus::Valid
    );

    // Protect user-deleted file and user-modified file during Pull!
    fs::remove_file(consumer.join("two.bin")).unwrap();
    fs::write(consumer.join("one.bin"), b"user-local-edit").unwrap();
    let pull_prev = preview_lfs_pull_or_checkout(
        &runner,
        &handle,
        &consumer,
        Some(&consumer),
        &git_dir,
        &common_dir,
        &env,
        &follow,
        "origin",
        None,
        None,
        "fetchAndCheckout",
    )
    .await
    .unwrap();
    assert_eq!(pull_prev.protected_deleted_paths, vec!["two.bin"]);
    assert_eq!(pull_prev.eligible_paths, vec!["dir [1],name.bin"]);
    let pull_res = execute_lfs_checkout_or_pull(
        &runner,
        &handle,
        &consumer,
        &consumer,
        &git_dir,
        &common_dir,
        &env,
        &follow,
        LfsCheckoutMode::FetchAndCheckout,
        Some("origin"),
        None,
        None,
        &pull_prev.snapshot_id,
        "t-pull",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(pull_res.succeeded);
    assert!(
        !consumer.join("two.bin").exists(),
        "deleted file must not be restored"
    );
    assert_eq!(
        fs::read(consumer.join("one.bin")).unwrap(),
        b"user-local-edit"
    );
    assert_eq!(
        fs::read(consumer.join("dir [1],name.bin")).unwrap(),
        data_special,
        "special bracket/comma file must check out cleanly"
    );

    // Fetch historical v1 object into cache without overwriting worktree!
    let hist_fetch = fetch_historical_lfs_object(
        &runner,
        &consumer,
        &env,
        &follow,
        "origin",
        &commit_v1,
        "one.bin",
        &oid_v1,
        "t-hist",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(hist_fetch.succeeded);
    assert_eq!(
        fs::read(consumer.join("one.bin")).unwrap(),
        b"user-local-edit"
    );

    // Verify file detail includes pointer/attributes/proxy/cache metadata.
    let detail = get_lfs_file_detail(
        &runner,
        &handle,
        &consumer,
        Some(&consumer),
        &git_dir,
        &common_dir,
        &env,
        "dir [1],name.bin",
        "origin",
        &follow,
    )
    .await
    .unwrap();
    assert!(detail.local_cache_present);
    assert!(detail.endpoint_display.is_some());

    // Error classification checks against real MockLfsServer responses using a fresh repo per status
    // (git-lfs caches `lfs.<url>.access=basic` in .git/config after a 401/403!).
    for (idx, (behavior, expected)) in [
        (LfsServerBehavior::Quota507, LfsErrorKind::QuotaExceeded),
        (
            LfsServerBehavior::RequireAuth401,
            LfsErrorKind::AuthenticationFailed,
        ),
        (
            LfsServerBehavior::Forbidden403,
            LfsErrorKind::AuthenticationFailed,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let err_consumer = tmp.path().join(format!("err-consumer-{idx}"));
        let err_clone = Command::new("git")
            .args([
                "clone",
                "-q",
                &git_server.url_for("origin.git"),
                &err_consumer.to_string_lossy(),
            ])
            .env("GIT_LFS_SKIP_SMUDGE", "1")
            .env("LC_ALL", "C")
            .output()
            .unwrap();
        assert!(err_clone.status.success());
        configure_test_identity(&err_consumer);
        run_git_lfs(&err_consumer, &["install", "--local"]);
        run_git(
            &err_consumer,
            &["config", "remote.origin.lfsurl", &lfs_server.endpoint_url()],
        );
        let (_, _, _, err_env) = env_for(&runner, &err_consumer, probe.clone()).await;

        lfs_server.set_behavior(behavior);
        let err_res = lfs_fetch(
            &runner,
            &err_consumer,
            &err_env,
            &follow,
            "origin",
            Some(&commit_v1),
            &["one.bin".into()],
            "t-err",
            Duration::from_secs(5),
            None,
            |_| {},
        )
        .await
        .unwrap();
        assert!(!err_res.succeeded, "expected failure for {behavior:?}");
        assert_eq!(
            err_res.error_kind,
            Some(expected),
            "unexpected error_kind for {behavior:?}; message={:?}; last_log={:?}",
            err_res.message,
            logs.list().first().and_then(|e| e.stderr_preview.clone())
        );
        assert!(!err_res.message.contains("mocksecret123"));
    }

    // Stall timeout & active cancel using a fresh uncached repo!
    let err_consumer = tmp.path().join("err-consumer-stall");
    let err_clone = Command::new("git")
        .args([
            "clone",
            "-q",
            &git_server.url_for("origin.git"),
            &err_consumer.to_string_lossy(),
        ])
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("LC_ALL", "C")
        .output()
        .unwrap();
    assert!(err_clone.status.success());
    configure_test_identity(&err_consumer);
    run_git_lfs(&err_consumer, &["install", "--local"]);
    run_git(
        &err_consumer,
        &["config", "remote.origin.lfsurl", &lfs_server.endpoint_url()],
    );
    let (_, _, _, err_env) = env_for(&runner, &err_consumer, probe.clone()).await;

    // Stall timeout & active cancel!
    lfs_server.set_behavior(LfsServerBehavior::Stall);
    let (tx, rx) = watch::channel(false);
    let cancel_task = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let _ = tx.send(true);
    });
    let cancelled = lfs_fetch(
        &runner,
        &err_consumer,
        &err_env,
        &follow,
        "origin",
        None,
        &[],
        "t-cancel",
        Duration::from_secs(10),
        Some(rx),
        |_| {},
    )
    .await
    .unwrap();
    let _ = cancel_task.await;
    assert!(cancelled.cancelled);

    let timed_out = lfs_fetch(
        &runner,
        &err_consumer,
        &err_env,
        &follow,
        "origin",
        None,
        &[],
        "t-to",
        Duration::from_millis(400),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(!timed_out.succeeded);
    assert_eq!(timed_out.error_kind, Some(LfsErrorKind::NetworkTimeout));
}

#[tokio::test]
async fn lfs_worktree_custom_storage_and_1000_files_plus_100mib_bounded_read() {
    if !require_git_lfs_or_skip(
        "lfs_worktree_custom_storage_and_1000_files_plus_100mib_bounded_read",
    ) {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let repo_dir = tmp.path().join("repo");
    init_work_repo(&repo_dir, true);
    run_git_lfs(&repo_dir, &["install", "--local"]);

    // Custom lfs.storage outside .git/lfs
    let custom_storage = tmp.path().join("custom-lfs-store");
    run_git(
        &repo_dir,
        &["config", "lfs.storage", &custom_storage.to_string_lossy()],
    );
    fs::write(
        repo_dir.join(".gitattributes"),
        "*.bin filter=lfs diff=lfs merge=lfs -text\n",
    )
    .unwrap();
    run_git(&repo_dir, &["add", ".gitattributes"]);

    // Generate 1,000 pointer files directly via git fast-import / hash-object (instant!).
    let mut index_lines = String::new();
    for i in 0..1000 {
        let oid = format!("{i:064x}");
        let ptr = format!(
            "version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize {}\n",
            1024 + i
        );
        let blob_out = Command::new("git")
            .current_dir(&repo_dir)
            .args(["hash-object", "-w", "--stdin"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut c| {
                use std::io::Write;
                c.stdin.take().unwrap().write_all(ptr.as_bytes())?;
                c.wait_with_output()
            })
            .unwrap();
        let blob_oid = String::from_utf8_lossy(&blob_out.stdout).trim().to_string();
        index_lines.push_str(&format!("100644 {blob_oid}\tfiles/item_{i:04}.bin\n"));
        if i < 5 {
            fs::create_dir_all(repo_dir.join("files")).unwrap();
            fs::write(repo_dir.join(format!("files/item_{i:04}.bin")), &ptr).unwrap();
        }
    }
    let idx_out = Command::new("git")
        .current_dir(&repo_dir)
        .args(["update-index", "--index-info"])
        .stdin(std::process::Stdio::piped())
        .output()
        .unwrap();
    let _ = idx_out;
    // Feed via stdin properly:
    let mut child = Command::new("git")
        .current_dir(&repo_dir)
        .args(["update-index", "--index-info"])
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    {
        use std::io::Write;
        child
            .stdin
            .take()
            .unwrap()
            .write_all(index_lines.as_bytes())
            .unwrap();
    }
    assert!(child.wait().unwrap().success());
    run_git(&repo_dir, &["commit", "-qm", "1000 lfs pointers"]);

    // Verify bounded read on a 100 MiB sparse/zero-filled binary file (never loaded into memory!).
    let big_path = repo_dir.join("large_100mib.bin");
    let big_file = fs::File::create(&big_path).unwrap();
    big_file.set_len(100 * 1024 * 1024).unwrap();
    let start_big = Instant::now();
    let (len, res) = inspect_pointer_file(&big_path).unwrap();
    assert_eq!(len, 100 * 1024 * 1024);
    assert_eq!(res.status, LfsPointerStatus::NotAPointer);
    assert!(start_big.elapsed() < Duration::from_secs(1));

    // Verify 1,000-file listing performance & custom storage detection.
    let (runner, _) = make_runner();
    let probe = detect_lfs_version(&runner, &repo_dir).await;
    let (handle, _, common_dir, env) = env_for(&runner, &repo_dir, probe.clone()).await;
    assert!(env.custom_storage_configured);
    assert!(
        env.lfs_storage_dir
            .as_deref()
            .unwrap()
            .contains("custom-lfs-store")
    );

    let t0 = Instant::now();
    let list = list_lfs_files(
        &runner,
        &handle,
        &repo_dir,
        Some(&repo_dir),
        &common_dir,
        &env,
    )
    .await
    .unwrap();
    let list_elapsed = t0.elapsed();
    // 1000 committed pointers + 1 untracked 100 MiB file matching *.bin
    assert_eq!(list.total_count, 1001);
    assert!(
        list.files
            .iter()
            .any(|f| f.path == "large_100mib.bin" && f.status == LfsFileStatus::UntrackedNew)
    );
    eprintln!(
        "PERF: 1000+1 LFS files listed in {list_elapsed:?} (json={})",
        list.used_json_output
    );

    // Linked worktree shares custom lfs.storage and common directory!
    let wt_dir = tmp.path().join("linked-wt");
    let wt_out = Command::new("git")
        .current_dir(&repo_dir)
        .args([
            "worktree",
            "add",
            "-q",
            "-b",
            "wt-lfs",
            &wt_dir.to_string_lossy(),
        ])
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("LC_ALL", "C")
        .output()
        .unwrap();
    assert!(
        wt_out.status.success(),
        "worktree add failed: {}",
        String::from_utf8_lossy(&wt_out.stderr)
    );
    let (_, _, wt_common, wt_env) = env_for(&runner, &wt_dir, probe).await;
    assert!(wt_env.is_linked_worktree);
    assert_eq!(wt_common, common_dir);
    assert_eq!(wt_env.lfs_storage_dir, env.lfs_storage_dir);

    let _ = Arc::new(CommandLogStore::new());
}

#[tokio::test]
async fn lfs_audit_regressions_same_basename_scoping_no_remote_and_subdir_attrs() {
    if !require_git_lfs_or_skip(
        "lfs_audit_regressions_same_basename_scoping_no_remote_and_subdir_attrs",
    ) {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let git_root = tmp.path().join("git-http");
    let _bare = init_bare_repo(&git_root, "origin.git");
    let git_server = common::MockGitHttpServer::start(git_root);
    let lfs_server = MockLfsServer::start(tmp.path().join("lfs-objects"));

    // 1. Producer with same-basename files at root, sub/, deep/sub/, plus special leading '#' and comma.
    let producer = tmp.path().join("producer");
    init_work_repo(&producer, true);
    run_git_lfs(&producer, &["install", "--local"]);
    run_git(
        &producer,
        &["remote", "add", "origin", &git_server.url_for("origin.git")],
    );
    run_git(
        &producer,
        &["config", "remote.origin.lfsurl", &lfs_server.endpoint_url()],
    );
    run_git_lfs(&producer, &["track", "*.bin"]);

    fs::create_dir_all(producer.join("sub")).unwrap();
    fs::create_dir_all(producer.join("deep/sub")).unwrap();
    let root_bytes = b"root-a-payload-\x001111".to_vec();
    let sub_bytes = b"sub-a-payload-\x0022222".to_vec();
    let deep_bytes = b"deep-a-payload-\x00333333".to_vec();
    let hash_bytes = b"hash-payload-\x004444444".to_vec();
    let comma_bytes = b"comma-payload-\x0055555555".to_vec();
    let root_oid = sha256_bytes(&root_bytes);
    let sub_oid = sha256_bytes(&sub_bytes);
    let deep_oid = sha256_bytes(&deep_bytes);

    fs::write(producer.join("a.bin"), &root_bytes).unwrap();
    fs::write(producer.join("sub/a.bin"), &sub_bytes).unwrap();
    fs::write(producer.join("deep/sub/a.bin"), &deep_bytes).unwrap();
    fs::write(producer.join("#hash.bin"), &hash_bytes).unwrap();
    fs::write(producer.join("dir,comma.bin"), &comma_bytes).unwrap();
    run_git(
        &producer,
        &[
            "add",
            ".gitattributes",
            "a.bin",
            "sub/a.bin",
            "deep/sub/a.bin",
            "#hash.bin",
            "dir,comma.bin",
        ],
    );
    run_git(&producer, &["commit", "-qm", "same basename lfs files"]);

    let (runner, _) = make_runner();
    let follow = ProxyConfigResolution::Valid(tine_git::cli::proxy::ProxyConfig::follow_system());
    let (_tx, rx) = tokio::sync::oneshot::channel();
    tine_git::cli::network::sync_with_proxy(
        &runner,
        &producer,
        &SyncAction::Push {
            remote: "origin".into(),
            local: "main".into(),
            branch: "main".into(),
            set_upstream: true,
        },
        &follow,
        rx,
        |_| {},
    )
    .await
    .unwrap();

    // Consumer with smudge skipped so all 5 files start as pointers.
    let consumer = tmp.path().join("consumer");
    let out = Command::new("git")
        .args([
            "clone",
            "-q",
            &git_server.url_for("origin.git"),
            &consumer.to_string_lossy(),
        ])
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("LC_ALL", "C")
        .output()
        .unwrap();
    assert!(out.status.success());
    configure_test_identity(&consumer);
    run_git_lfs(&consumer, &["install", "--local"]);
    run_git(
        &consumer,
        &["config", "remote.origin.lfsurl", &lfs_server.endpoint_url()],
    );

    let probe = detect_lfs_version(&runner, &consumer).await;
    let (handle, git_dir, common_dir, env) = env_for(&runner, &consumer, probe.clone()).await;
    let media_dir = Path::new(env.local_media_dir.as_deref().unwrap());

    // A. Selective fetch of root `a.bin` MUST NOT download `sub/a.bin` or `deep/sub/a.bin`.
    let fetch_root = lfs_fetch(
        &runner,
        &consumer,
        &env,
        &follow,
        "origin",
        None,
        &["a.bin".into()],
        "t-fetch-root",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(fetch_root.succeeded);
    assert!(tine_git::lfs::local_object_cache_size(media_dir, "sha256", &root_oid).is_some());
    assert!(
        tine_git::lfs::local_object_cache_size(media_dir, "sha256", &sub_oid).is_none(),
        "selective fetch of root a.bin must NOT fetch sub/a.bin"
    );
    assert!(
        tine_git::lfs::local_object_cache_size(media_dir, "sha256", &deep_oid).is_none(),
        "selective fetch of root a.bin must NOT fetch deep/sub/a.bin"
    );

    // Fetch all objects into local cache so sub/a.bin & deep/sub/a.bin ARE cached,
    // then verify selective checkout of `a.bin` STILL does not materialize `sub/a.bin` or `deep/sub/a.bin`!
    let fetch_all = lfs_fetch(
        &runner,
        &consumer,
        &env,
        &follow,
        "origin",
        None,
        &[],
        "t-fetch-all",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(fetch_all.succeeded);
    assert!(tine_git::lfs::local_object_cache_size(media_dir, "sha256", &sub_oid).is_some());

    let root_prev = preview_lfs_pull_or_checkout(
        &runner,
        &handle,
        &consumer,
        Some(&consumer),
        &git_dir,
        &common_dir,
        &env,
        &follow,
        "origin",
        None,
        Some(&["a.bin".into()]),
        "localOnly",
    )
    .await
    .unwrap();
    let root_chk = execute_lfs_checkout_or_pull(
        &runner,
        &handle,
        &consumer,
        &consumer,
        &git_dir,
        &common_dir,
        &env,
        &follow,
        LfsCheckoutMode::LocalOnly,
        Some("origin"),
        None,
        Some(&["a.bin".into()]),
        &root_prev.snapshot_id,
        "t-chk-root",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(root_chk.succeeded);
    assert_eq!(fs::read(consumer.join("a.bin")).unwrap(), root_bytes);
    assert_eq!(
        inspect_pointer_file(&consumer.join("sub/a.bin"))
            .unwrap()
            .1
            .status,
        LfsPointerStatus::Valid,
        "checking out root a.bin MUST leave sub/a.bin as an untouched pointer"
    );
    assert_eq!(
        inspect_pointer_file(&consumer.join("deep/sub/a.bin"))
            .unwrap()
            .1
            .status,
        LfsPointerStatus::Valid,
        "checking out root a.bin MUST leave deep/sub/a.bin as an untouched pointer"
    );

    // B. Selective checkout of `sub/a.bin` and `#hash.bin` leaves `deep/sub/a.bin` untouched!
    let sub_prev = preview_lfs_pull_or_checkout(
        &runner,
        &handle,
        &consumer,
        Some(&consumer),
        &git_dir,
        &common_dir,
        &env,
        &follow,
        "origin",
        None,
        Some(&["sub/a.bin".into(), "#hash.bin".into()]),
        "localOnly",
    )
    .await
    .unwrap();
    let sub_chk = execute_lfs_checkout_or_pull(
        &runner,
        &handle,
        &consumer,
        &consumer,
        &git_dir,
        &common_dir,
        &env,
        &follow,
        LfsCheckoutMode::LocalOnly,
        Some("origin"),
        None,
        Some(&["sub/a.bin".into(), "#hash.bin".into()]),
        &sub_prev.snapshot_id,
        "t-chk-sub",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(sub_chk.succeeded);
    assert_eq!(fs::read(consumer.join("sub/a.bin")).unwrap(), sub_bytes);
    assert_eq!(fs::read(consumer.join("#hash.bin")).unwrap(), hash_bytes);
    assert_eq!(
        inspect_pointer_file(&consumer.join("deep/sub/a.bin"))
            .unwrap()
            .1
            .status,
        LfsPointerStatus::Valid,
        "checking out sub/a.bin MUST leave deep/sub/a.bin untouched"
    );

    // C. Preview of selective FetchAndCheckout on an uncached comma-path blocks consistently.
    let comma_consumer = tmp.path().join("comma-consumer");
    let out2 = Command::new("git")
        .args([
            "clone",
            "-q",
            &git_server.url_for("origin.git"),
            &comma_consumer.to_string_lossy(),
        ])
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("LC_ALL", "C")
        .output()
        .unwrap();
    assert!(out2.status.success());
    configure_test_identity(&comma_consumer);
    run_git_lfs(&comma_consumer, &["install", "--local"]);
    run_git(
        &comma_consumer,
        &["config", "remote.origin.lfsurl", &lfs_server.endpoint_url()],
    );
    let (ch, cg, cc, cenv) = env_for(&runner, &comma_consumer, probe.clone()).await;
    let comma_prev = preview_lfs_pull_or_checkout(
        &runner,
        &ch,
        &comma_consumer,
        Some(&comma_consumer),
        &cg,
        &cc,
        &cenv,
        &follow,
        "origin",
        None,
        Some(&["dir,comma.bin".into()]),
        "fetchAndCheckout",
    )
    .await
    .unwrap();
    assert!(!comma_prev.allowed);
    assert!(
        comma_prev
            .block_reason
            .as_deref()
            .is_some_and(|r| r.contains("','"))
    );

    // D. Repo without any remote returns None endpoint (never echoes "origin") and
    //    preview_track_rule for `*.dat` counts nested tracked files.
    let local_only = tmp.path().join("local-only");
    init_work_repo(&local_only, true);
    run_git_lfs(&local_only, &["install", "--local"]);
    fs::create_dir_all(local_only.join("nested")).unwrap();
    fs::write(local_only.join("nested/data.dat"), b"raw-nested-data").unwrap();
    run_git(&local_only, &["add", "nested/data.dat"]);
    run_git(&local_only, &["commit", "-qm", "nested dat"]);

    let (lh, lg, lc, lenv) = env_for(&runner, &local_only, probe).await;
    let track_nested = preview_track_rule(&runner, &local_only, &lg, &lc, "*.dat", false, false)
        .await
        .unwrap();
    assert_eq!(
        track_nested.affected_tracked_count, 1,
        "unslashed *.dat preview must match nested/data.dat"
    );
    assert_eq!(track_nested.affected_tracked_files, vec!["nested/data.dat"]);

    let detail_no_remote = get_lfs_file_detail(
        &runner,
        &lh,
        &local_only,
        Some(&local_only),
        &lg,
        &lc,
        &lenv,
        "nested/data.dat",
        "origin",
        &follow,
    )
    .await
    .unwrap();
    assert_eq!(
        detail_no_remote.endpoint_display, None,
        "repo without remotes must not echo 'origin' as an endpoint"
    );
    assert!(detail_no_remote.proxy_info.limitation.is_none());

    // E. Subdirectory .gitattributes (without root .gitattributes) enriches status with LFS metadata
    //    and appears in list_lfs_rules even when untracked.
    fs::write(
        local_only.join("nested/.gitattributes"),
        "*.dat filter=lfs diff=lfs merge=lfs -text\n",
    )
    .unwrap();
    fs::write(local_only.join("nested/new.dat"), b"new-untracked-dat").unwrap();
    let rules_sub = list_lfs_rules(&runner, Some(&local_only), &lg, &lc)
        .await
        .unwrap();
    assert!(
        rules_sub
            .rules
            .iter()
            .any(|r| r.source_path == "nested/.gitattributes" && r.pattern == "*.dat")
    );
    let mut status = tine_git::cli::status::get_status(&runner, &local_only)
        .await
        .unwrap();
    tine_git::lfs::quick_enrich_status_with_lfs(&runner, &local_only, Some(&lc), &mut status).await;
    assert!(
        status
            .untracked
            .iter()
            .any(|e| e.path == "nested/new.dat" && e.is_lfs),
        "status enrichment must detect LFS files tracked by subdirectory .gitattributes"
    );
}
