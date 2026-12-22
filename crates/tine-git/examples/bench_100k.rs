use std::collections::BTreeSet;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

use tempfile::TempDir;
use tine_git::read::GixRepoHandle;
use tine_git::types::{GraphQuery, GraphScope, GraphSortOrder};

const TOTAL_COMMITS: usize = 100_000;
const PAGE_SIZE: usize = 200;

fn generate_100k_repo(dir: &Path, with_commit_graph: bool) {
    let init = Command::new("git")
        .current_dir(dir)
        .args(["init", "-b", "main"])
        .output()
        .expect("git init");
    assert!(init.status.success());

    let mut child = Command::new("git")
        .current_dir(dir)
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn git fast-import");

    {
        let stdin = child.stdin.take().expect("stdin");
        let mut w = BufWriter::with_capacity(1024 * 1024, stdin);
        let base_ts: i64 = 1_600_000_000;

        // Synthesize realistic branching & periodic merges across 100k commits:
        // Every 50 commits, branch off a short feature of 5 commits and merge back into main.
        let mut mark = 0usize;
        let mut main_tip = 0usize;
        let mut branch_tip = 0usize;
        let mut branch_countdown = 0usize;

        for i in 0..TOTAL_COMMITS {
            mark += 1;
            let ts = base_ts + (i as i64) * 60;

            if i > 0 && i % 50 == 10 && branch_countdown == 0 {
                // Start a side branch from current main_tip
                branch_countdown = 5;
                branch_tip = main_tip;
            }

            if branch_countdown > 1 {
                // Commit on side branch
                writeln!(w, "commit refs/heads/feat/rolling").unwrap();
                writeln!(w, "mark :{mark}").unwrap();
                writeln!(w, "author Dev <dev@tine.dev> {ts} +0000").unwrap();
                writeln!(w, "committer Dev <dev@tine.dev> {ts} +0000").unwrap();
                let msg = format!("feat: side branch work #{mark}");
                writeln!(w, "data {}\n{msg}", msg.len()).unwrap();
                if branch_tip > 0 {
                    writeln!(w, "from :{branch_tip}").unwrap();
                }
                branch_tip = mark;
                branch_countdown -= 1;
            } else if branch_countdown == 1 {
                // Merge side branch back into main
                writeln!(w, "commit refs/heads/main").unwrap();
                writeln!(w, "mark :{mark}").unwrap();
                writeln!(w, "author Dev <dev@tine.dev> {ts} +0000").unwrap();
                writeln!(w, "committer Dev <dev@tine.dev> {ts} +0000").unwrap();
                let msg = format!("merge: integrate side branch #{mark}");
                writeln!(w, "data {}\n{msg}", msg.len()).unwrap();
                writeln!(w, "from :{main_tip}").unwrap();
                writeln!(w, "merge :{branch_tip}").unwrap();
                main_tip = mark;
                branch_countdown = 0;
            } else {
                // Normal commit on main
                writeln!(w, "commit refs/heads/main").unwrap();
                writeln!(w, "mark :{mark}").unwrap();
                writeln!(w, "author Dev <dev@tine.dev> {ts} +0000").unwrap();
                writeln!(w, "committer Dev <dev@tine.dev> {ts} +0000").unwrap();
                let msg = format!("chore: mainline commit #{mark}");
                writeln!(w, "data {}\n{msg}", msg.len()).unwrap();
                if main_tip > 0 {
                    writeln!(w, "from :{main_tip}").unwrap();
                }
                if i == 0 {
                    writeln!(w, "M 100644 inline README.md\ndata 6\n# Tine").unwrap();
                }
                main_tip = mark;
            }
        }
        writeln!(w, "done").unwrap();
        w.flush().unwrap();
    }

    let status = child.wait().expect("wait fast-import");
    assert!(status.success(), "git fast-import failed");

    if with_commit_graph {
        let cg = Command::new("git")
            .current_dir(dir)
            .args(["commit-graph", "write", "--reachable", "--changed-paths"])
            .output()
            .expect("git commit-graph write");
        assert!(cg.status.success(), "git commit-graph write failed");
    }
}

async fn run_bench(repo_path: &Path, label: &str, sort: GraphSortOrder) {
    let t_open = Instant::now();
    let handle = GixRepoHandle::discover(repo_path).expect("discover");
    let info = handle.repo_info().expect("repo_info");
    let open_ms = t_open.elapsed().as_secs_f64() * 1000.0;

    let t_first = Instant::now();
    let session = handle.start_graph_session(
        format!("bench-{label}"),
        GraphQuery {
            scope: GraphScope::AllRefs,
            sort,
            search: None,
        },
    );
    let p1 = session.next_page(PAGE_SIZE).await.expect("page 1");
    let first_ms = t_first.elapsed().as_secs_f64() * 1000.0;

    let t_next = Instant::now();
    let mut rows = p1.rows;
    for _ in 0..4 {
        let p = session.next_page(PAGE_SIZE).await.expect("next page");
        rows.extend(p.rows);
        if !p.has_more {
            break;
        }
    }
    let next4_ms = t_next.elapsed().as_secs_f64() * 1000.0;

    // Verify lane continuity across all 1,000 rows spanning 5 pages
    for pair in rows.windows(2) {
        let bottom_cols: BTreeSet<usize> =
            pair[0].outgoing_lanes.iter().map(|s| s.to_col).collect();
        let top_cols: BTreeSet<usize> = pair[1].incoming_lanes.iter().map(|s| s.from_col).collect();
        assert_eq!(
            bottom_cols, top_cols,
            "lane discontinuity at row {} -> {}",
            pair[0].index, pair[1].index
        );
    }

    println!(
        "[{label}] repo={} | open={open_ms:.1}ms | first_{PAGE_SIZE}={first_ms:.1}ms | next_4_pages={next4_ms:.1}ms (avg {:.1}ms/page) | max_cols={} | verified_rows={}",
        info.name,
        next4_ms / 4.0,
        rows.last().map_or(0, |r| r.max_columns),
        rows.len()
    );
}

#[tokio::main]
async fn main() {
    let custom_repo: Option<PathBuf> = std::env::args().nth(1).map(PathBuf::from);
    if let Some(repo) = custom_repo {
        run_bench(&repo, "custom-commit-time", GraphSortOrder::CommitTime).await;
        run_bench(&repo, "custom-topo", GraphSortOrder::Topo).await;
        return;
    }

    let tmp = TempDir::new().expect("tempdir");
    let t_gen = Instant::now();
    println!("Synthesizing {TOTAL_COMMITS} commits with branches & merges via git fast-import...");
    generate_100k_repo(tmp.path(), false);
    println!(
        "Generated {TOTAL_COMMITS} commits in {:.2}s",
        t_gen.elapsed().as_secs_f64()
    );

    run_bench(
        tmp.path(),
        "100k-no-cg-commit-time",
        GraphSortOrder::CommitTime,
    )
    .await;
    run_bench(tmp.path(), "100k-no-cg-topo", GraphSortOrder::Topo).await;

    let t_cg = Instant::now();
    let cg = Command::new("git")
        .current_dir(tmp.path())
        .args(["commit-graph", "write", "--reachable"])
        .output()
        .expect("git commit-graph");
    assert!(cg.status.success());
    println!("Built commit-graph in {:.2}s", t_cg.elapsed().as_secs_f64());

    run_bench(
        tmp.path(),
        "100k-with-cg-commit-time",
        GraphSortOrder::CommitTime,
    )
    .await;
    run_bench(tmp.path(), "100k-with-cg-topo", GraphSortOrder::Topo).await;
}
