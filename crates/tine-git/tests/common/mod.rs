#![allow(dead_code)]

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

use tine_git::cli::{CommandLogStore, GitCommandRunner};

pub fn run_git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {:?} failed in {}: stdout={} stderr={}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

pub fn run_git_status(dir: &Path, args: &[&str]) -> (bool, String, String) {
    let output = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("spawn git");
    (
        output.status.success(),
        String::from_utf8_lossy(&output.stdout).to_string(),
        String::from_utf8_lossy(&output.stderr).to_string(),
    )
}

pub fn make_runner() -> (GitCommandRunner, Arc<CommandLogStore>) {
    let store = Arc::new(CommandLogStore::new());
    let runner = GitCommandRunner::new(PathBuf::from("git"), Arc::clone(&store));
    (runner, store)
}

pub fn init_bare_repo(root: &Path, name: &str) -> PathBuf {
    let bare = root.join(name);
    fs::create_dir_all(&bare).unwrap();
    run_git(&bare, &["init", "--bare", "-q", "-b", "main"]);
    run_git(&bare, &["config", "http.receivepack", "true"]);
    run_git(&bare, &["config", "http.uploadpack", "true"]);
    bare
}

pub fn configure_test_identity(path: &Path) {
    run_git(path, &["config", "user.name", "Tine Submodule Test"]);
    run_git(path, &["config", "user.email", "tine-sub@example.test"]);
}

pub fn init_work_repo(path: &Path, with_commit: bool) -> Option<String> {
    fs::create_dir_all(path).unwrap();
    run_git(path, &["init", "-q", "-b", "main"]);
    configure_test_identity(path);
    if with_commit {
        fs::write(path.join("readme.txt"), "initial\n").unwrap();
        run_git(path, &["add", "readme.txt"]);
        run_git(path, &["commit", "-qm", "initial commit"]);
        Some(run_git(path, &["rev-parse", "HEAD"]))
    } else {
        None
    }
}

pub fn commit_file(repo: &Path, rel_path: &str, content: &str, msg: &str) -> String {
    let full = repo.join(rel_path);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(full, content).unwrap();
    run_git(repo, &["add", "--", rel_path]);
    run_git(repo, &["commit", "-qm", msg]);
    run_git(repo, &["rev-parse", "HEAD"])
}

pub struct ParsedHttpRequest {
    pub method: String,
    pub target: String,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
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

pub struct MockGitHttpServer {
    pub addr: SocketAddr,
    hits: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
}

impl MockGitHttpServer {
    pub fn start(project_root: PathBuf) -> Self {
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

    pub fn url_for(&self, repo_name: &str) -> String {
        format!("http://{}/{repo_name}", self.addr)
    }

    pub fn hit_count(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    pub fn reset_hits(&self) {
        self.hits.store(0, Ordering::SeqCst);
    }
}

impl Drop for MockGitHttpServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

pub enum MockProxyBehavior {
    Forward,
    RequireAuth407,
    Stall,
}

pub struct MockProxyServer {
    pub addr: SocketAddr,
    hits: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
}

impl MockProxyServer {
    pub fn start(behavior: MockProxyBehavior) -> Self {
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

    pub fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    pub fn hit_count(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    pub fn reset_hits(&self) {
        self.hits.store(0, Ordering::SeqCst);
    }
}

impl Drop for MockProxyServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
