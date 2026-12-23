use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;
use std::time::Duration;

use tempfile::TempDir;
use tine_git::cli::network::{
    NetworkErrorKind, ProxyTestRequest, SyncAction, sync_with_proxy, test_proxy_connection,
    test_proxy_connection_with_timeout,
};
use tine_git::cli::proxy::{
    PROXY_ENV_VARS, ProxyConfig, ProxyConfigResolution, RemoteTransport, build_proxy_command_spec,
};
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::error::{ErrorCode, GitError};
use tokio::sync::{oneshot, watch};

fn run_git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {:?} failed: stdout={} stderr={}",
        args,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn make_runner() -> (GitCommandRunner, Arc<CommandLogStore>) {
    let store = Arc::new(CommandLogStore::new());
    let runner = GitCommandRunner::new(PathBuf::from("git"), Arc::clone(&store));
    (runner, store)
}

fn init_bare_repo(root: &Path, name: &str) -> PathBuf {
    let bare = root.join(name);
    fs::create_dir_all(&bare).unwrap();
    run_git(&bare, &["init", "--bare", "-q", "-b", "main"]);
    run_git(&bare, &["config", "http.receivepack", "true"]);
    run_git(&bare, &["config", "http.uploadpack", "true"]);
    bare
}

fn init_work_repo(path: &Path, with_commit: bool) {
    fs::create_dir_all(path).unwrap();
    run_git(path, &["init", "-q", "-b", "main"]);
    run_git(path, &["config", "user.name", "Tine Proxy Test"]);
    run_git(path, &["config", "user.email", "tine-proxy@example.test"]);
    if with_commit {
        fs::write(path.join("readme.txt"), "hello proxy\n").unwrap();
        run_git(path, &["add", "readme.txt"]);
        run_git(path, &["commit", "-qm", "initial commit"]);
    }
}

struct ParsedHttpRequest {
    method: String,
    target: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn read_http_request(stream: &mut TcpStream) -> Option<ParsedHttpRequest> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > 256 * 1024 {
            return None;
        }
    };
    let head_str = String::from_utf8_lossy(&buf[..header_end - 4]);
    let mut lines = head_str.lines();
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    let mut body = buf[header_end..].to_vec();
    while body.len() < content_length {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_length);
    Some(ParsedHttpRequest {
        method,
        target,
        headers,
        body,
    })
}

fn cgi_response_to_http(cgi_bytes: &[u8]) -> Vec<u8> {
    let sep = cgi_bytes
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| (pos, 4))
        .or_else(|| {
            cgi_bytes
                .windows(2)
                .position(|w| w == b"\n\n")
                .map(|pos| (pos, 2))
        });
    let Some((head_end, sep_len)) = sep else {
        return b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec();
    };
    let head = String::from_utf8_lossy(&cgi_bytes[..head_end]);
    let body = &cgi_bytes[head_end + sep_len..];
    let mut status_line = "200 OK".to_string();
    let mut headers_out = Vec::new();
    for line in head.lines() {
        let trimmed = line.trim_end_matches('\r');
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.eq_ignore_ascii_case("Status") {
                status_line = v.trim().to_string();
            } else {
                headers_out.push(format!("{}: {}", k.trim(), v.trim()));
            }
        }
    }
    let mut out = format!("HTTP/1.1 {status_line}\r\n");
    for h in headers_out {
        out.push_str(&h);
        out.push_str("\r\n");
    }
    out.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    ));
    let mut bytes = out.into_bytes();
    bytes.extend_from_slice(body);
    bytes
}

struct MockGitHttpServer {
    addr: SocketAddr,
    hits: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
}

