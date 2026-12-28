use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tracing_appender::rolling::{RollingFileAppender, Rotation};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

pub const LOG_FILE_PREFIX: &str = "tine";
pub const LOG_FILE_SUFFIX: &str = "log";
pub const MAX_DAILY_LOG_FILES: usize = 7;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogFileInfo {
    pub name: String,
    pub size_bytes: u64,
    pub modified_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct LoggingInitOutcome {
    pub log_dir: Option<PathBuf>,
    pub file_logging_active: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogTailSnapshot {
    pub file_name: String,
    pub total_bytes: u64,
    pub truncated: bool,
    pub content: String,
}

fn is_tine_log_file_name(name: &str) -> bool {
    name.ends_with(".log")
        && (name == "tine.log" || name.starts_with("tine."))
        && !name.contains("..")
}

/// Builds a bounded daily rolling file appender for `log_dir`, pruning any excess
/// older daily log files beyond `MAX_DAILY_LOG_FILES`.
/// Returns an error if `log_dir` cannot be created or written to (caller falls back to stderr).
pub fn create_daily_file_appender(log_dir: &Path) -> Result<RollingFileAppender, String> {
    fs::create_dir_all(log_dir).map_err(|err| {
        format!(
            "Failed to create log directory '{}': {err}",
            log_dir.display()
        )
    })?;

    // Probe write permissions before building the appender so read-only directories
    // fail immediately and deterministically on every platform.
    let probe_path = log_dir.join(format!(
        ".tine-log-probe-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let probe_res = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path);
    match probe_res {
        Ok(file) => {
            // Close the handle before unlinking so Windows does not fail with a sharing violation.
            drop(file);
            let _ = fs::remove_file(&probe_path);
        }
        Err(err) => {
            return Err(format!(
                "Log directory '{}' is not writable: {err}",
                log_dir.display()
            ));
        }
    }

    let appender = RollingFileAppender::builder()
        .rotation(Rotation::DAILY)
        .filename_prefix(LOG_FILE_PREFIX)
        .filename_suffix(LOG_FILE_SUFFIX)
        .max_log_files(MAX_DAILY_LOG_FILES)
        .build(log_dir)
        .map_err(|err| format!("Failed to initialize rolling file logger: {err}"))?;

    // Prune after building the appender so today's newly created file is counted
    // within MAX_DAILY_LOG_FILES (never leaving MAX_DAILY_LOG_FILES + 1 on disk).
    let _ = prune_old_log_files(log_dir, MAX_DAILY_LOG_FILES);
    Ok(appender)
}

/// Initializes process-wide tracing with stderr output plus disk-only daily rolling logs
/// in `log_dir` (retaining up to 7 daily log files, zero telemetry).
/// Gracefully falls back to stderr-only logging if `log_dir` is unavailable or unwritable.
pub fn init_logging(log_dir: Option<PathBuf>) -> LoggingInitOutcome {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let stderr_layer = tracing_subscriber::fmt::layer().with_writer(std::io::stderr);

    match log_dir {
        Some(dir) => match create_daily_file_appender(&dir) {
            Ok(appender) => {
                let file_layer = tracing_subscriber::fmt::layer()
                    .with_ansi(false)
                    .with_target(true)
                    .with_writer(appender);
                let init_ok = tracing_subscriber::registry()
                    .with(filter)
                    .with(stderr_layer)
                    .with(file_layer)
                    .try_init()
                    .is_ok();
                if init_ok {
                    tracing::info!(
                        log_dir = %dir.display(),
                        retention_days = MAX_DAILY_LOG_FILES,
                        "Initialized local daily rolling file logging"
                    );
                }
                LoggingInitOutcome {
                    log_dir: Some(dir),
                    file_logging_active: init_ok,
                    error: if init_ok {
                        None
                    } else {
                        Some("Global tracing subscriber was already initialized.".into())
                    },
                }
            }
            Err(err) => {
                let _ = tracing_subscriber::registry()
                    .with(filter)
                    .with(stderr_layer)
                    .try_init();
                tracing::warn!(
                    reason = %err,
                    "Rolling file logging unavailable; falling back to stderr only"
                );
                LoggingInitOutcome {
                    log_dir: Some(dir),
                    file_logging_active: false,
                    error: Some(err),
                }
            }
        },
        None => {
            let _ = tracing_subscriber::registry()
                .with(filter)
                .with(stderr_layer)
                .try_init();
            LoggingInitOutcome {
                log_dir: None,
                file_logging_active: false,
                error: Some("Application log directory could not be resolved.".into()),
            }
        }
    }
}

/// Removes excess daily `tine.*.log` files beyond `max_files`, keeping the newest ones.
/// Ignores symlinks and subdirectories.
pub fn prune_old_log_files(log_dir: &Path, max_files: usize) -> usize {
    let Ok(entries) = fs::read_dir(log_dir) else {
        return 0;
    };
    let mut files: Vec<(String, u64, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_tine_log_file_name(&name) {
            continue;
        }
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        files.push((name, modified_ms, path));
    }

    // Sort newest first (by filename descending since YYYY-MM-DD sorts chronologically, then modified time).
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    let mut removed = 0;
    for (_, _, path) in files.into_iter().skip(max_files) {
        if fs::remove_file(path).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Lists regular `.log` files in `log_dir`, newest first. Never follows symlinks.
pub fn list_log_files(log_dir: &Path) -> Vec<LogFileInfo> {
    let Ok(entries) = fs::read_dir(log_dir) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".log") {
            continue;
        }
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64);
        files.push(LogFileInfo {
            name,
            size_bytes: meta.len(),
            modified_ms,
        });
    }
    files.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| b.name.cmp(&a.name))
    });
    files
}

