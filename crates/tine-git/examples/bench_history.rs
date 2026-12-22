//! Reproducible file-history / blame benchmark on a temporary repository.
//!
//! Run with:
//!   cargo run --release -p tine-git --example bench_history
//!
//! Generates 1,000+ single-file history commits with multiple renames, a
//! 10,000-line text file, and a file above the 2 MiB protection threshold.

use std::fs;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Instant;

use tempfile::TempDir;
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::history::{
    BlameOptions, BlameRequest, BlameStatus, FileHistoryRequest, FileHistorySession,
    HistoricalFileRequest, MAX_HISTORY_FILE_BYTES, get_file_blame, get_historical_file,
};
use tine_git::read::GixRepoHandle;

const COMMIT_COUNT: usize = 1000;
const LINE_COUNT: usize = 10_000;
const PAGE_SIZE: usize = 50;

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "Bench Dev")
        .env("GIT_AUTHOR_EMAIL", "bench@tine.dev")
        .env("GIT_COMMITTER_NAME", "Bench Dev")
        .env("GIT_COMMITTER_EMAIL", "bench@tine.dev")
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

fn generate_history_commits(dir: &Path) {
    let mut child = Command::new("git")
        .current_dir(dir)
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn git fast-import");
    {
        let stdin = child.stdin.take().expect("fast-import stdin");
        let mut w = BufWriter::new(stdin);
        let lines_10k: String = (0..LINE_COUNT)
            .map(|i| format!("row {i}: benchmark content for blame parsing\n"))
            .collect();
        for i in 0..COMMIT_COUNT {
            let mark = i + 1;
            let ts = 1_700_000_000 + i as i64 * 60;
            let msg = format!("history edit {i}");
            writeln!(w, "commit refs/heads/main").unwrap();
            writeln!(w, "mark :{mark}").unwrap();
            writeln!(w, "author Bench Dev <bench@tine.dev> {ts} +0000").unwrap();
            writeln!(w, "committer Bench Dev <bench@tine.dev> {ts} +0000").unwrap();
            writeln!(w, "data {}", msg.len()).unwrap();
            writeln!(w, "{msg}").unwrap();
            if mark > 1 {
                writeln!(w, "from :{}", mark - 1).unwrap();
            }
            let content = format!("line {i}\nvalue {i}\n");
            writeln!(w, "M 100644 inline src/history.txt").unwrap();
            writeln!(w, "data {}", content.len()).unwrap();
            w.write_all(content.as_bytes()).unwrap();
            writeln!(w).unwrap();
            if i == 0 {
                writeln!(w, "M 100644 inline lines10k.txt").unwrap();
                writeln!(w, "data {}", lines_10k.len()).unwrap();
                w.write_all(lines_10k.as_bytes()).unwrap();
                writeln!(w).unwrap();
            }
        }
        w.flush().unwrap();
    }
    let status = child.wait().expect("wait fast-import");
    assert!(status.success(), "git fast-import failed");
}