impl MockGitHttpServer {
    fn start(project_root: PathBuf) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let hits_task = Arc::clone(&hits);
        let stop_task = Arc::clone(&stop);
        thread::spawn(move || {
            while !stop_task.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let root = project_root.clone();
                        let hits = Arc::clone(&hits_task);
                        thread::spawn(move || {
                            let Some(req) = read_http_request(&mut stream) else {
                                return;
                            };
                            hits.fetch_add(1, Ordering::SeqCst);
                            let (path_info, query_string) = req
                                .target
                                .split_once('?')
                                .map(|(p, q)| (p.to_string(), q.to_string()))
                                .unwrap_or_else(|| (req.target.clone(), String::new()));
                            let content_type =
                                req.headers.get("content-type").cloned().unwrap_or_default();
                            let mut cmd = Command::new("git");
                            cmd.arg("http-backend");
                            cmd.env("GIT_PROJECT_ROOT", &root)
                                .env("GIT_HTTP_EXPORT_ALL", "1")
                                .env("REQUEST_METHOD", &req.method)
                                .env("PATH_INFO", &path_info)
                                .env("QUERY_STRING", &query_string)
                                .env("CONTENT_LENGTH", req.body.len().to_string())
                                .env("REMOTE_ADDR", "127.0.0.1")
                                .env("LC_ALL", "C")
                                .stdin(Stdio::piped())
                                .stdout(Stdio::piped())
                                .stderr(Stdio::null());
                            if !content_type.is_empty() {
                                cmd.env("CONTENT_TYPE", &content_type);
                            }
                            let mut child = cmd.spawn().expect("spawn git-http-backend");
                            if !req.body.is_empty()
                                && let Some(mut stdin) = child.stdin.take()
                            {
                                let _ = stdin.write_all(&req.body);
                            }
                            let output = child.wait_with_output().expect("wait git-http-backend");
                            let response = cgi_response_to_http(&output.stdout);
                            let _ = stream.write_all(&response);
                            let _ = stream.shutdown(std::net::Shutdown::Both);
                        });
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        Self { addr, hits, stop }
    }

    fn url_for(&self, repo_name: &str) -> String {
        format!("http://{}/{repo_name}", self.addr)
    }

    fn hit_count(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    fn reset_hits(&self) {
        self.hits.store(0, Ordering::SeqCst);
    }
}

impl Drop for MockGitHttpServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

enum MockProxyBehavior {
    Forward,
    RequireAuth407,
    Stall,
}

struct MockProxyServer {
    addr: SocketAddr,
    hits: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
}

impl MockProxyServer {
    fn start(behavior: MockProxyBehavior) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let hits_task = Arc::clone(&hits);
        let stop_task = Arc::clone(&stop);
        let behavior = Arc::new(behavior);
        thread::spawn(move || {
            while !stop_task.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut client, _)) => {
                        let _ = client.set_nonblocking(false);
                        let hits = Arc::clone(&hits_task);
                        let stop_conn = Arc::clone(&stop_task);
                        let behavior = Arc::clone(&behavior);
                        thread::spawn(move || {
                            let Some(req) = read_http_request(&mut client) else {
                                return;
                            };
                            hits.fetch_add(1, Ordering::SeqCst);
                            match behavior.as_ref() {
                                MockProxyBehavior::RequireAuth407 => {
                                    let resp = "HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"TineCorp\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                                    let _ = client.write_all(resp.as_bytes());
                                    let _ = client.shutdown(std::net::Shutdown::Both);
                                }
                                MockProxyBehavior::Stall => {
                                    for _ in 0..100 {
                                        if stop_conn.load(Ordering::Relaxed) {
                                            break;
                                        }
                                        thread::sleep(Duration::from_millis(50));
                                    }
                                }
                                MockProxyBehavior::Forward => {
                                    let Some(rest) = req.target.strip_prefix("http://") else {
                                        let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                                        return;
                                    };
                                    let (host_port, path) = rest
                                        .split_once('/')
                                        .map(|(h, p)| (h, format!("/{p}")))
                                        .unwrap_or((rest, "/".into()));
                                    let Ok(mut upstream) = TcpStream::connect(host_port) else {
                                        let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                                        return;
                                    };
                                    let mut forward = format!(
                                        "{} {} HTTP/1.1\r\nHost: {host_port}\r\n",
                                        req.method, path
                                    );
                                    for (k, v) in &req.headers {
                                        if k != "host"
                                            && k != "proxy-connection"
                                            && k != "connection"
                                        {
                                            forward.push_str(&format!("{k}: {v}\r\n"));
                                        }
                                    }
                                    forward.push_str("Connection: close\r\n\r\n");
                                    if upstream.write_all(forward.as_bytes()).is_err() {
                                        return;
                                    }
                                    if !req.body.is_empty()
                                        && upstream.write_all(&req.body).is_err()
                                    {
                                        return;
                                    }
                                    let mut resp = Vec::new();
                                    let _ = upstream.read_to_end(&mut resp);
                                    let _ = client.write_all(&resp);
                                    let _ = client.shutdown(std::net::Shutdown::Both);
                                }
                            }
                        });
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        Self { addr, hits, stop }
    }

    fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    fn hit_count(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    fn reset_hits(&self) {
        self.hits.store(0, Ordering::SeqCst);
    }
}

impl Drop for MockProxyServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn snapshot_repo_state(repo: &Path) -> Vec<String> {
    vec![
        run_git(repo, &["rev-parse", "--verify", "HEAD"]),
        run_git(repo, &["status", "--porcelain"]),
        run_git(repo, &["show-ref"]),
        fs::read_to_string(repo.join(".git/config")).unwrap_or_default(),
    ]
}

#[tokio::test]
async fn proxy_modes_override_git_configs_and_never_mutate_config_files() {
    if run_in_clean_env("proxy_modes_override_git_configs_and_never_mutate_config_files") {
        return;
    }
    let tmp = TempDir::new().unwrap();
    let remote_root = tmp.path().join("remotes");
    let bare = init_bare_repo(&remote_root, "app.git");
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    run_git(&seed, &["push", bare.to_str().unwrap(), "main"]);

    let origin = MockGitHttpServer::start(remote_root);
    let proxy_default = MockProxyServer::start(MockProxyBehavior::Forward);
    let proxy_custom = MockProxyServer::start(MockProxyBehavior::Forward);

    let repo = tmp.path().join("work");
    init_work_repo(&repo, true);
    let url = origin.url_for("app.git");
    run_git(&repo, &["remote", "add", "origin", &url]);
    // Configure local http.proxy, http.<url>.proxy, and remote.<name>.proxy to proxy_default.
    run_git(&repo, &["config", "http.proxy", &proxy_default.url()]);
    run_git(
        &repo,
        &["config", &format!("http.{url}.proxy"), &proxy_default.url()],
    );
    run_git(
        &repo,
        &["config", "remote.origin.proxy", &proxy_default.url()],
    );

    let config_before = fs::read_to_string(repo.join(".git/config")).unwrap();
    let state_before = snapshot_repo_state(&repo);
    let (runner, _logs) = make_runner();

    // 1. Follow mode inherits existing Git proxy config.
    let follow_res = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::follow_system(),
        },
        None,
    )
    .await
    .unwrap();
    assert!(follow_res.ok, "follow mode failed: {follow_res:?}");
    assert!(!follow_res.empty_repository);
    assert!(!follow_res.proxy_applied);
    assert!(proxy_default.hit_count() > 0);
    assert_eq!(proxy_custom.hit_count(), 0);
    assert!(origin.hit_count() > 0);

    // 2. Disabled mode bypasses http.proxy, http.<url>.proxy, and remote.<name>.proxy.
    proxy_default.reset_hits();
    proxy_custom.reset_hits();
    origin.reset_hits();
    let disabled_res = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::disabled(),
        },
        None,
    )
    .await
    .unwrap();
    assert!(disabled_res.ok, "disabled mode failed: {disabled_res:?}");
    assert!(disabled_res.proxy_applied);
    assert_eq!(
        proxy_default.hit_count(),
        0,
        "disabled mode must bypass default proxy"
    );
    assert_eq!(proxy_custom.hit_count(), 0);
    assert!(origin.hit_count() > 0);

    // 3. Custom mode routes through proxy_custom even when URL/remote proxies point elsewhere.
    proxy_default.reset_hits();
    proxy_custom.reset_hits();
    origin.reset_hits();
    let custom_res = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::custom(proxy_custom.url()),
        },
        None,
    )
    .await
    .unwrap();
    assert!(custom_res.ok, "custom mode failed: {custom_res:?}");
    assert!(custom_res.proxy_applied);
    assert_eq!(
        custom_res.proxy_url_display.as_deref(),
        Some(proxy_custom.url().as_str())
    );
    assert_eq!(
        proxy_default.hit_count(),
        0,
        "custom mode must override local proxy configs"
    );
    assert!(
        proxy_custom.hit_count() > 0,
        "custom mode must hit specified proxy"
    );
    assert!(origin.hit_count() > 0);

    // 4. Subsequent change takes effect immediately on the next operation.
    proxy_default.reset_hits();
    proxy_custom.reset_hits();
    let disabled_again = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::disabled(),
        },
        None,
    )
    .await
    .unwrap();
    assert!(disabled_again.ok);
    assert_eq!(proxy_custom.hit_count(), 0);
    assert_eq!(proxy_default.hit_count(), 0);

    // 5. ls-remote never mutates HEAD, refs, status, or .git/config.
    let config_after = fs::read_to_string(repo.join(".git/config")).unwrap();
    assert_eq!(config_before, config_after);
    assert_eq!(state_before, snapshot_repo_state(&repo));
}

