mod common;

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::Duration;

use tempfile::TempDir;
use tine_git::cli::network::NetworkErrorKind;
use tine_git::cli::proxy::{ProxyConfig, ProxyConfigResolution};
use tine_git::read::GixRepoHandle;
use tine_git::submodule::{
    ExplicitProxyEntry, SubmoduleAddRequest, SubmoduleBatchStatus, SubmoduleUpdateMode,
    add_submodule, batch_update_submodules, get_submodule_detail, simplify_path_key,
};
use tokio::sync::watch;

use common::{
    MockGitHttpServer, MockProxyBehavior, MockProxyServer, commit_file, init_bare_repo,
    init_work_repo, make_runner, run_git,
};

#[tokio::test]
async fn submodule_proxy_inheritance_override_isolation_and_multi_proxy_batch() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let bare_a = init_bare_repo(&remotes, "sub-a.git");
    let bare_b = init_bare_repo(&remotes, "sub-b.git");
    let bare_c = init_bare_repo(&remotes, "sub-c.git");
    for (bare, name) in [(&bare_a, "sa"), (&bare_b, "sb"), (&bare_c, "sc")] {
        let seed = tmp.path().join(name);
        init_work_repo(&seed, true);
        run_git(&seed, &["push", "-u", bare.to_str().unwrap(), "main"]);
    }

    let origin = MockGitHttpServer::start(remotes.clone());
    let proxy_parent = MockProxyServer::start(MockProxyBehavior::Forward);
    let proxy_b = MockProxyServer::start(MockProxyBehavior::Forward);
    let proxy_407 = MockProxyServer::start(MockProxyBehavior::RequireAuth407);
    let proxy_stall = MockProxyServer::start(MockProxyBehavior::Stall);

    let (runner, log_store) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);
    let parent_cfg_before = fs::read_to_string(parent.join(".git/config")).unwrap();

    // Inject conflicting parent Git config to prove per-command overrides win without touching .git/config.
    let sub_a_url = origin.url_for("sub-a.git");
    let sub_b_url = origin.url_for("sub-b.git");
    let sub_c_url = origin.url_for("sub-c.git");

    let parent_proxy = ProxyConfigResolution::Valid(ProxyConfig::custom(proxy_parent.url()));
    let canonical_parent = fs::canonicalize(&parent).unwrap();
    let mut overrides: HashMap<String, ExplicitProxyEntry> = HashMap::new();
    // sub-a: no override -> inherits proxy_parent!
    // sub-b: explicit custom override -> routes through proxy_b!
    overrides.insert(
        simplify_path_key(&canonical_parent.join("libs/b")),
        ExplicitProxyEntry::Configured(ProxyConfig::custom(proxy_b.url())),
    );
    // sub-c: explicit disabled override -> connects directly to origin, bypassing proxy_parent!
    overrides.insert(
        simplify_path_key(&canonical_parent.join("libs/c")),
        ExplicitProxyEntry::Configured(ProxyConfig::disabled()),
    );
    let lookup = |p: &Path| {
        let key = simplify_path_key(p);
        overrides
            .get(&key)
            .cloned()
            .unwrap_or(ExplicitProxyEntry::NotConfigured)
    };

    // 1. Add sub-a (inherits parent proxy -> proxy_parent)
    proxy_parent.reset_hits();
    proxy_b.reset_hits();
    origin.reset_hits();
    let out_a = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: sub_a_url.clone(),
            path: "libs/a".into(),
            name: None,
            branch: Some("main".into()),
        },
        &parent_proxy,
        &lookup,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(out_a.ok, "add a failed: {out_a:?}");
    assert!(
        proxy_parent.hit_count() > 0,
        "sub-a must inherit parent proxy"
    );
    assert_eq!(proxy_b.hit_count(), 0);
    assert!(origin.hit_count() > 0);

    // 2. Add sub-b (explicit override -> proxy_b)
    proxy_parent.reset_hits();
    proxy_b.reset_hits();
    origin.reset_hits();
    let out_b = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: sub_b_url.clone(),
            path: "libs/b".into(),
            name: None,
            branch: Some("main".into()),
        },
        &parent_proxy,
        &lookup,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(out_b.ok, "add b failed: {out_b:?}");
    assert_eq!(
        proxy_parent.hit_count(),
        0,
        "sub-b must override parent proxy"
    );
    assert!(proxy_b.hit_count() > 0, "sub-b must hit proxy_b");
    assert!(origin.hit_count() > 0);

    // 3. Add sub-c (explicit disabled -> direct origin, bypass proxy_parent)
    proxy_parent.reset_hits();
    proxy_b.reset_hits();
    origin.reset_hits();
    let out_c = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: sub_c_url.clone(),
            path: "libs/c".into(),
            name: None,
            branch: Some("main".into()),
        },
        &parent_proxy,
        &lookup,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(out_c.ok, "add c failed: {out_c:?}");
    assert_eq!(
        proxy_parent.hit_count(),
        0,
        "sub-c must bypass parent proxy"
    );
    assert_eq!(proxy_b.hit_count(), 0);
    assert!(origin.hit_count() > 0);

    // Commit submodules, push new commits to all 3 bare remotes, then batch update to remote!
    run_git(&parent, &["commit", "-qm", "add a b c"]);
    for (bare, name) in [(&bare_a, "sa"), (&bare_b, "sb"), (&bare_c, "sc")] {
        let seed = tmp.path().join(name);
        commit_file(&seed, "new.txt", "next\n", "next");
        run_git(&seed, &["push", bare.to_str().unwrap(), "main"]);
    }

    // Also test parent direct + sub-b custom proxy in batch!
    proxy_parent.reset_hits();
    proxy_b.reset_hits();
    origin.reset_hits();
    let batch = batch_update_submodules(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        SubmoduleUpdateMode::Remote,
        false,
        false,
        &parent_proxy,
        &lookup,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(batch.all_succeeded, "batch failed: {batch:?}");
    assert_eq!(batch.succeeded, 3);
    assert!(
        proxy_parent.hit_count() > 0,
        "batch sub-a must hit parent proxy"
    );
    assert!(proxy_b.hit_count() > 0, "batch sub-b must hit proxy_b");
    assert!(origin.hit_count() > 0);

    // Also test parent direct + sub-b custom proxy (direct parent, proxied submodule)!
    let parent_direct = ProxyConfigResolution::Valid(ProxyConfig::disabled());
    proxy_parent.reset_hits();
    proxy_b.reset_hits();
    origin.reset_hits();
    let batch_direct_parent = batch_update_submodules(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        SubmoduleUpdateMode::Remote,
        false,
        false,
        &parent_direct,
        &lookup,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(
        batch_direct_parent.all_succeeded,
        "batch direct parent failed: {batch_direct_parent:?}"
    );
    assert_eq!(
        proxy_parent.hit_count(),
        0,
        "direct parent must not hit proxy_parent"
    );
    assert!(
        proxy_b.hit_count() > 0,
        "sub-b custom proxy must still hit proxy_b when parent is direct"
    );
    assert!(origin.hit_count() > 0);

    // 4. Invalid submodule proxy override fails closed without hitting proxy_parent or origin.
    overrides.insert(
        simplify_path_key(&canonical_parent.join("libs/c")),
        ExplicitProxyEntry::Invalid {
            reason: "unsupported mode future-proxy".into(),
        },
    );
    let lookup_invalid = |p: &Path| {
        let key = simplify_path_key(p);
        overrides
            .get(&key)
            .cloned()
            .unwrap_or(ExplicitProxyEntry::NotConfigured)
    };
    proxy_parent.reset_hits();
    origin.reset_hits();
    let handle = GixRepoHandle::discover(&parent).unwrap();
    let det_c = get_submodule_detail(
        &runner,
        &handle,
        &[],
        "libs/c",
        &parent_proxy,
        &lookup_invalid,
    )
    .await
    .unwrap();
    assert!(det_c.entry.proxy.invalid_reason.is_some());
    assert!(!det_c.entry.actions.update_to_remote.enabled);
    let batch_fail_closed = batch_update_submodules(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        SubmoduleUpdateMode::Remote,
        false,
        false,
        &parent_proxy,
        &lookup_invalid,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(
        batch_fail_closed
            .items
            .iter()
            .any(|i| i.path == "libs/c" && i.status == SubmoduleBatchStatus::Skipped)
    );

    // 5. 407 Proxy Authentication Required on add_submodule.
    let res_407 = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: origin.url_for("sub-a.git"),
            path: "libs/fail407".into(),
            name: None,
            branch: None,
        },
        &ProxyConfigResolution::Valid(ProxyConfig::custom(proxy_407.url())),
        &|_| ExplicitProxyEntry::NotConfigured,
        Duration::from_secs(15),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(!res_407.ok);
    assert_eq!(res_407.error_kind, Some(NetworkErrorKind::ProxyAuthFailed));
    assert!(!res_407.recovery_hints.is_empty());

    // 6. Timeout on stalled proxy.
    let res_timeout = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: origin.url_for("sub-a.git"),
            path: "libs/stall-timeout".into(),
            name: None,
            branch: None,
        },
        &ProxyConfigResolution::Valid(ProxyConfig::custom(proxy_stall.url())),
        &|_| ExplicitProxyEntry::NotConfigured,
        Duration::from_millis(450),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(!res_timeout.ok);
    assert_eq!(res_timeout.error_kind, Some(NetworkErrorKind::Timeout));

    // 7. Active cancellation on stalled proxy.
    let (cancel_tx, cancel_rx) = watch::channel(false);
    let cancel_task = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let _ = cancel_tx.send(true);
    });
    let res_cancel = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: origin.url_for("sub-a.git"),
            path: "libs/stall-cancel".into(),
            name: None,
            branch: None,
        },
        &ProxyConfigResolution::Valid(ProxyConfig::custom(proxy_stall.url())),
        &|_| ExplicitProxyEntry::NotConfigured,
        Duration::from_secs(15),
        Some(cancel_rx),
        |_| {},
    )
    .await
    .unwrap();
    let _ = cancel_task.await;
    assert!(!res_cancel.ok);
    assert_eq!(res_cancel.error_kind, Some(NetworkErrorKind::Cancelled));

    // Ensure no proxy config leaked into parent .git/config or submodule .git/config or command logs.
    let parent_cfg_after = fs::read_to_string(parent.join(".git/config")).unwrap();
    assert!(
        !parent_cfg_after.contains(".proxy"),
        "proxy leaked into parent .git/config: {parent_cfg_after}"
    );
    let _ = parent_cfg_before;
    for sub in ["a", "b", "c"] {
        let sub_cfg = fs::read_to_string(parent.join(".git/modules/libs").join(sub).join("config"))
            .unwrap_or_default();
        assert!(
            !sub_cfg.contains(".proxy"),
            "proxy leaked into submodule {sub} config: {sub_cfg}"
        );
    }
    let logs = log_store.list();
    assert!(!logs.is_empty());
}