fn main() {
    let dir = TempDir::new().expect("tempdir");
    let root = dir.path();
    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "Bench Dev"]);
    git(root, &["config", "user.email", "bench@tine.dev"]);
    git(root, &["config", "core.autocrlf", "false"]);
    git(root, &["config", "commit.gpgsign", "false"]);
    fs::create_dir_all(root.join(".git/info")).unwrap();
    fs::write(root.join(".git/info/attributes"), "* -text\n").unwrap();

    let generate_start = Instant::now();
    generate_history_commits(root);
    git(root, &["reset", "--hard", "HEAD"]);
    fs::create_dir_all(root.join("src/utils")).unwrap();
    fs::create_dir_all(root.join("src/lib")).unwrap();
    let renames = [
        ("src/history.txt", "src/utils/history.txt"),
        ("src/utils/history.txt", "src/lib/history.txt"),
        ("src/lib/history.txt", "src/lib/history-renamed.txt"),
        ("src/lib/history-renamed.txt", "src/lib/history-final.txt"),
    ];
    for (from, to) in renames {
        git(root, &["mv", from, to]);
        git(
            root,
            &["commit", "-q", "-m", &format!("rename {from} -> {to}")],
        );
    }
    let over_size = MAX_HISTORY_FILE_BYTES + 64 * 1024;
    fs::write(root.join("over-large.txt"), vec![b'x'; over_size]).unwrap();
    git(root, &["add", "over-large.txt"]);
    git(root, &["commit", "-q", "-m", "add large file"]);
    let generate_ms = generate_start.elapsed().as_millis();

    let handle = GixRepoHandle::discover(root).expect("discover");
    let log = Arc::new(CommandLogStore::new());
    let runner = GitCommandRunner::new("git".into(), log);
    let head = git(root, &["rev-parse", "HEAD"]).trim().to_string();
    let final_path = "src/lib/history-final.txt";

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    runtime.block_on(async {
        let first_started = Instant::now();
        let session = FileHistorySession::start(
            runner.clone(),
            &handle,
            root,
            &FileHistoryRequest {
                start_oid: Some(head.clone()),
                path: final_path.to_string(),
            },
        )
        .await
        .expect("start history");
        let first = session.next_page(PAGE_SIZE, None).await.expect("first page");
        let first_page_ms = first_started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(first.entries.len(), PAGE_SIZE);
        let mut total = first.entries.len();
        let mut cursor = first.next_cursor.clone();
        let mut pages = 1usize;
        let mut next_total_ms = 0.0f64;
        let mut next_max_ms = 0.0f64;
        let mut old_paths = 0usize;
        let mut last_page = first;
        while last_page.has_more {
            let started = Instant::now();
            let page = session
                .next_page(PAGE_SIZE, cursor.clone())
                .await
                .expect("next page");
            let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
            next_total_ms += elapsed_ms;
            if elapsed_ms > next_max_ms {
                next_max_ms = elapsed_ms;
            }
            pages += 1;
            for entry in &page.entries {
                if entry.path.starts_with("src/history.txt") || entry.path.starts_with("src/utils/") {
                    old_paths += 1;
                }
            }
            total += page.entries.len();
            cursor = page.next_cursor.clone();
            let more = page.has_more;
            last_page = page;
            if !more {
                break;
            }
        }
        assert!(total >= COMMIT_COUNT);
        assert!(old_paths > 0, "rename history must retain old paths");
        assert!(cursor.is_none());
        let avg_next_ms = if pages > 1 {
            next_total_ms / (pages - 1) as f64
        } else {
            0.0
        };

        let blame_started = Instant::now();
        let blame = get_file_blame(
            &runner,
            &handle,
            root,
            Some(root),
            &BlameRequest {
                oid: Some(head.clone()),
                path: "lines10k.txt".into(),
                options: BlameOptions::default(),
                force_large: false,
            },
            None,
        )
        .await
        .expect("blame 10k lines");
        let blame_ms = blame_started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(blame.status, BlameStatus::Ok);
        assert_eq!(blame.lines.len(), LINE_COUNT);

        let large_blame_started = Instant::now();
        let large_blame = get_file_blame(
            &runner,
            &handle,
            root,
            Some(root),
            &BlameRequest {
                oid: Some(head.clone()),
                path: "over-large.txt".into(),
                options: BlameOptions::default(),
                force_large: false,
            },
            None,
        )
        .await
        .expect("large blame guard");
        let large_blame_ms = large_blame_started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(large_blame.status, BlameStatus::LargeFile);
        assert!(large_blame.lines.is_empty());

        let large_content_started = Instant::now();
        let large_content = get_historical_file(
            &handle,
            &HistoricalFileRequest {
                oid: head.clone(),
                path: "over-large.txt".into(),
                force_large: false,
            },
        )
        .expect("large file guard");
        let large_content_ms = large_content_started.elapsed().as_secs_f64() * 1000.0;
        assert!(large_content.is_large && large_content.content.is_none());

        println!("Tine history benchmark (temporary repository)");
        println!("  repo generation (1000 fast-import commits + 4 renames + large file): {generate_ms} ms");
        println!("  history entries: {total} across {pages} pages of {PAGE_SIZE}");
        println!("  history first page: {first_page_ms:.2} ms");
        println!("  history next pages total: {next_total_ms:.2} ms (avg {avg_next_ms:.2} ms, max {next_max_ms:.2} ms)");
        println!("  blame 10,000 lines (commit {head}): {blame_ms:.2} ms, lines={}", blame.lines.len());
        println!("  blame large-file guard (over {MAX_HISTORY_FILE_BYTES} bytes): {large_blame_ms:.2} ms, status={:?}", large_blame.status);
        println!("  historical file large guard ({over_size} bytes): {large_content_ms:.2} ms, isLarge={}", large_content.is_large);
    });
}
