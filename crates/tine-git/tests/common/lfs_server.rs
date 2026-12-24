#![allow(dead_code)]

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Returns true if `git lfs version` succeeds on current PATH.
pub fn has_git_lfs() -> bool {
    Command::new("git")
        .args(["lfs", "version"])
        .output()
        .is_ok_and(|o| o.status.success())
}

/// Ensures real Git LFS tests either run or fail loudly when `TINE_REQUIRE_GIT_LFS=1`.
/// Returns `false` only on local developer machines without `git-lfs` and without `TINE_REQUIRE_GIT_LFS=1`.
pub fn require_git_lfs_or_skip(test_name: &str) -> bool {
    if has_git_lfs() {
        return true;
    }
    if std::env::var("TINE_REQUIRE_GIT_LFS")
        .is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
    {
        panic!("TINE_REQUIRE_GIT_LFS=1 is set, but `git lfs version` failed during {test_name}.");
    }
    eprintln!(
        "SKIP {test_name}: git-lfs is not installed on PATH (set TINE_REQUIRE_GIT_LFS=1 to require)."
    );
    false
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LfsServerBehavior {
    Normal,
    RequireAuth401,
    Forbidden403,
    NotFound404,
    Quota507,
    Stall,
}

#[derive(Debug, Clone)]
pub struct RecordedLfsRequest {
    pub method: String,
    pub path: String,
    pub authorization: Option<String>,
}

struct LfsHttpRequest {
    method: String,
    target: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn read_http_req(stream: &mut TcpStream) -> Option<LfsHttpRequest> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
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
    let head = String::from_utf8_lossy(&buf[..header_end - 4]);
    let mut lines = head.lines();
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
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
    Some(LfsHttpRequest {
        method,
        target,
        headers,
        body,
    })
}

fn write_json(stream: &mut TcpStream, status: &str, payload: &Value) {
    let body = serde_json::to_vec(payload).unwrap();
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/vnd.git-lfs+json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.write_all(&body);
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

fn write_bytes(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

/// Real offline HTTP Git LFS Batch API + object store server.
/// Supports hosting objects on a separate port (`storage_addr`) to test proxy coverage
/// across distinct LFS endpoint and object-storage hosts/ports.
pub struct MockLfsServer {
    pub api_addr: SocketAddr,
    pub storage_addr: SocketAddr,
    objects_dir: PathBuf,
    storage_host: Arc<Mutex<Option<String>>>,
    api_hits: Arc<AtomicUsize>,
    storage_hits: Arc<AtomicUsize>,
    requests: Arc<Mutex<Vec<RecordedLfsRequest>>>,
    behavior: Arc<Mutex<LfsServerBehavior>>,
    stop: Arc<AtomicBool>,
}

impl MockLfsServer {
    pub fn start(objects_dir: PathBuf) -> Self {
        fs::create_dir_all(&objects_dir).unwrap();
        let api_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let api_addr = api_listener.local_addr().unwrap();
        api_listener.set_nonblocking(true).unwrap();

        let storage_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let storage_addr = storage_listener.local_addr().unwrap();
        storage_listener.set_nonblocking(true).unwrap();

        let storage_host = Arc::new(Mutex::new(None::<String>));
        let api_hits = Arc::new(AtomicUsize::new(0));
        let storage_hits = Arc::new(AtomicUsize::new(0));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let behavior = Arc::new(Mutex::new(LfsServerBehavior::Normal));
        let stop = Arc::new(AtomicBool::new(false));

        // API server thread
        {
            let stop = Arc::clone(&stop);
            let hits = Arc::clone(&api_hits);
            let reqs = Arc::clone(&requests);
            let behavior = Arc::clone(&behavior);
            let storage_host = Arc::clone(&storage_host);
            let objects_dir = objects_dir.clone();
            thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    match api_listener.accept() {
                        Ok((mut stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            let hits = Arc::clone(&hits);
                            let reqs = Arc::clone(&reqs);
                            let behavior = Arc::clone(&behavior);
                            let storage_host = Arc::clone(&storage_host);
                            let objects_dir = objects_dir.clone();
                            let stop = Arc::clone(&stop);
                            thread::spawn(move || {
                                let Some(req) = read_http_req(&mut stream) else {
                                    return;
                                };
                                hits.fetch_add(1, Ordering::SeqCst);
                                reqs.lock().unwrap().push(RecordedLfsRequest {
                                    method: req.method.clone(),
                                    path: req.target.clone(),
                                    authorization: req.headers.get("authorization").cloned(),
                                });
                                let mode = *behavior.lock().unwrap();
                                match mode {
                                    LfsServerBehavior::RequireAuth401 => {
                                        write_json(
                                            &mut stream,
                                            "401 Unauthorized",
                                            &json!({ "message": "Authentication required" }),
                                        );
                                        return;
                                    }
                                    LfsServerBehavior::Forbidden403 => {
                                        write_json(
                                            &mut stream,
                                            "403 Forbidden",
                                            &json!({ "message": "Forbidden" }),
                                        );
                                        return;
                                    }
                                    LfsServerBehavior::NotFound404 => {
                                        write_json(
                                            &mut stream,
                                            "404 Not Found",
                                            &json!({ "message": "Not found" }),
                                        );
                                        return;
                                    }
                                    LfsServerBehavior::Quota507 => {
                                        write_json(
                                            &mut stream,
                                            "507 Insufficient Storage",
                                            &json!({ "message": "Repository exceeded its LFS budget" }),
                                        );
                                        return;
                                    }
                                    LfsServerBehavior::Stall => {
                                        for _ in 0..200 {
                                            if stop.load(Ordering::Relaxed) {
                                                break;
                                            }
                                            thread::sleep(Duration::from_millis(50));
                                        }
                                        return;
                                    }
                                    LfsServerBehavior::Normal => {}
                                }

                                if req.method == "POST" && req.target.ends_with("/objects/batch") {
                                    let parsed: Value =
                                        serde_json::from_slice(&req.body).unwrap_or(json!({}));
                                    let op = parsed
                                        .get("operation")
                                        .and_then(Value::as_str)
                                        .unwrap_or("download");
                                    let objs = parsed
                                        .get("objects")
                                        .and_then(Value::as_array)
                                        .cloned()
                                        .unwrap_or_default();
                                    let storage_authority =
                                        match storage_host.lock().unwrap().as_deref() {
                                            Some(host) => format!("{host}:{}", storage_addr.port()),
                                            None => storage_addr.to_string(),
                                        };
                                    let mut resp_objs = Vec::new();
                                    for item in objs {
                                        let oid = item
                                            .get("oid")
                                            .and_then(Value::as_str)
                                            .unwrap_or_default();
                                        let size =
                                            item.get("size").and_then(Value::as_u64).unwrap_or(0);
                                        let obj_path = objects_dir.join(oid);
                                        if op == "download" {
                                            if obj_path.is_file() {
                                                resp_objs.push(json!({
                                                    "oid": oid,
                                                    "size": size,
                                                    "authenticated": true,
                                                    "actions": {
                                                        "download": {
                                                            "href": format!("http://{storage_authority}/objects/{oid}?X-Amz-Signature=mocksecret123"),
                                                        }
                                                    }
                                                }));
                                            } else {
                                                resp_objs.push(json!({
                                                    "oid": oid,
                                                    "size": size,
                                                    "error": {
                                                        "code": 404,
                                                        "message": "Object does not exist on the server"
                                                    }
                                                }));
                                            }
                                        } else {
                                            // upload
                                            if obj_path.is_file() {
                                                resp_objs.push(json!({
                                                    "oid": oid,
                                                    "size": size,
                                                    "authenticated": true
                                                }));
                                            } else {
                                                resp_objs.push(json!({
                                                    "oid": oid,
                                                    "size": size,
                                                    "authenticated": true,
                                                    "actions": {
                                                        "upload": {
                                                            "href": format!("http://{storage_authority}/objects/{oid}"),
                                                        }
                                                    }
                                                }));
                                            }
                                        }
                                    }
                                    write_json(
                                        &mut stream,
                                        "200 OK",
                                        &json!({ "transfer": "basic", "objects": resp_objs }),
                                    );
                                } else {
                                    write_bytes(
                                        &mut stream,
                                        "404 Not Found",
                                        "text/plain",
                                        b"not found",
                                    );
                                }
                            });
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => break,
                    }
                }
            });
        }

        // Separate object storage server thread
        {
            let stop = Arc::clone(&stop);
            let hits = Arc::clone(&storage_hits);
            let reqs = Arc::clone(&requests);
            let behavior = Arc::clone(&behavior);
            let objects_dir = objects_dir.clone();
            thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    match storage_listener.accept() {
                        Ok((mut stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            let hits = Arc::clone(&hits);
                            let reqs = Arc::clone(&reqs);
                            let behavior = Arc::clone(&behavior);
                            let objects_dir = objects_dir.clone();
                            let stop = Arc::clone(&stop);
                            thread::spawn(move || {
                                let Some(req) = read_http_req(&mut stream) else {
                                    return;
                                };
                                hits.fetch_add(1, Ordering::SeqCst);
                                reqs.lock().unwrap().push(RecordedLfsRequest {
                                    method: req.method.clone(),
                                    path: req.target.clone(),
                                    authorization: req.headers.get("authorization").cloned(),
                                });
                                if *behavior.lock().unwrap() == LfsServerBehavior::Stall {
                                    for _ in 0..200 {
                                        if stop.load(Ordering::Relaxed) {
                                            break;
                                        }
                                        thread::sleep(Duration::from_millis(50));
                                    }
                                    return;
                                }
                                let clean_path =
                                    req.target.split('?').next().unwrap_or(&req.target);
                                let Some(oid) = clean_path.strip_prefix("/objects/") else {
                                    write_bytes(
                                        &mut stream,
                                        "404 Not Found",
                                        "text/plain",
                                        b"bad path",
                                    );
                                    return;
                                };
                                if oid.len() != 64 || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
                                    write_bytes(
                                        &mut stream,
                                        "400 Bad Request",
                                        "text/plain",
                                        b"bad oid",
                                    );
                                    return;
                                }
                                let file_path = objects_dir.join(oid);
                                match req.method.as_str() {
                                    "PUT" => {
                                        let digest: String = Sha256::digest(&req.body)
                                            .iter()
                                            .map(|b| format!("{b:02x}"))
                                            .collect();
                                        if digest != oid {
                                            write_bytes(
                                                &mut stream,
                                                "422 Unprocessable Entity",
                                                "text/plain",
                                                b"hash mismatch",
                                            );
                                            return;
                                        }
                                        fs::write(&file_path, &req.body).unwrap();
                                        write_bytes(&mut stream, "200 OK", "text/plain", b"");
                                    }
                                    "GET" => {
                                        if let Ok(bytes) = fs::read(&file_path) {
                                            write_bytes(
                                                &mut stream,
                                                "200 OK",
                                                "application/octet-stream",
                                                &bytes,
                                            );
                                        } else {
                                            write_bytes(
                                                &mut stream,
                                                "404 Not Found",
                                                "text/plain",
                                                b"missing",
                                            );
                                        }
                                    }
                                    _ => {
                                        write_bytes(
                                            &mut stream,
                                            "405 Method Not Allowed",
                                            "text/plain",
                                            b"",
                                        );
                                    }
                                }
                            });
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => break,
                    }
                }
            });
        }

        Self {
            api_addr,
            storage_addr,
            objects_dir,
            storage_host,
            api_hits,
            storage_hits,
            requests,
            behavior,
            stop,
        }
    }

    pub fn set_storage_host(&self, host: Option<String>) {
        *self.storage_host.lock().unwrap() = host;
    }

    pub fn endpoint_url(&self) -> String {
        format!("http://{}/lfs", self.api_addr)
    }

    pub fn set_behavior(&self, next: LfsServerBehavior) {
        *self.behavior.lock().unwrap() = next;
    }

    pub fn api_hit_count(&self) -> usize {
        self.api_hits.load(Ordering::SeqCst)
    }

    pub fn storage_hit_count(&self) -> usize {
        self.storage_hits.load(Ordering::SeqCst)
    }

    pub fn reset_hits(&self) {
        self.api_hits.store(0, Ordering::SeqCst);
        self.storage_hits.store(0, Ordering::SeqCst);
        self.requests.lock().unwrap().clear();
    }

    pub fn has_object(&self, oid: &str) -> bool {
        self.objects_dir.join(oid).is_file()
    }
}

impl Drop for MockLfsServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
