use crate::state::AppState;
use ignore::{WalkBuilder, gitignore::Gitignore};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};
use tauri::{Emitter, State};
use tine_git::error::{GitError, SerializableError};

#[derive(Default)]
pub struct ActiveWatch(Mutex<Option<mpsc::Sender<()>>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changed {
    repo_id: String,
    scopes: Vec<&'static str>,
}

#[tauri::command]
pub fn watch_repo(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    active: State<'_, ActiveWatch>,
    repo_id: Option<String>,
) -> Result<(), SerializableError> {
    let mut slot = active.0.lock().unwrap();
    slot.take();
    let Some(id) = repo_id else { return Ok(()) };
    let ctx = state.get_repo(&id).map_err(|e| e.to_serializable())?;
    let git = ctx.handle.git_dir().to_owned();
    let work = ctx.handle.workdir().map(Path::to_owned);
    let (tx, stop) = mpsc::channel();
    std::thread::Builder::new()
        .name("tine-watch".into())
        .spawn(move || {
            if let Err(err) = monitor(&git, work.as_deref(), stop, |full| {
                let scopes = if full {
                    vec!["status", "refs", "graph"]
                } else {
                    vec!["status"]
                };
                let _ = app.emit(
                    "repo://changed",
                    Changed {
                        repo_id: id.clone(),
                        scopes,
                    },
                );
            }) {
                tracing::warn!("File watcher unavailable: {err}");
                let _ = app.emit("repo://watch-error", id);
            }
        })
        .map_err(|e| GitError::Io(e).to_serializable())?;
    *slot = Some(tx);
    Ok(())
}

fn skip(name: &std::ffi::OsStr) -> bool {
    matches!(
        name.to_str(),
        Some(".git" | "node_modules" | "target" | "dist" | ".next" | ".cache")
    )
}

// Register worktree directories individually. A recursive watch at the root also
// subscribes to the entire object database on systems such as Linux.
fn add_tree(
    watcher: &mut RecommendedWatcher,
    root: &Path,
    stop: &mpsc::Receiver<()>,
) -> notify::Result<()> {
    let walker = WalkBuilder::new(root)
        .hidden(false)
        .filter_entry(|entry| entry.depth() == 0 || !skip(entry.file_name()))
        .build();
    for entry in walker.flatten() {
        if entry.file_type().is_some_and(|t| t.is_dir()) {
            if stop
                .try_recv()
                .is_err_and(|e| e == mpsc::TryRecvError::Disconnected)
            {
                break;
            }
            if let Err(e) = watcher.watch(entry.path(), RecursiveMode::NonRecursive)
                && entry.path().is_dir()
            {
                return Err(e);
            }
        }
    }
    Ok(())
}

fn metadata_scope(path: &Path) -> Option<bool> {
    match path.components().next()?.as_os_str().to_str()? {
        "index" => Some(false),
        "HEAD" | "refs" | "packed-refs" | "config" | "config.worktree" | "MERGE_HEAD"
        | "REBASE_HEAD" | "CHERRY_PICK_HEAD" | "REVERT_HEAD" | "rebase-merge" | "rebase-apply"
        | "sequencer" | "MERGE_MSG" | "AUTO_MERGE" | "BISECT_LOG" => Some(true),
        _ => None,
    }
}

fn monitor(
    git: &Path,
    work: Option<&Path>,
    stop: mpsc::Receiver<()>,
    mut emit: impl FnMut(bool),
) -> notify::Result<()> {
    let (tx, rx) = mpsc::sync_channel(1024);
    let overflow = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let lost = overflow.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if let Ok(event) = event {
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            if tx.try_send(event).is_ok() {
                return;
            }
        }
        lost.store(true, std::sync::atomic::Ordering::Relaxed);
    })?;
    let common = std::fs::read_to_string(git.join("commondir"))
        .ok()
        .and_then(|path| git.join(path.trim()).canonicalize().ok());
    watcher.watch(git, RecursiveMode::NonRecursive)?;
    if let Some(dir) = &common {
        watcher.watch(dir, RecursiveMode::NonRecursive)?;
    }
    let refs = common.as_deref().unwrap_or(git).join("refs");
    if refs.is_dir() {
        watcher.watch(&refs, RecursiveMode::Recursive)?;
    }
    let mut ignored = work.map(|dir| Gitignore::new(dir.join(".gitignore")).0);
    if let Some(dir) = work {
        add_tree(&mut watcher, dir, &stop)?;
    }
    let mut pending = None;
    let mut full = false;
    while matches!(stop.try_recv(), Err(mpsc::TryRecvError::Empty)) {
        if overflow.swap(false, std::sync::atomic::Ordering::Relaxed) {
            full = true;
            pending.get_or_insert_with(Instant::now);
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(event) => {
                if event.need_rescan() {
                    full = true;
                    pending.get_or_insert_with(Instant::now);
                }
                for path in event.paths {
                    let meta = path
                        .strip_prefix(git)
                        .ok()
                        .or_else(|| common.as_ref().and_then(|p| path.strip_prefix(p).ok()));
                    if let Some(relative) = meta {
                        let Some(scope) = metadata_scope(relative) else {
                            continue;
                        };
                        full |= scope;
                        if path == refs && path.is_dir() {
                            watcher.watch(&refs, RecursiveMode::Recursive)?;
                        }
                    } else if let Some(root) = work {
                        let Ok(relative) = path.strip_prefix(root) else {
                            continue;
                        };
                        if relative.iter().any(skip) {
                            continue;
                        }
                        let dir = path.is_dir();
                        if ignored
                            .as_ref()
                            .is_some_and(|g| g.matched_path_or_any_parents(&path, dir).is_ignore())
                        {
                            continue;
                        }
                        if path == root.join(".gitignore") {
                            ignored = Some(Gitignore::new(&path).0);
                            add_tree(&mut watcher, root, &stop)?;
                        } else if dir
                            && (event.kind.is_create()
                                || matches!(
                                    event.kind,
                                    EventKind::Modify(notify::event::ModifyKind::Name(_))
                                ))
                            && !path.is_symlink()
                        {
                            add_tree(&mut watcher, &path, &stop)?;
                        }
                    } else {
                        continue;
                    }
                    pending.get_or_insert_with(Instant::now);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if pending.is_some_and(|t| t.elapsed() >= Duration::from_millis(200)) {
            emit(full);
            full = false;
            pending = None;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scopes_exclude_git_noise() {
        for name in ["objects/pack/x", "logs/HEAD", "index.lock", "FETCH_HEAD"] {
            assert_eq!(metadata_scope(Path::new(name)), None);
        }
        assert_eq!(metadata_scope(Path::new("index")), Some(false));
        assert_eq!(metadata_scope(Path::new("refs/heads/main")), Some(true));
        for name in [
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "MERGE_HEAD",
            "MERGE_MSG",
            "AUTO_MERGE",
            "sequencer/todo",
            "sequencer/head",
        ] {
            assert_eq!(metadata_scope(Path::new(name)), Some(true), "{name}");
        }
    }

    #[test]
    fn observes_file_and_ref_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let git = root.join(".git");
        std::fs::create_dir_all(git.join("refs/heads")).unwrap();
        let (keep, stop) = mpsc::channel();
        let (tx, rx) = mpsc::channel();
        let path = root.clone();
        let worker = std::thread::spawn(move || {
            monitor(&path.join(".git"), Some(&path), stop, |full| {
                tx.send(full).unwrap();
            })
        });
        for (file, expected) in [
            (root.join("file"), false),
            (git.join("refs/heads/main"), true),
        ] {
            let mut observed = false;
            for _ in 0..10 {
                std::fs::write(&file, "test").unwrap();
                if rx.recv_timeout(Duration::from_millis(450)) == Ok(expected) {
                    observed = true;
                    break;
                }
            }
            assert!(observed, "no event for {file:?}");
        }
        drop(keep);
        worker.join().unwrap().unwrap();
    }
}