/// Reads at most the trailing `max_bytes` of the newest regular `.log` file in `log_dir`.
/// Never follows symlinks and guarantees valid UTF-8 output.
pub fn read_latest_log_tail(log_dir: &Path, max_bytes: usize) -> Option<LogTailSnapshot> {
    let files = list_log_files(log_dir);
    let newest = files.first()?;
    let path = log_dir.join(&newest.name);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.file_type().is_file() {
        return None;
    }
    let total_bytes = meta.len();
    let mut file = File::open(&path).ok()?;
    let truncated = total_bytes > max_bytes as u64;
    if truncated {
        let offset = total_bytes - max_bytes as u64;
        file.seek(SeekFrom::Start(offset)).ok()?;
    }
    let mut buf = Vec::with_capacity((total_bytes as usize).min(max_bytes));
    file.take(max_bytes as u64).read_to_end(&mut buf).ok()?;

    // If we sliced into the middle of a multi-byte UTF-8 sequence or mid-line, advance cleanly.
    let mut start = 0usize;
    if truncated {
        while start < buf.len() && (buf[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
        if let Some(newline_pos) = buf[start..].iter().position(|&b| b == b'\n')
            && start + newline_pos + 1 < buf.len()
        {
            start += newline_pos + 1;
        }
    }
    let content = String::from_utf8_lossy(&buf[start..]).into_owned();
    Some(LogTailSnapshot {
        file_name: newest.name.clone(),
        total_bytes,
        truncated,
        content,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn creates_daily_rolling_log_file_and_prunes_excess_files() {
        let dir = tempfile::tempdir().unwrap();
        // Seed 10 fake daily log files
        for day in 1..=10u32 {
            let name = format!("tine.2026-01-{day:02}.log");
            fs::write(dir.path().join(name), format!("day {day} log\n")).unwrap();
        }
        let mut appender = create_daily_file_appender(dir.path()).unwrap();
        writeln!(appender, "hello rolling log").unwrap();
        appender.flush().unwrap();

        let files = list_log_files(dir.path());
        assert_eq!(files.len(), MAX_DAILY_LOG_FILES);
        assert!(files.iter().any(|f| f.size_bytes > 0));
        let leftover_probes: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(".tine-log-probe-")
            })
            .collect();
        assert!(leftover_probes.is_empty());
    }

    #[test]
    fn read_latest_log_tail_bounds_size_and_aligns_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tine.2026-12-27.log");
        let mut payload = String::new();
        for i in 0..500 {
            payload.push_str(&format!("2026-12-27T00:00:00Z INFO line-{i:04} 中文日志\n"));
        }
        fs::write(&path, &payload).unwrap();

        let tail = read_latest_log_tail(dir.path(), 256).unwrap();
        assert_eq!(tail.file_name, "tine.2026-12-27.log");
        assert_eq!(tail.total_bytes, payload.len() as u64);
        assert!(tail.truncated);
        assert!(tail.content.len() <= 256);
        assert!(tail.content.starts_with("2026-12-27"));
        assert!(tail.content.contains("line-0499"));
    }

    #[test]
    fn gracefully_fails_when_log_dir_is_unwritable_file() {
        let dir = tempfile::tempdir().unwrap();
        let not_a_dir = dir.path().join("file-blocking-dir");
        fs::write(&not_a_dir, b"occupied").unwrap();
        let err = create_daily_file_appender(&not_a_dir).unwrap_err();
        assert!(!err.is_empty());
    }
}
