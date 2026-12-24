#[path = "common/mod.rs"]
mod common;
#[path = "common/lfs_server.rs"]
mod lfs_server;

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;
use std::time::Duration;

use common::{
    MockGitHttpServer, MockProxyBehavior, MockProxyServer, configure_test_identity, init_bare_repo,
    init_work_repo, make_runner, run_git,
};
use lfs_server::{MockLfsServer, require_git_lfs_or_skip};
use sha2::{Digest, Sha256};
use tine_git::cli::network::SyncAction;
use tine_git::cli::proxy::{ProxyConfig, ProxyConfigResolution};
use tine_git::lfs::{
    LFS_STALL_TIMEOUT, LfsErrorKind, detect_lfs_version, inspect_lfs_env, lfs_fetch,
};
use tine_git::read::GixRepoHandle;
use tine_git::worktree::canonical_common_dir;

fn sha256_bytes(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Offline forwarding proxy that maps synthetic non-loopback test hostnames
/// (`*.internal.test:<port>`) onto `127.0.0.1:<port>` so real `git-lfs` Go
/// HTTP clients (which bypass proxies for `127.0.0.1`/`localhost`) actually
/// route through the proxy during offline CI tests.
struct AliasForwardProxy {
    addr: SocketAddr,
    hits: Arc<AtomicUsize>,
    api_forwarded: Arc<AtomicUsize>,
    storage_forwarded: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
}

impl AliasForwardProxy {
    fn start(api_port: u16, storage_port: u16) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let api_forwarded = Arc::new(AtomicUsize::new(0));
        let storage_forwarded = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let hits_t = Arc::clone(&hits);
        let api_t = Arc::clone(&api_forwarded);
        let store_t = Arc::clone(&storage_forwarded);
        let stop_t = Arc::clone(&stop);

        thread::spawn(move || {
            while !stop_t.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut client, _)) => {
                        let _ = client.set_nonblocking(false);
                        let _ = client.set_read_timeout(Some(Duration::from_secs(10)));
                        let hits = Arc::clone(&hits_t);
                        let api_f = Arc::clone(&api_t);
                        let store_f = Arc::clone(&store_t);
                        thread::spawn(move || {
                            let mut buf = Vec::new();
                            let mut chunk = [0u8; 16 * 1024];
                            let header_end = loop {
                                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                    break pos + 4;
                                }
                                let Ok(n) = client.read(&mut chunk) else {
                                    return;
                                };
                                if n == 0 {
                                    return;
                                }
                                buf.extend_from_slice(&chunk[..n]);
                            };
                            let head = String::from_utf8_lossy(&buf[..header_end - 4]).into_owned();
                            let mut lines = head.lines();
                            let Some(req_line) = lines.next() else {
                                return;
                            };
                            let mut parts = req_line.split_whitespace();
                            let (Some(method), Some(target)) = (parts.next(), parts.next()) else {
                                return;
                            };
                            let mut headers = Vec::new();
                            let mut content_len = 0usize;
                            for l in lines {
                                if let Some((k, v)) = l.split_once(':') {
                                    let kl = k.trim().to_ascii_lowercase();
                                    if kl == "content-length" {
                                        content_len = v.trim().parse().unwrap_or(0);
                                    }
                                    if kl != "host"
                                        && kl != "connection"
                                        && kl != "proxy-connection"
                                    {
                                        headers.push((k.trim().to_string(), v.trim().to_string()));
                                    }
                                }
                            }
                            let mut body = buf[header_end..].to_vec();
                            while body.len() < content_len {
                                let Ok(n) = client.read(&mut chunk) else {
                                    break;
                                };
                                if n == 0 {
                                    break;
                                }
                                body.extend_from_slice(&chunk[..n]);
                            }
                            body.truncate(content_len);

                            hits.fetch_add(1, Ordering::SeqCst);
                            let Some(rest) = target.strip_prefix("http://") else {
                                let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                                return;
                            };
                            let (host_port, path) = rest
                                .split_once('/')
                                .map(|(h, p)| (h, format!("/{p}")))
                                .unwrap_or((rest, "/".into()));
                            let port: u16 = host_port
                                .rsplit_once(':')
                                .and_then(|(_, p)| p.parse().ok())
                                .unwrap_or(80);
                            if port == api_port {
                                api_f.fetch_add(1, Ordering::SeqCst);
                            } else if port == storage_port {
                                store_f.fetch_add(1, Ordering::SeqCst);
                            }
                            let upstream_addr = format!("127.0.0.1:{port}");
                            let Ok(mut upstream) = TcpStream::connect(&upstream_addr) else {
                                let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                                return;
                            };
                            let mut out =
                                format!("{method} {path} HTTP/1.1\r\nHost: {upstream_addr}\r\n");
                            for (k, v) in headers {
                                out.push_str(&format!("{k}: {v}\r\n"));
                            }
                            out.push_str("Connection: close\r\n\r\n");
                            if upstream.write_all(out.as_bytes()).is_err() {
                                return;
                            }
                            if !body.is_empty() && upstream.write_all(&body).is_err() {
                                return;
                            }
                            let mut resp = Vec::new();
                            let _ = upstream.read_to_end(&mut resp);
                            let _ = client.write_all(&resp);
                            let _ = client.shutdown(std::net::Shutdown::Both);
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            addr,
            hits,
            api_forwarded,
            storage_forwarded,
            stop,
        }
    }

    fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    fn hit_count(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    fn api_hits(&self) -> usize {
        self.api_forwarded.load(Ordering::SeqCst)
    }

    fn storage_hits(&self) -> usize {
        self.storage_forwarded.load(Ordering::SeqCst)
    }

    fn reset(&self) {
        self.hits.store(0, Ordering::SeqCst);
        self.api_forwarded.store(0, Ordering::SeqCst);
        self.storage_forwarded.store(0, Ordering::SeqCst);
    }
}

impl Drop for AliasForwardProxy {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn clone_with_skip_smudge(url: &str, dest: &Path) {
    let out = Command::new("git")
        .args(["clone", "-q", url, &dest.to_string_lossy()])
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("LC_ALL", "C")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "clone failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    configure_test_identity(dest);
    let init = Command::new("git")
        .current_dir(dest)
        .args(["lfs", "install", "--local"])
        .output()
        .unwrap();
    assert!(init.status.success());
}

#[tokio::test]
async fn lfs_proxy_modes_route_distinct_endpoint_and_prevent_bypass() {
    if !require_git_lfs_or_skip("lfs_proxy_modes_route_distinct_endpoint_and_prevent_bypass") {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let git_root = tmp.path().join("http-root");
    init_bare_repo(&git_root, "repo.git");
    let git_server = MockGitHttpServer::start(git_root);
    let lfs_server = MockLfsServer::start(tmp.path().join("lfs-objects"));
    // Use a distinct non-loopback hostname for the separate object storage server
    // so Go's httpproxy routes BOTH Batch API and object upload/download through the proxy.
    lfs_server.set_storage_host(Some("storage.internal.test".into()));

    let proxy_a =
        AliasForwardProxy::start(lfs_server.api_addr.port(), lfs_server.storage_addr.port());
    let proxy_b =
        AliasForwardProxy::start(lfs_server.api_addr.port(), lfs_server.storage_addr.port());
    let proxy_407 = MockProxyServer::start(MockProxyBehavior::RequireAuth407);

    // Non-loopback LFS endpoint hostname so Go's httpproxy does NOT bypass the proxy.
    let alias_lfs_url = format!(
        "http://lfs.internal.test:{}/lfs",
        lfs_server.api_addr.port()
    );
    let alias_git_url = format!(
        "http://git.internal.test:{}/repo.git",
        git_server.addr.port()
    );

    // Push via real git-lfs pre-push hook with custom proxy_a AND poisoned http.<alias_lfs_url>.proxy=proxy_b!
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    assert!(
        Command::new("git")
            .current_dir(&seed)
            .args(["lfs", "install", "--local"])
            .output()
            .unwrap()
            .status
            .success()
    );
    run_git(&seed, &["remote", "add", "origin", &alias_git_url]);
    run_git(&seed, &["config", "remote.origin.lfsurl", &alias_lfs_url]);
    run_git(
        &seed,
        &[
            "config",
            &format!("http.{alias_lfs_url}.proxy"),
            &proxy_b.url(),
        ],
    );
    assert!(
        Command::new("git")
            .current_dir(&seed)
            .args(["lfs", "track", "*.bin"])
            .output()
            .unwrap()
            .status
            .success()
    );
    let payload = b"proxy-verified-lfs-payload-\x00\x01\x02\x03".to_vec();
    let oid = sha256_bytes(&payload);
    fs::write(seed.join("blob.bin"), &payload).unwrap();
    run_git(&seed, &["add", ".gitattributes", "blob.bin"]);
    run_git(&seed, &["commit", "-qm", "seed lfs"]);

    let (runner, logs) = make_runner();
    let custom_a = ProxyConfigResolution::Valid(ProxyConfig::custom(proxy_a.url()));
    let (_tx, rx) = tokio::sync::oneshot::channel();
    tine_git::cli::network::sync_with_proxy(
        &runner,
        &seed,
        &SyncAction::Push {
            remote: "origin".into(),
            local: "main".into(),
            branch: "main".into(),
            set_upstream: true,
        },
        &custom_a,
        rx,
        |_| {},
    )
    .await
    .unwrap();
    assert!(lfs_server.has_object(&oid));
    assert!(
        proxy_a.api_hits() >= 1,
        "git-lfs pre-push batch API must route through proxy_a (overriding poisoned http.<lfs_url>.proxy)"
    );
    assert!(
        proxy_a.storage_hits() >= 1,
        "git-lfs pre-push object PUT to distinct storage host must also route through proxy_a"
    );
    assert_eq!(
        proxy_b.hit_count(),
        0,
        "poisoned proxy_b must receive zero hits during custom proxy push"
    );

    // Prepare 3 independent consumers (all poisoned with proxy_b in local .git/config).
    let repo_custom = tmp.path().join("custom");
    let repo_direct = tmp.path().join("direct");
    let repo_follow = tmp.path().join("follow");
    for d in [&repo_custom, &repo_direct, &repo_follow] {
        clone_with_skip_smudge(&git_server.url_for("repo.git"), d);
        run_git(d, &["config", "http.proxy", &proxy_b.url()]);
        run_git(
            d,
            &[
                "config",
                &format!("http.{alias_lfs_url}.proxy"),
                &proxy_b.url(),
            ],
        );
    }
    run_git(
        &repo_custom,
        &["config", "remote.origin.lfsurl", &alias_lfs_url],
    );
    run_git(
        &repo_follow,
        &["config", "remote.origin.lfsurl", &alias_lfs_url],
    );
    // Direct test uses loopback endpoint to prove success without proxy_b!
    run_git(
        &repo_direct,
        &["config", "remote.origin.lfsurl", &lfs_server.endpoint_url()],
    );
    run_git(
        &repo_direct,
        &[
            "config",
            &format!("http.{}.proxy", lfs_server.endpoint_url()),
            &proxy_b.url(),
        ],
    );

    let probe = detect_lfs_version(&runner, &repo_custom).await;
    let load_env = |dir: &Path| {
        let p = dir.to_path_buf();
        let runner = runner.clone();
        let probe = probe.clone();
        async move {
            let h = GixRepoHandle::discover(&p).unwrap();
            let gd = fs::canonicalize(h.git_dir()).unwrap();
            let cd = canonical_common_dir(&gd);
            inspect_lfs_env(&runner, &h, &p, &gd, &cd, false, false, gd != cd, probe)
                .await
                .unwrap()
        }
    };

    let env_custom = load_env(&repo_custom).await;
    let env_direct = load_env(&repo_direct).await;
    let env_follow = load_env(&repo_follow).await;
    let cfg_bytes_before = fs::read(repo_custom.join(".git/config")).unwrap();

    // 1. Custom mode hits proxy_a for LFS batch API (NOT poisoned proxy_b), even under NO_PROXY='*'!
    proxy_a.reset();
    proxy_b.reset();
    lfs_server.reset_hits();
    let res_custom = lfs_fetch(
        &runner,
        &repo_custom,
        &env_custom,
        &custom_a,
        "origin",
        None,
        &[],
        "p-custom",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(
        res_custom.succeeded,
        "custom proxy fetch failed: {}",
        res_custom.message
    );
    assert!(
        proxy_a.api_hits() >= 1,
        "expected LFS batch API through proxy_a"
    );
    assert!(
        proxy_a.storage_hits() >= 1,
        "expected LFS object GET on distinct storage host through proxy_a"
    );
    assert_eq!(
        proxy_b.hit_count(),
        0,
        "custom mode must override poisoned proxy_b"
    );
    assert!(lfs_server.api_hit_count() >= 1);
    assert!(lfs_server.storage_hit_count() >= 1);
    assert_eq!(
        fs::read(repo_custom.join(".git/config")).unwrap(),
        cfg_bytes_before,
        "repo .git/config must never be mutated"
    );

    // 2. Disabled mode bypasses proxy_b completely and fetches directly!
    lfs_server.set_storage_host(None);
    proxy_a.reset();
    proxy_b.reset();
    lfs_server.reset_hits();
    let disabled = ProxyConfigResolution::Valid(ProxyConfig::disabled());
    let res_direct = lfs_fetch(
        &runner,
        &repo_direct,
        &env_direct,
        &disabled,
        "origin",
        None,
        &[],
        "p-direct",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(
        res_direct.succeeded,
        "direct fetch failed: {}",
        res_direct.message
    );
    assert_eq!(proxy_a.hit_count(), 0);
    assert_eq!(
        proxy_b.hit_count(),
        0,
        "disabled mode must bypass poisoned proxy_b"
    );
    assert!(lfs_server.api_hit_count() >= 1);
    assert!(lfs_server.storage_hit_count() >= 1);

    // 3. Disabled mode on non-loopback endpoint also sends 0 hits to poisoned proxy_b!
    lfs_server.set_storage_host(Some("storage.internal.test".into()));
    let repo_direct_alias = tmp.path().join("direct-alias");
    clone_with_skip_smudge(&git_server.url_for("repo.git"), &repo_direct_alias);
    run_git(
        &repo_direct_alias,
        &["config", "remote.origin.lfsurl", &alias_lfs_url],
    );
    run_git(
        &repo_direct_alias,
        &[
            "config",
            &format!("http.{alias_lfs_url}.proxy"),
            &proxy_b.url(),
        ],
    );
    let env_direct_alias = load_env(&repo_direct_alias).await;
    proxy_b.reset();
    let res_da = lfs_fetch(
        &runner,
        &repo_direct_alias,
        &env_direct_alias,
        &disabled,
        "origin",
        None,
        &[],
        "p-direct-alias",
        Duration::from_secs(5),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(!res_da.succeeded);
    assert_eq!(
        proxy_b.hit_count(),
        0,
        "disabled mode must NOT route non-loopback LFS through poisoned proxy_b"
    );

    // 4. Follow system respects ambient NO_PROXY='*' (bypasses proxy_b) or inherits proxy_b when NO_PROXY is unset.
    proxy_b.reset();
    let follow = ProxyConfigResolution::Valid(ProxyConfig::follow_system());
    let no_proxy_active = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .is_ok_and(|v| v == "*");
    let res_follow = lfs_fetch(
        &runner,
        &repo_follow,
        &env_follow,
        &follow,
        "origin",
        None,
        &[],
        "p-follow",
        LFS_STALL_TIMEOUT,
        None,
        |_| {},
    )
    .await
    .unwrap();
    if no_proxy_active {
        assert!(!res_follow.succeeded);
        assert_eq!(
            proxy_b.hit_count(),
            0,
            "followSystem must honor ambient NO_PROXY='*'"
        );
    } else {
        assert!(
            res_follow.succeeded,
            "followSystem fetch failed: {}",
            res_follow.message
        );
        assert!(proxy_b.api_hits() >= 1, "followSystem must inherit proxy_b");
        assert!(
            proxy_b.storage_hits() >= 1,
            "followSystem must also route distinct storage host through proxy_b"
        );
    }

    // 5. Invalid saved proxy config blocks HTTP(S) LFS transfer (fail closed).
    let invalid = ProxyConfigResolution::Invalid {
        reason: "corrupt proxy entry".into(),
    };
    let blocked = lfs_fetch(
        &runner,
        &repo_custom,
        &env_custom,
        &invalid,
        "origin",
        None,
        &[],
        "p-invalid",
        Duration::from_secs(5),
        None,
        |_| {},
    )
    .await;
    assert!(blocked.is_err());

    // 6. Proxy 407 is classified accurately on non-loopback endpoint and leaks no secrets.
    let auth_proxy = ProxyConfigResolution::Valid(ProxyConfig::custom(proxy_407.url()));
    let repo_407 = tmp.path().join("r407");
    clone_with_skip_smudge(&git_server.url_for("repo.git"), &repo_407);
    run_git(
        &repo_407,
        &["config", "remote.origin.lfsurl", &alias_lfs_url],
    );
    let env_407 = load_env(&repo_407).await;
    let res_407 = lfs_fetch(
        &runner,
        &repo_407,
        &env_407,
        &auth_proxy,
        "origin",
        None,
        &[],
        "p-407",
        Duration::from_secs(5),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(!res_407.succeeded);
    assert_eq!(res_407.error_kind, Some(LfsErrorKind::ProxyAuthFailed));

    // Verify signed query secret never appears in command log entries.
    for entry in logs.list() {
        assert!(!entry.command.contains("mocksecret123"));
        if let Some(err) = entry.stderr_preview {
            assert!(!err.contains("mocksecret123"));
        }
    }
}