#[tokio::test]
async fn concurrent_repos_keep_proxy_and_direct_paths_isolated() {
    let tmp = TempDir::new().unwrap();
    let remote_root = tmp.path().join("remotes");
    let bare_a = init_bare_repo(&remote_root, "a.git");
    let bare_b = init_bare_repo(&remote_root, "b.git");
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    run_git(&seed, &["push", bare_a.to_str().unwrap(), "main"]);
    run_git(&seed, &["push", bare_b.to_str().unwrap(), "main"]);

    let origin = MockGitHttpServer::start(remote_root);
    let proxy_a = MockProxyServer::start(MockProxyBehavior::Forward);
    let proxy_b = MockProxyServer::start(MockProxyBehavior::Forward);

    let repo_a = tmp.path().join("repo-a");
    let repo_b = tmp.path().join("repo-b");
    let repo_c = tmp.path().join("repo-c");
    init_work_repo(&repo_a, true);
    init_work_repo(&repo_b, true);
    init_work_repo(&repo_c, true);
    run_git(
        &repo_a,
        &["remote", "add", "origin", &origin.url_for("a.git")],
    );
    run_git(
        &repo_b,
        &["remote", "add", "origin", &origin.url_for("b.git")],
    );
    run_git(
        &repo_c,
        &["remote", "add", "origin", &origin.url_for("a.git")],
    );
    run_git(&repo_c, &["config", "remote.origin.proxy", &proxy_a.url()]);

    let (runner, _) = make_runner();
    let (_tx_a, rx_a) = oneshot::channel();
    let (_tx_b, rx_b) = oneshot::channel();
    let (_tx_c, rx_c) = oneshot::channel();

    let action_a = SyncAction::Fetch {
        remote: "origin".into(),
    };
    let action_b = SyncAction::Fetch {
        remote: "origin".into(),
    };
    let action_c = SyncAction::Fetch {
        remote: "origin".into(),
    };
    let cfg_a = ProxyConfigResolution::Valid(ProxyConfig::custom(proxy_a.url()));
    let cfg_b = ProxyConfigResolution::Valid(ProxyConfig::custom(proxy_b.url()));
    let cfg_c = ProxyConfigResolution::Valid(ProxyConfig::disabled());

    let (res_a, res_b, res_c) = tokio::join!(
        sync_with_proxy(&runner, &repo_a, &action_a, &cfg_a, rx_a, |_| {}),
        sync_with_proxy(&runner, &repo_b, &action_b, &cfg_b, rx_b, |_| {}),
        sync_with_proxy(&runner, &repo_c, &action_c, &cfg_c, rx_c, |_| {}),
    );
    assert!(res_a.is_ok(), "repo_a fetch failed: {res_a:?}");
    assert!(res_b.is_ok(), "repo_b fetch failed: {res_b:?}");
    assert!(res_c.is_ok(), "repo_c fetch failed: {res_c:?}");
    assert!(proxy_a.hit_count() > 0);
    assert!(proxy_b.hit_count() > 0);
    assert!(origin.hit_count() >= 3);
}