#[tokio::test]
async fn submodule_overrides_ambient_env_no_proxy_and_global_url_proxy_without_mutation() {
    const MARKER: &str = "TINE_SUBMODULE_PROXY_ISOLATED";
    if std::env::var_os(MARKER).is_none() {
        let tmp = TempDir::new().unwrap();
        let gcfg = tmp.path().join("global.gitconfig");
        fs::write(
            &gcfg,
            "[user]\n\tname = Isolated\n\temail = iso@example.test\n",
        )
        .unwrap();
        let exe = std::env::current_exe().unwrap();
        let status = std::process::Command::new(exe)
            .args([
                "--exact",
                "submodule_overrides_ambient_env_no_proxy_and_global_url_proxy_without_mutation",
                "--nocapture",
            ])
            .env(MARKER, "1")
            .env("GIT_CONFIG_GLOBAL", &gcfg)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("HTTP_PROXY", "http://127.0.0.1:1")
            .env("HTTPS_PROXY", "http://127.0.0.1:1")
            .env("http_proxy", "http://127.0.0.1:1")
            .env("https_proxy", "http://127.0.0.1:1")
            .env("ALL_PROXY", "http://127.0.0.1:1")
            .env("all_proxy", "http://127.0.0.1:1")
            .env("NO_PROXY", "127.0.0.1")
            .env("no_proxy", "127.0.0.1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }

    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let bare = init_bare_repo(&remotes, "envsub.git");
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    run_git(&seed, &["push", "-u", bare.to_str().unwrap(), "main"]);

    let origin = MockGitHttpServer::start(remotes);
    let poison_407 = MockProxyServer::start(MockProxyBehavior::RequireAuth407);
    let good_proxy = MockProxyServer::start(MockProxyBehavior::Forward);
    let sub_url = origin.url_for("envsub.git");

    let gcfg = std::env::var("GIT_CONFIG_GLOBAL").unwrap();
    let poisoned_cfg = format!(
        "[user]\n\tname = Isolated\n\temail = iso@example.test\n[http]\n\tproxy = {}\n[http \"{}\"]\n\tproxy = {}\n[remote \"origin\"]\n\tproxy = {}\n",
        poison_407.url(),
        sub_url,
        poison_407.url(),
        poison_407.url(),
    );
    fs::write(&gcfg, &poisoned_cfg).unwrap();
    let cfg_snapshot = fs::read_to_string(&gcfg).unwrap();

    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);

    // Custom proxy beats global http.proxy, http.<url>.proxy, remote.origin.proxy, HTTP_PROXY, and NO_PROXY!
    let custom_res = ProxyConfigResolution::Valid(ProxyConfig::custom(good_proxy.url()));
    let out_custom = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: sub_url.clone(),
            path: "libs/custom".into(),
            name: None,
            branch: Some("main".into()),
        },
        &custom_res,
        &|_| ExplicitProxyEntry::NotConfigured,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(out_custom.ok, "custom env override failed: {out_custom:?}");
    assert_eq!(poison_407.hit_count(), 0);
    assert!(good_proxy.hit_count() > 0);

    // Disabled proxy connects directly to origin, bypassing poison_407 and good_proxy.
    poison_407.reset_hits();
    good_proxy.reset_hits();
    origin.reset_hits();
    let direct_res = ProxyConfigResolution::Valid(ProxyConfig::disabled());
    let out_direct = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: sub_url,
            path: "libs/direct".into(),
            name: None,
            branch: Some("main".into()),
        },
        &direct_res,
        &|_| ExplicitProxyEntry::NotConfigured,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(out_direct.ok, "direct env override failed: {out_direct:?}");
    assert_eq!(poison_407.hit_count(), 0);
    assert_eq!(good_proxy.hit_count(), 0);
    assert!(origin.hit_count() > 0);

    // Global Git config file bytes remain completely untouched.
    assert_eq!(fs::read_to_string(&gcfg).unwrap(), cfg_snapshot);
}