#[tokio::test]
async fn fetch_pull_push_work_through_custom_proxy_and_empty_repo_succeeds() {
    let tmp = TempDir::new().unwrap();
    let remote_root = tmp.path().join("remotes");
    let _empty_bare = init_bare_repo(&remote_root, "empty.git");

    let origin = MockGitHttpServer::start(remote_root);
    let proxy = MockProxyServer::start(MockProxyBehavior::Forward);
    let url = origin.url_for("empty.git");

    let repo_writer = tmp.path().join("writer");
    let repo_reader = tmp.path().join("reader");
    init_work_repo(&repo_writer, true);
    init_work_repo(&repo_reader, false);
    run_git(&repo_writer, &["remote", "add", "origin", &url]);
    run_git(&repo_reader, &["remote", "add", "origin", &url]);

    let (runner, _) = make_runner();
    let proxy_cfg = ProxyConfig::custom(proxy.url());
    let proxy_res = ProxyConfigResolution::Valid(proxy_cfg.clone());

    // Empty remote repository reports connection success with empty_repository = true.
    let empty_test = test_proxy_connection(
        &runner,
        &repo_writer,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: proxy_cfg,
        },
        None,
    )
    .await
    .unwrap();
    assert!(empty_test.ok, "empty repo test failed: {empty_test:?}");
    assert!(empty_test.empty_repository);
    assert!(proxy.hit_count() > 0);

    // Upload uses a different protocol from the fetch URL. Resolve pushurl
    // and its URL-specific proxy independently for both pushes.
    run_git(
        &repo_writer,
        &["remote", "set-url", "--push", "origin", &url],
    );
    run_git(
        &repo_writer,
        &["remote", "set-url", "origin", "git@127.0.0.1:unused.git"],
    );
    run_git(
        &repo_writer,
        &["config", &format!("http.{url}.proxy"), "http://127.0.0.1:1"],
    );

    // Push through custom proxy.
    proxy.reset_hits();
    let (_tx, rx) = oneshot::channel();
    sync_with_proxy(
        &runner,
        &repo_writer,
        &SyncAction::Push {
            remote: "origin".into(),
            local: "main".into(),
            branch: "main".into(),
            set_upstream: true,
        },
        &proxy_res,
        rx,
        |_| {},
    )
    .await
    .expect("push via custom proxy");
    assert!(proxy.hit_count() > 0);

    // Fetch through custom proxy into reader.
    proxy.reset_hits();
    let (_tx, rx) = oneshot::channel();
    sync_with_proxy(
        &runner,
        &repo_reader,
        &SyncAction::Fetch {
            remote: "origin".into(),
        },
        &proxy_res,
        rx,
        |_| {},
    )
    .await
    .expect("fetch via custom proxy");
    assert!(proxy.hit_count() > 0);
    run_git(
        &repo_reader,
        &["checkout", "-q", "-B", "main", "origin/main"],
    );

    // Add second commit on writer and push.
    fs::write(repo_writer.join("second.txt"), "two\n").unwrap();
    run_git(&repo_writer, &["add", "second.txt"]);
    run_git(&repo_writer, &["commit", "-qm", "second commit"]);
    let (_tx, rx) = oneshot::channel();
    sync_with_proxy(
        &runner,
        &repo_writer,
        &SyncAction::Push {
            remote: "origin".into(),
            local: "main".into(),
            branch: "main".into(),
            set_upstream: false,
        },
        &proxy_res,
        rx,
        |_| {},
    )
    .await
    .expect("second push via custom proxy");

    // Fast-forward pull through custom proxy.
    proxy.reset_hits();
    let (_tx, rx) = oneshot::channel();
    sync_with_proxy(
        &runner,
        &repo_reader,
        &SyncAction::Pull {
            remote: "origin".into(),
            local: "main".into(),
            branch: "main".into(),
        },
        &proxy_res,
        rx,
        |_| {},
    )
    .await
    .expect("pull via custom proxy");
    assert!(proxy.hit_count() > 0);
    assert_eq!(
        fs::read_to_string(repo_reader.join("second.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "two\n"
    );
}

#[tokio::test]
async fn classifies_proxy_failure_407_timeout_cancel_and_invalid_saved_config() {
    let tmp = TempDir::new().unwrap();
    let remote_root = tmp.path().join("remotes");
    let _bare = init_bare_repo(&remote_root, "app.git");
    let origin = MockGitHttpServer::start(remote_root);
    let proxy_407 = MockProxyServer::start(MockProxyBehavior::RequireAuth407);
    let proxy_stall = MockProxyServer::start(MockProxyBehavior::Stall);

    let repo = tmp.path().join("work");
    init_work_repo(&repo, true);
    run_git(
        &repo,
        &["remote", "add", "origin", &origin.url_for("app.git")],
    );
    let (runner, _) = make_runner();

    let closed_port = {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let conn_fail = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::custom(format!("http://127.0.0.1:{closed_port}")),
        },
        None,
    )
    .await
    .unwrap();
    assert!(!conn_fail.ok);
    assert_eq!(
        conn_fail.error_kind,
        Some(NetworkErrorKind::ProxyConnectionFailed)
    );

    // 407 Proxy Authentication Required.
    let auth_407 = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::custom(proxy_407.url()),
        },
        None,
    )
    .await
    .unwrap();
    assert!(!auth_407.ok);
    assert_eq!(auth_407.error_kind, Some(NetworkErrorKind::ProxyAuthFailed));
    assert!(proxy_407.hit_count() > 0);

    // A real HTTPS target produces CONNECT, not a plain HTTP GET. The
    // loopback proxy rejects it before a TLS handshake can take place.
    proxy_407.reset_hits();
    run_git(
        &repo,
        &["remote", "add", "secure", "https://127.0.0.1:1/private.git"],
    );
    let tunnel = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "secure".into(),
            proxy: ProxyConfig::custom(proxy_407.url()),
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        tunnel.error_kind,
        Some(NetworkErrorKind::ProxyAuthFailed),
        "{tunnel:?}"
    );
    assert!(proxy_407.hit_count() > 0);

    // Timeout on hanging proxy.
    let timed_out = test_proxy_connection_with_timeout(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::custom(proxy_stall.url()),
        },
        Duration::from_secs(2),
        None,
    )
    .await
    .unwrap();
    assert!(!timed_out.ok);
    assert_eq!(timed_out.error_kind, Some(NetworkErrorKind::Timeout));

    assert!(proxy_stall.hit_count() > 0);
    proxy_stall.reset_hits();

    // Active cancellation on hanging proxy.
    let (cancel_tx, cancel_rx) = watch::channel(false);
    let runner_clone = runner.clone();
    let repo_clone = repo.clone();
    let stall_url = proxy_stall.url();
    let task = tokio::spawn(async move {
        test_proxy_connection_with_timeout(
            &runner_clone,
            &repo_clone,
            &ProxyTestRequest {
                remote: "origin".into(),
                proxy: ProxyConfig::custom(stall_url),
            },
            Duration::from_secs(10),
            Some(cancel_rx),
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while proxy_stall.hit_count() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("git did not reach the hanging proxy");
    let _ = cancel_tx.send(true);
    let cancelled = task.await.unwrap().unwrap();
    assert!(!cancelled.ok);
    assert_eq!(cancelled.error_kind, Some(NetworkErrorKind::Cancelled));

    // Invalid saved proxy configuration must fail explicitly instead of falling back silently.
    let (_tx, rx) = oneshot::channel();
    let err = sync_with_proxy(
        &runner,
        &repo,
        &SyncAction::Fetch {
            remote: "origin".into(),
        },
        &ProxyConfigResolution::Invalid {
            reason: "unsupported mode".into(),
        },
        rx,
        |_| {},
    )
    .await
    .expect_err("invalid saved proxy must block HTTP sync");
    assert_eq!(err.to_serializable().code, ErrorCode::InvalidInput);
    assert!(matches!(err, GitError::InvalidInput { .. }));

    // Unconfigured remote names must be rejected (no arbitrary URL or flag injection).
    let err = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "http://127.0.0.1:9/evil.git".into(),
            proxy: ProxyConfig::follow_system(),
        },
        None,
    )
    .await
    .expect_err("unconfigured remote must be rejected");
    assert_eq!(err.to_serializable().code, ErrorCode::InvalidInput);
}

#[tokio::test]
async fn local_and_file_remotes_are_untouched_by_custom_proxy() {
    let tmp = TempDir::new().unwrap();
    let bare = init_bare_repo(tmp.path(), "local.git");
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    run_git(&seed, &["push", bare.to_str().unwrap(), "main"]);

    let repo = tmp.path().join("work");
    init_work_repo(&repo, true);
    run_git(&repo, &["remote", "add", "local", bare.to_str().unwrap()]);
    let file_url = {
        let raw = bare.to_string_lossy().replace('\\', "/");
        if raw.starts_with('/') {
            format!("file://{raw}")
        } else {
            format!("file:///{raw}")
        }
    };
    run_git(&repo, &["remote", "add", "file_remote", &file_url]);

    let (runner, _) = make_runner();
    let closed_port = {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let unreachable_proxy = ProxyConfig::custom(format!("http://127.0.0.1:{closed_port}"));

    for (name, expected_transport) in [
        ("local", RemoteTransport::Local),
        ("file_remote", RemoteTransport::File),
    ] {
        let res = test_proxy_connection(
            &runner,
            &repo,
            &ProxyTestRequest {
                remote: name.into(),
                proxy: unreachable_proxy.clone(),
            },
            None,
        )
        .await
        .unwrap();
        assert!(res.ok, "{name} should succeed unaffected: {res:?}");
        assert_eq!(res.transport, expected_transport);
        assert!(!res.proxy_applied);
        assert!(res.note.as_deref().unwrap_or("").contains("do not apply"));

        let (_tx, rx) = oneshot::channel();
        sync_with_proxy(
            &runner,
            &repo,
            &SyncAction::Fetch {
                remote: name.into(),
            },
            &ProxyConfigResolution::Valid(unreachable_proxy.clone()),
            rx,
            |_| {},
        )
        .await
        .expect("fetch on local/file remote must ignore HTTP proxy");
    }
}

// Only the child changes its environment. FollowSystem intentionally inherits
// NO_PROXY, so a developer's bypass list must not decide these fixtures' routes.
fn run_in_clean_env(test_name: &str) -> bool {
    if std::env::var("TINE_PROXY_ENV_CHILD").as_deref() == Ok(test_name) {
        return false;
    }
    let tmp = TempDir::new().unwrap();
    let global_cfg = tmp.path().join("global.gitconfig");
    fs::write(
        &global_cfg,
        "[user]\n\tname = Env Test\n\temail = env@example.test\n",
    )
    .unwrap();
    let global_before = fs::read_to_string(&global_cfg).unwrap();

    let mut child = Command::new(std::env::current_exe().unwrap());
    child
        .args(["--exact", test_name, "--nocapture"])
        .env("TINE_PROXY_ENV_CHILD", test_name)
        .env("GIT_CONFIG_GLOBAL", &global_cfg)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env_remove("GIT_CONFIG_COUNT")
        .env("HOME", tmp.path());
    for name in PROXY_ENV_VARS {
        child.env_remove(name);
    }
    let output = child.output().expect("spawn isolated proxy test");
    assert!(
        output.status.success(),
        "isolated proxy test failed: {}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        fs::read_to_string(&global_cfg).unwrap(),
        global_before,
        "global git config must remain byte-for-byte unchanged"
    );
    true
}

#[tokio::test]
async fn env_vars_and_isolated_global_config_are_respected_bypassed_and_unchanged() {
    if run_in_clean_env("env_vars_and_isolated_global_config_are_respected_bypassed_and_unchanged")
    {
        return;
    }
    let tmp = TempDir::new().unwrap();
    let remote_root = tmp.path().join("remotes");
    let bare = init_bare_repo(&remote_root, "env.git");
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    run_git(&seed, &["push", bare.to_str().unwrap(), "main"]);

    let origin = MockGitHttpServer::start(remote_root);
    let proxy_env = MockProxyServer::start(MockProxyBehavior::Forward);
    let proxy_custom = MockProxyServer::start(MockProxyBehavior::Forward);

    let global_cfg = PathBuf::from(std::env::var_os("GIT_CONFIG_GLOBAL").unwrap());
    let repo = tmp.path().join("work");
    init_work_repo(&repo, true);
    let url = origin.url_for("env.git");
    run_git(&repo, &["remote", "add", "origin", &url]);

    let mut cfg_text = fs::read_to_string(&global_cfg).unwrap();
    cfg_text.push_str(&format!("[http]\n\tproxy = {}\n", proxy_env.url()));
    fs::write(&global_cfg, &cfg_text).unwrap();
    let cfg_snapshot = cfg_text;

    let (runner, _) = make_runner();

    // Follow mode uses isolated global http.proxy -> proxy_env.
    let follow = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::follow_system(),
        },
        None,
    )
    .await
    .unwrap();
    assert!(follow.ok, "follow with global config failed: {follow:?}");
    assert!(proxy_env.hit_count() > 0);
    assert_eq!(proxy_custom.hit_count(), 0);

    // Disabled mode bypasses isolated global http.proxy completely.
    proxy_env.reset_hits();
    origin.reset_hits();
    let disabled = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::disabled(),
        },
        None,
    )
    .await
    .unwrap();
    assert!(disabled.ok, "disabled failed: {disabled:?}");
    assert_eq!(proxy_env.hit_count(), 0);
    assert!(origin.hit_count() > 0);

    // Custom mode routes through proxy_custom instead of global proxy_env.
    proxy_env.reset_hits();
    proxy_custom.reset_hits();
    let custom = test_proxy_connection(
        &runner,
        &repo,
        &ProxyTestRequest {
            remote: "origin".into(),
            proxy: ProxyConfig::custom(proxy_custom.url()),
        },
        None,
    )
    .await
    .unwrap();
    assert!(custom.ok, "custom failed: {custom:?}");
    assert_eq!(proxy_env.hit_count(), 0);
    assert!(proxy_custom.hit_count() > 0);

    // A bypass list is honored in follow mode but ignored by explicit modes.
    proxy_env.reset_hits();
    let direct = Command::new("git")
        .current_dir(&repo)
        .args(["ls-remote", "--", "origin"])
        .env("no_proxy", "*")
        .env("NO_PROXY", "*")
        .output()
        .unwrap();
    assert!(direct.status.success());
    assert_eq!(proxy_env.hit_count(), 0);

    // Verify NO_PROXY + HTTP_PROXY + HTTPS_PROXY + ALL_PROXY env override behavior directly.
    let spec_custom =
        build_proxy_command_spec(&ProxyConfig::custom(proxy_custom.url()), "origin", true).unwrap();
    let spec_disabled = build_proxy_command_spec(&ProxyConfig::disabled(), "origin", true).unwrap();
    for (spec, expect_custom, label) in [
        (spec_custom, true, "custom-beats-env-no-proxy"),
        (spec_disabled, false, "disabled-beats-env-all-proxy"),
    ] {
        proxy_env.reset_hits();
        proxy_custom.reset_hits();
        origin.reset_hits();
        let mut cmd = Command::new("git");
        cmd.current_dir(&repo)
            .args(&spec.config_args)
            .args(["ls-remote", "--", "origin"])
            .env("LC_ALL", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("HTTP_PROXY", proxy_env.url())
            .env("HTTPS_PROXY", proxy_env.url())
            .env("http_proxy", proxy_env.url())
            .env("https_proxy", proxy_env.url())
            .env("ALL_PROXY", proxy_env.url())
            .env("all_proxy", proxy_env.url())
            .env("NO_PROXY", "127.0.0.1")
            .env("no_proxy", "127.0.0.1");
        cmd.env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "remote.origin.proxy")
            .env("GIT_CONFIG_VALUE_0", proxy_env.url());
        for var in &spec.env_remove {
            cmd.env_remove(var);
        }
        let out = cmd.output().expect(label);
        assert!(
            out.status.success(),
            "{label} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert_eq!(proxy_env.hit_count(), 0, "{label} leaked to env proxy");
        assert!(origin.hit_count() > 0, "{label} did not reach origin");
        if expect_custom {
            assert!(
                proxy_custom.hit_count() > 0,
                "{label} bypassed custom proxy due to NO_PROXY"
            );
        } else {
            assert_eq!(
                proxy_custom.hit_count(),
                0,
                "{label} unexpectedly hit custom proxy"
            );
        }
    }

    assert_eq!(fs::read_to_string(&global_cfg).unwrap(), cfg_snapshot);
    let restored = cfg_snapshot.split("[http]").next().unwrap().to_string();
    fs::write(&global_cfg, restored).unwrap();
}
