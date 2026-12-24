use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tine_git::cli::proxy::{
    ProxyConfig, ProxyConfigResolution, ProxyMode, parse_proxy_config_value, redact_text,
};
use tine_git::submodule::ExplicitProxyEntry;

pub const REPO_CONFIG_VERSION: u32 = 1;
pub const CONFIG_FILE_NAME: &str = "repos.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepo {
    pub path: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub last_opened_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteRepo {
    pub path: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteGroup {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistedBlameTrailEntry {
    pub target_mode: Option<String>,
    pub target_oid: Option<String>,
    pub target_path: Option<String>,
    pub selected_line: Option<i64>,
    pub scroll_top: Option<f64>,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistedHistoryWorkspace {
    pub id: Option<String>,
    pub source_view: Option<String>,
    pub source_selected_commit_oid: Option<String>,
    pub source_selected_file: Option<String>,
    pub source_diff_view_mode: Option<String>,
    pub display_path: Option<String>,
    pub history_path: Option<String>,
    pub start_kind: Option<String>,
    pub start_oid: Option<String>,
    pub from_head: Option<bool>,
    pub worktree_dirty: Option<bool>,
    pub rename_notice: Option<String>,
    pub selected_entry_oid: Option<String>,
    pub selected_entry_path: Option<String>,
    pub active_tab: Option<String>,
    pub diff_parent_index: Option<i64>,
    pub history_scroll_top: Option<f64>,
    pub blame_target_mode: Option<String>,
    pub blame_target_oid: Option<String>,
    pub blame_target_path: Option<String>,
    pub blame_options_ignore_whitespace: Option<bool>,
    pub blame_options_detect_moved: Option<bool>,
    pub blame_options_detect_copied: Option<bool>,
    pub blame_selected_line: Option<i64>,
    pub blame_scroll_top: Option<f64>,
    pub blame_trail: Option<Vec<PersistedBlameTrailEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistedChangesSelection {
    pub section: String,
    pub path: String,
    #[serde(default)]
    pub orig_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWorkspace {
    #[serde(default)]
    pub active_view: Option<String>,
    #[serde(default)]
    pub selected_commit_oid: Option<String>,
    #[serde(default)]
    pub graph_scope: Option<String>,
    #[serde(default)]
    pub graph_sort: Option<String>,
    #[serde(default)]
    pub graph_search: Option<String>,
    #[serde(default)]
    pub diff_view_mode: Option<String>,
    #[serde(default)]
    pub changes_selection: Option<PersistedChangesSelection>,
    #[serde(default)]
    pub changes_scroll_top: Option<f64>,
    #[serde(default)]
    pub graph_scroll_top: Option<f64>,
    #[serde(default)]
    pub graph_anchor_oid: Option<String>,
    #[serde(default)]
    pub commit_detail_selected_path: Option<String>,
    #[serde(default)]
    pub sidebar_expanded: Option<BTreeMap<String, bool>>,
    #[serde(default)]
    pub sidebar_scroll_top: Option<f64>,
    #[serde(default)]
    pub history_panel_width: Option<f64>,
    #[serde(default)]
    pub history_panel_collapsed: Option<bool>,
    #[serde(default)]
    pub history: Option<PersistedHistoryWorkspace>,
    #[serde(default)]
    pub suspended_history: Option<PersistedHistoryWorkspace>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

/// Per-repository settings persisted in `repos.json`.
/// `proxy` stays a raw JSON `Value` so unknown/future M3 Part 1+ formats are
/// preserved untouched until the user explicitly updates or resets them.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RepoSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy: Option<Value>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepoConfig {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub recent: Vec<RecentRepo>,
    #[serde(default)]
    pub favorites: Vec<FavoriteRepo>,
    #[serde(default)]
    pub groups: Vec<FavoriteGroup>,
    #[serde(default)]
    pub open_tabs: Vec<String>,
    #[serde(default)]
    pub active_tab_path: Option<String>,
    #[serde(default = "default_true")]
    pub restore_workspace: bool,
    #[serde(default)]
    pub workspaces: BTreeMap<String, PersistedWorkspace>,
    #[serde(default)]
    pub repo_settings: BTreeMap<String, RepoSettings>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

/// Backend view of one repository's HTTP/HTTPS proxy configuration and persistence state.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoProxyState {
    pub repo_path: String,
    pub name: String,
    pub proxy: ProxyConfig,
    pub invalid_saved_message: Option<String>,
    pub can_save: bool,
    pub save_disabled_reason: Option<String>,
}

fn default_version() -> u32 {
    1
}

fn default_true() -> bool {
    true
}

impl Default for RepoConfig {
    fn default() -> Self {
        Self {
            version: REPO_CONFIG_VERSION,
            recent: Vec::new(),
            favorites: Vec::new(),
            groups: Vec::new(),
            open_tabs: Vec::new(),
            active_tab_path: None,
            restore_workspace: true,
            workspaces: BTreeMap::new(),
            repo_settings: BTreeMap::new(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigLoadResult {
    pub config: RepoConfig,
    pub notice: Option<String>,
    pub missing_paths: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum ConfigLoadError {
    Io(String),
}

impl std::fmt::Display for ConfigLoadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(message) => write!(f, "{message}"),
        }
    }
}

impl std::error::Error for ConfigLoadError {}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn normalize_path_string(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let path = Path::new(trimmed);
    let resolved = if path.exists() {
        fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    } else {
        path.to_path_buf()
    };
    simplify_canonical_path(&resolved)
}

fn simplify_canonical_path(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{rest}");
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    text
}

fn finite_scroll(value: Option<f64>) -> Option<f64> {
    value
        .filter(|value| value.is_finite() && *value >= 0.0)
        .map(|value| value.min(1_000_000_000.0))
}

fn valid_choice(value: &Option<String>, allowed: &[&str]) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| allowed.contains(value))
        .map(str::to_string)
}

fn sanitize_history(history: &mut PersistedHistoryWorkspace) {
    history.source_view = valid_choice(&history.source_view, &["graph", "changes"]);
    history.source_diff_view_mode =
        valid_choice(&history.source_diff_view_mode, &["unified", "split"]);
    history.start_kind = valid_choice(&history.start_kind, &["head", "commit"]);
    history.active_tab = valid_choice(&history.active_tab, &["changes", "file", "blame"]);
    history.blame_target_mode = valid_choice(&history.blame_target_mode, &["commit", "worktree"]);
    history.source_selected_commit_oid = sanitize_oid(history.source_selected_commit_oid.take());
    history.selected_entry_oid = sanitize_oid(history.selected_entry_oid.take());
    history.start_oid = sanitize_oid(history.start_oid.take());
    history.blame_target_oid = sanitize_oid(history.blame_target_oid.take());
    history.rename_notice = history
        .rename_notice
        .take()
        .map(|value| value.chars().take(512).collect());
    history.display_path = history
        .display_path
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    history.history_path = history
        .history_path
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    history.selected_entry_path = history
        .selected_entry_path
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    history.source_selected_file = history
        .source_selected_file
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    history.blame_target_path = history
        .blame_target_path
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    history.history_scroll_top = finite_scroll(history.history_scroll_top);
    history.blame_scroll_top = finite_scroll(history.blame_scroll_top);
    history.diff_parent_index = history
        .diff_parent_index
        .filter(|value| *value > 0 && *value <= 64);
    history.blame_selected_line = history.blame_selected_line.filter(|value| *value >= 0);
    if let Some(trail) = history.blame_trail.take() {
        let mut sanitized = trail
            .into_iter()
            .filter_map(|mut entry| {
                entry.target_mode = valid_choice(&entry.target_mode, &["commit", "worktree"]);
                entry.target_oid = sanitize_oid(entry.target_oid.take());
                entry.target_path = entry
                    .target_path
                    .take()
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty());
                entry.selected_line = entry.selected_line.filter(|value| *value >= 0);
                entry.scroll_top = finite_scroll(entry.scroll_top);
                if entry.target_mode.is_some() && entry.target_path.is_some() {
                    Some(entry)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();
        if sanitized.len() > 20 {
            sanitized = sanitized.split_off(sanitized.len() - 20);
        }
        history.blame_trail = Some(sanitized);
    }
}

fn sanitize_oid(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| {
            (4..=64).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_hexdigit())
        })
}

fn sanitize_workspace(workspace: &mut PersistedWorkspace) {
    workspace.active_view = valid_choice(&workspace.active_view, &["graph", "changes"]);
    workspace.graph_scope = valid_choice(&workspace.graph_scope, &["allRefs", "currentBranch"]);
    workspace.graph_sort = valid_choice(&workspace.graph_sort, &["commitTime", "topo"]);
    workspace.diff_view_mode = valid_choice(&workspace.diff_view_mode, &["unified", "split"]);
    workspace.selected_commit_oid = sanitize_oid(workspace.selected_commit_oid.take());
    workspace.graph_anchor_oid = sanitize_oid(workspace.graph_anchor_oid.take());
    workspace.commit_detail_selected_path = workspace
        .commit_detail_selected_path
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    workspace.graph_search = workspace
        .graph_search
        .take()
        .map(|value| value.chars().take(256).collect())
        .filter(|value: &String| !value.is_empty());
    workspace.graph_scroll_top = finite_scroll(workspace.graph_scroll_top);
    workspace.changes_scroll_top = finite_scroll(workspace.changes_scroll_top);
    workspace.sidebar_scroll_top = finite_scroll(workspace.sidebar_scroll_top);
    workspace.history_panel_width = workspace
        .history_panel_width
        .filter(|value| value.is_finite())
        .map(|value| value.clamp(200.0, 440.0));
    if let Some(selection) = workspace.changes_selection.as_mut() {
        let section = selection.section.trim();
        if !["staged", "unstaged", "untracked"].contains(&section) {
            workspace.changes_selection = None;
        } else {
            selection.section = section.to_string();
            selection.path = selection.path.trim().to_string();
            selection.orig_path = selection
                .orig_path
                .take()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty());
            if selection.path.is_empty() {
                workspace.changes_selection = None;
            }
        }
    }
    if let Some(history) = workspace.history.as_mut() {
        sanitize_history(history);
    }
    if let Some(history) = workspace.suspended_history.as_mut() {
        sanitize_history(history);
    }
    if let Some(expanded) = workspace.sidebar_expanded.as_mut() {
        expanded.retain(|key, _| !key.trim().is_empty() && key.len() <= 64);
    }
}

impl RepoConfig {
    pub fn normalize(&mut self) {
        self.version = REPO_CONFIG_VERSION;

        let mut recent_seen = std::collections::HashSet::new();
        self.recent = self
            .recent
            .drain(..)
            .filter_map(|mut entry| {
                entry.path = normalize_path_string(&entry.path);
                if entry.path.is_empty() || !recent_seen.insert(entry.path.clone()) {
                    return None;
                }
                entry.name = entry
                    .name
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
                    .or_else(|| {
                        Path::new(&entry.path)
                            .file_name()
                            .map(|name| name.to_string_lossy().into_owned())
                    });
                Some(entry)
            })
            .take(50)
            .collect();

        let mut group_seen = std::collections::HashSet::new();
        self.groups = self
            .groups
            .drain(..)
            .filter_map(|mut group| {
                group.id = group.id.trim().to_string();
                group.name = group.name.trim().to_string();
                if group.id.is_empty()
                    || group.name.is_empty()
                    || group.id.len() > 128
                    || group.name.chars().count() > 80
                    || !group_seen.insert(group.id.clone())
                {
                    return None;
                }
                Some(group)
            })
            .collect();

        let mut favorite_seen = std::collections::HashSet::new();
        self.favorites = self
            .favorites
            .drain(..)
            .filter_map(|mut favorite| {
                favorite.path = normalize_path_string(&favorite.path);
                favorite.name = favorite.name.trim().to_string();
                if favorite.path.is_empty() || !favorite_seen.insert(favorite.path.clone()) {
                    return None;
                }
                if favorite.name.is_empty() {
                    favorite.name = Path::new(&favorite.path)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_else(|| favorite.path.clone());
                }
                favorite.group_id = favorite
                    .group_id
                    .map(|id| id.trim().to_string())
                    .filter(|id| group_seen.contains(id));
                Some(favorite)
            })
            .collect();

        let mut open_seen = std::collections::HashSet::new();
        self.open_tabs = self
            .open_tabs
            .drain(..)
            .filter_map(|path| {
                let normalized = normalize_path_string(&path);
                if normalized.is_empty() || !open_seen.insert(normalized.clone()) {
                    None
                } else {
                    Some(normalized)
                }
            })
            .collect();
        self.active_tab_path = self
            .active_tab_path
            .take()
            .map(|path| normalize_path_string(&path))
            .filter(|path| open_seen.contains(path));

        let mut workspaces = BTreeMap::new();
        for (path, mut workspace) in std::mem::take(&mut self.workspaces) {
            let normalized = normalize_path_string(&path);
            if normalized.is_empty() {
                continue;
            }
            sanitize_workspace(&mut workspace);
            workspaces.insert(normalized, workspace);
        }
        self.workspaces = workspaces;

        let mut repo_settings = BTreeMap::new();
        for (path, settings) in std::mem::take(&mut self.repo_settings) {
            let normalized = normalize_path_string(&path);
            if !normalized.is_empty() {
                repo_settings.insert(normalized, settings);
            }
        }
        self.repo_settings = repo_settings;
    }

    pub fn merge_legacy_recent(&mut self, legacy_paths: &[String], now_ms: u64) -> bool {
        let mut changed = false;
        for (index, raw) in legacy_paths.iter().enumerate() {
            let path = normalize_path_string(raw);
            if path.is_empty() {
                continue;
            }
            if let Some(existing) = self.recent.iter_mut().find(|entry| entry.path == path) {
                if existing.name.is_none() {
                    existing.name = Path::new(&path)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned());
                    changed = true;
                }
                continue;
            }
            let name = Path::new(&path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned());
            self.recent.push(RecentRepo {
                path,
                name,
                last_opened_at: Some(now_ms.saturating_sub(index as u64)),
            });
            changed = true;
        }
        if changed {
            // Preserve legacy order: legacy paths were already ordered newest first.
            self.recent
                .sort_by_key(|entry| std::cmp::Reverse(entry.last_opened_at.unwrap_or(0)));
            self.recent.truncate(50);
        }
        changed
    }

    pub fn missing_paths(&self) -> Vec<String> {
        let mut seen = std::collections::HashSet::new();
        let mut missing = Vec::new();
        for path in self
            .recent
            .iter()
            .map(|entry| entry.path.as_str())
            .chain(self.favorites.iter().map(|entry| entry.path.as_str()))
        {
            if seen.insert(path.to_string()) && !Path::new(path).is_dir() {
                missing.push(path.to_string());
            }
        }
        missing
    }

    pub fn from_json_str(raw: &str) -> Result<(Self, bool), String> {
        let value: Value = serde_json::from_str(raw).map_err(|err| err.to_string())?;
        Self::from_value(value)
    }

    pub fn from_value(mut value: Value) -> Result<(Self, bool), String> {
        let Some(object) = value.as_object_mut() else {
            return Err("configuration root must be a JSON object".to_string());
        };
        let version = match object.get("version") {
            None => 0,
            Some(v) => v.as_u64().ok_or("invalid configuration version")?,
        };
        if version > u64::from(REPO_CONFIG_VERSION) {
            return Err(format!(
                "configuration version {version} is newer than supported version {REPO_CONFIG_VERSION}"
            ));
        }
        let mut migrated = false;
        if version < u64::from(REPO_CONFIG_VERSION) {
            migrated = true;
            if let Some(Value::Array(items)) = object.get_mut("recent") {
                let mut converted = Vec::new();
                for item in items.drain(..) {
                    match item {
                        Value::String(path) => converted.push(serde_json::json!({ "path": path })),
                        other => converted.push(other),
                    }
                }
                *items = converted;
            }
            if let Some(Value::Array(items)) = object.get_mut("favorites") {
                let mut converted = Vec::new();
                for item in items.drain(..) {
                    match item {
                        Value::String(path) => converted.push(serde_json::json!({
                            "path": path,
                            "name": Path::new(&path).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone())
                        })),
                        other => converted.push(other),
                    }
                }
                *items = converted;
            }
            if let Some(Value::Array(items)) = object.get_mut("openTabs") {
                let mut converted = Vec::new();
                for item in items.drain(..) {
                    match item {
                        Value::String(path) => converted.push(Value::String(path)),
                        Value::Object(mut map) => {
                            if let Some(Value::String(path)) = map.remove("path") {
                                converted.push(Value::String(path));
                            }
                        }
                        _ => {}
                    }
                }
                *items = converted;
            }
            object.insert("version".to_string(), Value::from(REPO_CONFIG_VERSION));
        }
        let mut config: RepoConfig =
            serde_json::from_value(value).map_err(|err| err.to_string())?;
        config.normalize();
        Ok((config, migrated))
    }

    pub fn to_json_string(&self) -> Result<String, String> {
        let mut normalized = self.clone();
        normalized.normalize();
        let mut text = serde_json::to_string_pretty(&normalized).map_err(|err| err.to_string())?;
        text.push('\n');
        Ok(text)
    }
}

struct StoreState {
    config: RepoConfig,
    loaded: bool,
    save_disabled_reason: Option<String>,
}

pub struct ConfigStore {
    dir: PathBuf,
    state: Mutex<StoreState>,
}

/// Result of migrating or pruning path-keyed entries in `repos.json` after a worktree move/remove.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigMigrationOutcome {
    pub config: RepoConfig,
    pub migrated_sections: Vec<String>,
    pub skipped_conflicts: Vec<String>,
}

impl ConfigStore {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            state: Mutex::new(StoreState {
                config: RepoConfig::default(),
                loaded: false,
                save_disabled_reason: None,
            }),
        }
    }

    pub fn path(&self) -> PathBuf {
        self.dir.join(CONFIG_FILE_NAME)
    }

    fn backup_corrupt_file(&self, raw: &[u8], reason: &str) -> Option<PathBuf> {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let base = self.dir.join(format!(
            "{CONFIG_FILE_NAME}.corrupt-{stamp}-{}",
            TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        if let Some(parent) = base.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&base, raw).is_ok() {
            let _ = sync_file(&base);
            tracing::warn!(path = %base.display(), reason, "Backed up unreadable repository configuration");
            Some(base)
        } else {
            None
        }
    }

    pub fn load(
        &self,
        legacy_recent_paths: &[String],
        now_ms: u64,
    ) -> Result<ConfigLoadResult, ConfigLoadError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| ConfigLoadError::Io("configuration lock poisoned".into()))?;
        state.loaded = false;
        state.save_disabled_reason = None;
        let path = self.path();
        let mut notice = None;
        let mut config = match fs::read(&path) {
            Ok(bytes) => match std::str::from_utf8(&bytes)
                .map_err(|err| err.to_string())
                .and_then(RepoConfig::from_json_str)
            {
                Ok((config, migrated)) => {
                    if migrated {
                        notice = Some(
                            "Repository configuration was migrated to the current format."
                                .to_string(),
                        );
                    }
                    config
                }
                Err(reason) => {
                    if serde_json::from_slice::<Value>(&bytes)
                        .ok()
                        .and_then(|v| v.get("version")?.as_u64())
                        .is_some_and(|v| v > u64::from(REPO_CONFIG_VERSION))
                    {
                        let message = format!(
                            "{reason}. Saving is disabled to preserve the newer configuration."
                        );
                        state.save_disabled_reason = Some(message.clone());
                        return Err(ConfigLoadError::Io(message));
                    }
                    let backup = self.backup_corrupt_file(&bytes, &reason);
                    notice = Some(match backup {
                        Some(backup) => format!(
                            "Repository configuration was unreadable ({reason}). The damaged file was preserved at {} and defaults were loaded.",
                            backup.display()
                        ),
                        None => {
                            let message = format!(
                                "Cannot back up unreadable repository configuration ({reason}). Saving is disabled."
                            );
                            state.save_disabled_reason = Some(message.clone());
                            return Err(ConfigLoadError::Io(message));
                        }
                    });
                    RepoConfig::default()
                }
            },
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => RepoConfig::default(),
            Err(err) => {
                let message = format!("failed to read {}: {err}", path.display());
                state.save_disabled_reason = Some(message.clone());
                return Err(ConfigLoadError::Io(message));
            }
        };

        let merged_legacy = config.merge_legacy_recent(legacy_recent_paths, now_ms);
        if merged_legacy {
            config.normalize();
            if notice.is_none() {
                notice = Some("Imported recent repositories from legacy browser storage.".into());
            }
        }
        let missing_paths = config.missing_paths();
        state.config = config.clone();
        state.loaded = true;
        state.save_disabled_reason = None;
        Ok(ConfigLoadResult {
            config,
            notice,
            missing_paths,
        })
    }

    fn ensure_writable(&self, state: &StoreState) -> Result<(), ConfigLoadError> {
        if let Some(reason) = &state.save_disabled_reason {
            return Err(ConfigLoadError::Io(reason.clone()));
        }
        if !state.loaded
            && self
                .path()
                .try_exists()
                .map_err(|err| ConfigLoadError::Io(err.to_string()))?
        {
            return Err(ConfigLoadError::Io(
                "Saving requires a successful configuration load.".into(),
            ));
        }
        Ok(())
    }

    fn persist_locked(
        &self,
        state: &mut StoreState,
        mut config: RepoConfig,
    ) -> Result<RepoConfig, ConfigLoadError> {
        config.normalize();
        let text = config.to_json_string().map_err(ConfigLoadError::Io)?;
        fs::create_dir_all(&self.dir)
            .map_err(|err| ConfigLoadError::Io(format!("failed to create config dir: {err}")))?;
        atomic_write(&self.dir, &self.path(), text.as_bytes()).map_err(|err| {
            ConfigLoadError::Io(format!("failed to save repository config: {err}"))
        })?;
        state.config = config.clone();
        state.loaded = true;
        state.save_disabled_reason = None;
        Ok(config)
    }

    pub fn save(&self, config: RepoConfig) -> Result<RepoConfig, ConfigLoadError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| ConfigLoadError::Io("configuration lock poisoned".into()))?;
        self.ensure_writable(&state)?;
        self.persist_locked(&mut state, config)
    }

    /// Saves workspace/tab/recent/favorite state while preserving authoritative
    /// `repoSettings` and unknown extension fields already stored on the backend.
    /// This prevents debounced frontend workspace writes from clobbering newer
    /// proxy settings saved through `update_repo_proxy`.
    pub fn save_preserving_repo_settings(
        &self,
        mut config: RepoConfig,
    ) -> Result<RepoConfig, ConfigLoadError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| ConfigLoadError::Io("configuration lock poisoned".into()))?;
        self.ensure_writable(&state)?;
        config.repo_settings = state.config.repo_settings.clone();
        for (key, value) in &state.config.extra {
            config
                .extra
                .entry(key.clone())
                .or_insert_with(|| value.clone());
        }
        for (path, incoming_ws) in &mut config.workspaces {
            let key = normalize_path_string(path);
            if let Some(existing_ws) = state.config.workspaces.get(&key) {
                for (field, value) in &existing_ws.extra {
                    incoming_ws
                        .extra
                        .entry(field.clone())
                        .or_insert_with(|| value.clone());
                }
            }
        }
        self.persist_locked(&mut state, config)
    }

    /// Returns a consistent snapshot of the parent proxy resolution and all explicit
    /// proxy entries keyed by normalized path so async submodule operations never hold
    /// the config mutex across `.await` boundaries.
    pub fn submodule_proxy_snapshot(
        &self,
        parent_repo_path: &str,
    ) -> (ProxyConfigResolution, BTreeMap<String, ExplicitProxyEntry>) {
        let parent_key = normalize_path_string(parent_repo_path);
        let Ok(state) = self.state.lock() else {
            return (
                ProxyConfigResolution::Invalid {
                    reason: "Cannot access repository network settings.".into(),
                },
                BTreeMap::new(),
            );
        };
        if !state.loaded {
            return (
                ProxyConfigResolution::Invalid {
                    reason: "Repository network settings could not be loaded.".into(),
                },
                BTreeMap::new(),
            );
        }
        let parent_res = parse_proxy_config_value(
            state
                .config
                .repo_settings
                .get(&parent_key)
                .and_then(|s| s.proxy.as_ref()),
        );
        let mut overrides = BTreeMap::new();
        for (k, settings) in &state.config.repo_settings {
            let entry = match settings.proxy.as_ref() {
                None | Some(Value::Null) => continue,
                Some(value) => match parse_proxy_config_value(Some(value)) {
                    ProxyConfigResolution::Valid(cfg) => ExplicitProxyEntry::Configured(cfg),
                    ProxyConfigResolution::Invalid { reason } => {
                        ExplicitProxyEntry::Invalid { reason }
                    }
                },
            };
            overrides.insert(normalize_path_string(k), entry);
        }
        (parent_res, overrides)
    }

    /// Reads the explicit proxy override entry for a repository path (distinguishing
    /// "not configured" from an explicit override or invalid/unloaded configuration).
    pub fn explicit_repo_proxy_entry(&self, repo_path: &str) -> ExplicitProxyEntry {
        let key = normalize_path_string(repo_path);
        let Ok(state) = self.state.lock() else {
            return ExplicitProxyEntry::Invalid {
                reason: "Cannot access repository network settings.".into(),
            };
        };
        if !state.loaded {
            return ExplicitProxyEntry::Invalid {
                reason: "Repository network settings could not be loaded.".into(),
            };
        }
        let raw = state
            .config
            .repo_settings
            .get(&key)
            .and_then(|s| s.proxy.as_ref());
        match raw {
            None | Some(Value::Null) => ExplicitProxyEntry::NotConfigured,
            Some(value) => match parse_proxy_config_value(Some(value)) {
                ProxyConfigResolution::Valid(cfg) => ExplicitProxyEntry::Configured(cfg),
                ProxyConfigResolution::Invalid { reason } => ExplicitProxyEntry::Invalid { reason },
            },
        }
    }

    /// Reads the effective proxy configuration resolution for a repository path.
    pub fn repo_proxy_resolution(&self, repo_path: &str) -> ProxyConfigResolution {
        let key = normalize_path_string(repo_path);
        let Ok(state) = self.state.lock() else {
            return ProxyConfigResolution::Invalid {
                reason: "Cannot access the repository network settings.".into(),
            };
        };
        if !state.loaded {
            return ProxyConfigResolution::Invalid {
                reason: "Repository network settings could not be loaded.".into(),
            };
        }
        parse_proxy_config_value(
            state
                .config
                .repo_settings
                .get(&key)
                .and_then(|s| s.proxy.as_ref()),
        )
    }

    /// Returns the repository's proxy configuration view for the network settings dialog.
    pub fn repo_proxy_state(
        &self,
        repo_path: &str,
        name: &str,
    ) -> Result<RepoProxyState, ConfigLoadError> {
        let key = normalize_path_string(repo_path);
        let state = self
            .state
            .lock()
            .map_err(|_| ConfigLoadError::Io("configuration lock poisoned".into()))?;
        let raw = state
            .config
            .repo_settings
            .get(&key)
            .and_then(|settings| settings.proxy.as_ref());
        let (proxy, invalid_saved_message) = match parse_proxy_config_value(raw) {
            ProxyConfigResolution::Valid(cfg) => (cfg, None),
            ProxyConfigResolution::Invalid { reason } => {
                (ProxyConfig::follow_system(), Some(reason))
            }
        };
        let save_disabled_reason = if let Some(reason) = &state.save_disabled_reason {
            Some(reason.clone())
        } else if !state.loaded
            && self
                .path()
                .try_exists()
                .map_err(|err| ConfigLoadError::Io(err.to_string()))?
        {
            Some("Saving requires a successful configuration load.".into())
        } else {
            None
        };
        let can_save = save_disabled_reason.is_none();
        Ok(RepoProxyState {
            repo_path: key,
            name: name.to_string(),
            proxy,
            invalid_saved_message,
            can_save,
            save_disabled_reason,
        })
    }

    /// Atomically updates only `repoSettings[repo_path].proxy` while preserving
    /// every other repository setting, unknown extension field, and workspace state.
    pub fn update_repo_proxy(
        &self,
        repo_path: &str,
        proxy: &ProxyConfig,
    ) -> Result<ProxyConfig, ConfigLoadError> {
        let validated = proxy
            .validated()
            .map_err(|err| ConfigLoadError::Io(redact_text(&err.to_string())))?;
        let key = normalize_path_string(repo_path);
        if key.is_empty() {
            return Err(ConfigLoadError::Io(
                "Repository path cannot be empty.".into(),
            ));
        }
        let mut state = self
            .state
            .lock()
            .map_err(|_| ConfigLoadError::Io("configuration lock poisoned".into()))?;
        self.ensure_writable(&state)?;
        let mut next = state.config.clone();
        if validated.mode == ProxyMode::FollowSystem {
            if let Some(settings) = next.repo_settings.get_mut(&key) {
                settings.proxy = None;
                if settings.extra.is_empty() {
                    next.repo_settings.remove(&key);
                }
            }
        } else {
            let value = serde_json::to_value(&validated)
                .map_err(|err| ConfigLoadError::Io(err.to_string()))?;
            let settings = next.repo_settings.entry(key).or_default();
            settings.proxy = Some(value);
        }
        self.persist_locked(&mut state, next)?;
        Ok(validated)
    }

    pub fn current(&self) -> RepoConfig {
        self.state
            .lock()
            .map(|state| state.config.clone())
            .unwrap_or_default()
    }

    /// Migrates path-keyed settings (`recent`, `favorites`, `openTabs`, `activeTabPath`,
    /// `workspaces`, `repoSettings`) from `old_path` to `new_path` after `git worktree move`.
    /// Never overwrites settings that already exist at `new_path` and preserves unknown fields.
    pub fn migrate_repo_path(
        &self,
        old_path: &str,
        new_path: &str,
    ) -> Result<ConfigMigrationOutcome, ConfigLoadError> {
        let old_key = normalize_path_string(old_path);
        let new_key = normalize_path_string(new_path);
        let mut state = self
            .state
            .lock()
            .map_err(|_| ConfigLoadError::Io("configuration lock poisoned".into()))?;
        self.ensure_writable(&state)?;
        if old_key.is_empty() || new_key.is_empty() || old_key == new_key {
            return Ok(ConfigMigrationOutcome {
                config: state.config.clone(),
                migrated_sections: Vec::new(),
                skipped_conflicts: Vec::new(),
            });
        }

        let mut next = state.config.clone();
        let mut migrated = Vec::new();
        let mut skipped = Vec::new();
        let old_basename = Path::new(&old_key)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned());
        let new_basename = Path::new(&new_key)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| new_key.clone());

        // recent
        if let Some(old_idx) = next.recent.iter().position(|r| r.path == old_key) {
            if next.recent.iter().any(|r| r.path == new_key) {
                next.recent.remove(old_idx);
                skipped.push("recent".into());
            } else {
                let entry = &mut next.recent[old_idx];
                entry.path = new_key.clone();
                if entry.name.is_none() || entry.name == old_basename {
                    entry.name = Some(new_basename.clone());
                }
                migrated.push("recent".into());
            }
        }

        // favorites
        if let Some(old_idx) = next.favorites.iter().position(|f| f.path == old_key) {
            if next.favorites.iter().any(|f| f.path == new_key) {
                next.favorites.remove(old_idx);
                skipped.push("favorites".into());
            } else {
                let entry = &mut next.favorites[old_idx];
                entry.path = new_key.clone();
                if entry.name.is_empty() || old_basename.as_deref() == Some(entry.name.as_str()) {
                    entry.name = new_basename.clone();
                }
                migrated.push("favorites".into());
            }
        }

        // openTabs & activeTabPath
        let mut tabs_changed = false;
        let has_new_tab = next.open_tabs.iter().any(|p| p == &new_key);
        next.open_tabs = next
            .open_tabs
            .into_iter()
            .filter_map(|tab| {
                if tab == old_key {
                    tabs_changed = true;
                    if has_new_tab {
                        None
                    } else {
                        Some(new_key.clone())
                    }
                } else {
                    Some(tab)
                }
            })
            .collect();
        if next.active_tab_path.as_deref() == Some(old_key.as_str()) {
            next.active_tab_path = Some(new_key.clone());
            tabs_changed = true;
        }
        if tabs_changed {
            migrated.push("openTabs".into());
        }

        // workspaces (preserves unknown extra fields, never overwrites target)
        if let Some(ws) = next.workspaces.remove(&old_key) {
            if next.workspaces.contains_key(&new_key) {
                skipped.push("workspaces".into());
            } else {
                next.workspaces.insert(new_key.clone(), ws);
                migrated.push("workspaces".into());
            }
        }

        // repoSettings (preserves proxy and unknown extra fields, never overwrites target)
        if let Some(settings) = next.repo_settings.remove(&old_key) {
            if let std::collections::btree_map::Entry::Vacant(slot) =
                next.repo_settings.entry(new_key)
            {
                slot.insert(settings);
                migrated.push("repoSettings".into());
            } else {
                skipped.push("repoSettings".into());
            }
        }

        let config = if migrated.is_empty() && skipped.is_empty() {
            state.config.clone()
        } else {
            self.persist_locked(&mut state, next)?
        };
        Ok(ConfigMigrationOutcome {
            config,
            migrated_sections: migrated,
            skipped_conflicts: skipped,
        })
    }

    /// Removes stale entries for a removed worktree path without touching unrelated
    /// repositories or unknown extension fields on `repoSettings`.
    pub fn remove_stale_repo_path(
        &self,
        removed_path: &str,
    ) -> Result<ConfigMigrationOutcome, ConfigLoadError> {
        let key = normalize_path_string(removed_path);
        let mut state = self
            .state
            .lock()
            .map_err(|_| ConfigLoadError::Io("configuration lock poisoned".into()))?;
        self.ensure_writable(&state)?;
        if key.is_empty() {
            return Ok(ConfigMigrationOutcome {
                config: state.config.clone(),
                migrated_sections: Vec::new(),
                skipped_conflicts: Vec::new(),
            });
        }

        let mut next = state.config.clone();
        let mut removed = Vec::new();
        let mut preserved = Vec::new();

        let prev_recent = next.recent.len();
        next.recent.retain(|r| r.path != key);
        if next.recent.len() != prev_recent {
            removed.push("recent".into());
        }

        let prev_fav = next.favorites.len();
        next.favorites.retain(|f| f.path != key);
        if next.favorites.len() != prev_fav {
            removed.push("favorites".into());
        }

        let prev_tabs = next.open_tabs.len();
        next.open_tabs.retain(|p| p != &key);
        let active_cleared = if next.active_tab_path.as_deref() == Some(key.as_str()) {
            next.active_tab_path = None;
            true
        } else {
            false
        };
        if next.open_tabs.len() != prev_tabs || active_cleared {
            removed.push("openTabs".into());
        }

        if next.workspaces.remove(&key).is_some() {
            removed.push("workspaces".into());
        }

        if let Some(settings) = next.repo_settings.get_mut(&key) {
            if settings.proxy.take().is_some() {
                removed.push("repoSettings.proxy".into());
            }
            if settings.extra.is_empty() {
                next.repo_settings.remove(&key);
            } else {
                preserved.push("repoSettings.extra".into());
            }
        }

        let config = if removed.is_empty() {
            state.config.clone()
        } else {
            self.persist_locked(&mut state, next)?
        };
        Ok(ConfigMigrationOutcome {
            config,
            migrated_sections: removed,
            skipped_conflicts: preserved,
        })
    }
}

fn sync_file(path: &Path) -> std::io::Result<()> {
    let file = File::open(path)?;
    file.sync_all()
}

pub fn atomic_write(dir: &Path, target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let base_name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| CONFIG_FILE_NAME.to_string());
    let temp_name = format!(
        ".{base_name}.tmp-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let temp_path = dir.join(temp_name);
    let write_result = (|| -> std::io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        let mut file = options.open(&temp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        replace_file_atomically(&temp_path, target)?;
        // Persist the directory entry on Unix. Windows does not allow opening
        // directories for sync with std::fs::File.
        #[cfg(unix)]
        {
            if let Ok(dir_handle) = File::open(dir) {
                let _ = dir_handle.sync_all();
            }
        }
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    write_result
}

fn replace_file_atomically(temp_path: &Path, target: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        // On Windows, antivirus or file indexers can briefly hold a handle to `target`
        // during atomic replacement. Retry transient sharing/permission errors briefly
        // without deleting `target` first so an existing valid file is never lost.
        const MAX_ATTEMPTS: usize = 4;
        for attempt in 0..MAX_ATTEMPTS {
            match fs::rename(temp_path, target) {
                Ok(()) => return Ok(()),
                Err(err)
                    if attempt + 1 < MAX_ATTEMPTS
                        && matches!(
                            err.kind(),
                            std::io::ErrorKind::PermissionDenied
                                | std::io::ErrorKind::AlreadyExists
                        ) =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(15 * (attempt as u64 + 1)));
                }
                Err(err) => return Err(err),
            }
        }
        fs::rename(temp_path, target)
    }
    #[cfg(not(windows))]
    {
        fs::rename(temp_path, target)
    }
}

pub type SharedConfigStore = Arc<ConfigStore>;

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_config() -> RepoConfig {
        RepoConfig {
            version: REPO_CONFIG_VERSION,
            recent: vec![RecentRepo {
                path: "/tmp/repo-a".into(),
                name: Some("repo-a".into()),
                last_opened_at: Some(100),
            }],
            favorites: vec![FavoriteRepo {
                path: "/tmp/repo-b".into(),
                name: "repo-b".into(),
                group_id: Some("group-1".into()),
            }],
            groups: vec![FavoriteGroup {
                id: "group-1".into(),
                name: "Work".into(),
            }],
            open_tabs: vec!["/tmp/repo-a".into(), "/tmp/repo-b".into()],
            active_tab_path: Some("/tmp/repo-b".into()),
            restore_workspace: true,
            workspaces: BTreeMap::from([(
                "/tmp/repo-a".into(),
                PersistedWorkspace {
                    active_view: Some("changes".into()),
                    selected_commit_oid: Some("a".repeat(40)),
                    graph_scope: Some("currentBranch".into()),
                    graph_sort: Some("topo".into()),
                    graph_search: Some("fix".into()),
                    diff_view_mode: Some("split".into()),
                    changes_selection: Some(PersistedChangesSelection {
                        section: "unstaged".into(),
                        path: "src/lib.rs".into(),
                        orig_path: None,
                    }),
                    graph_scroll_top: Some(420.0),
                    graph_anchor_oid: Some("b".repeat(40)),
                    history: Some(PersistedHistoryWorkspace {
                        display_path: Some("src/lib.rs".into()),
                        history_path: Some("src/lib.rs".into()),
                        start_kind: Some("head".into()),
                        start_oid: Some("c".repeat(40)),
                        active_tab: Some("blame".into()),
                        blame_options_ignore_whitespace: Some(true),
                        blame_trail: Some(vec![PersistedBlameTrailEntry {
                            target_mode: Some("commit".into()),
                            target_oid: Some("d".repeat(40)),
                            target_path: Some("src/lib.rs".into()),
                            selected_line: Some(7),
                            scroll_top: Some(12.0),
                            label: Some("Blame".into()),
                        }]),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )]),
            repo_settings: BTreeMap::new(),
            extra: BTreeMap::new(),
        }
    }

    #[test]
    fn config_round_trip_and_normalization() {
        let mut config = sample_config();
        config.recent.push(RecentRepo {
            path: " /tmp/repo-a ".into(),
            name: None,
            last_opened_at: None,
        });
        config.open_tabs.push("/tmp/repo-a".into());
        config.favorites.push(FavoriteRepo {
            path: "/tmp/repo-c".into(),
            name: " ".into(),
            group_id: Some("missing-group".into()),
        });
        config.favorites[0].group_id = Some("missing-group".into());

        let json = config.to_json_string().unwrap();
        let (parsed, migrated) = RepoConfig::from_json_str(&json).unwrap();
        assert!(!migrated);
        assert_eq!(parsed.recent.len(), 1);
        assert_eq!(parsed.open_tabs, vec!["/tmp/repo-a", "/tmp/repo-b"]);
        let favorite_b = parsed
            .favorites
            .iter()
            .find(|favorite| favorite.path == "/tmp/repo-b")
            .unwrap();
        assert_eq!(favorite_b.group_id, None);
        assert!(parsed.groups.iter().any(|group| group.id == "group-1"));
        let workspace = parsed.workspaces.get("/tmp/repo-a").unwrap();
        assert_eq!(workspace.active_view.as_deref(), Some("changes"));
        assert_eq!(
            workspace
                .history
                .as_ref()
                .unwrap()
                .blame_trail
                .as_ref()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(parsed.version, REPO_CONFIG_VERSION);
    }

    #[test]
    fn legacy_config_and_legacy_recent_migrate() {
        let legacy = r#"{
            "recent": ["/tmp/repo-b", "/tmp/repo-a", "/tmp/repo-a"],
            "favorites": ["/tmp/fav"],
            "openTabs": [{"path": "/tmp/repo-b"}, {"path": "/tmp/repo-b"}],
            "activeTabPath": "/tmp/repo-b",
            "workspaces": {
                "/tmp/repo-b": {
                    "activeView": "invalid",
                    "selectedCommitOid": "NOT-AN-OID",
                    "changesSelection": {"section": "bad", "path": "x"},
                    "diffViewMode": "split",
                    "graphScrollTop": -5
                }
            }
        }"#;
        let (mut config, migrated) = RepoConfig::from_json_str(legacy).unwrap();
        assert!(migrated);
        assert_eq!(config.version, 1);
        assert!(config.restore_workspace);
        assert_eq!(config.recent.len(), 2);
        assert_eq!(config.favorites[0].name, "fav");
        assert_eq!(config.open_tabs, vec!["/tmp/repo-b"]);
        let ws = config.workspaces.get("/tmp/repo-b").unwrap();
        assert_eq!(ws.active_view, None);
        assert_eq!(ws.selected_commit_oid, None);
        assert_eq!(ws.changes_selection, None);
        assert_eq!(ws.graph_scroll_top, None);
        assert_eq!(ws.diff_view_mode.as_deref(), Some("split"));

        let changed = config.merge_legacy_recent(
            &[
                "/tmp/repo-c".into(),
                "/tmp/repo-a".into(),
                "/tmp/repo-c".into(),
            ],
            500,
        );
        assert!(changed);
        assert_eq!(config.recent[0].path, "/tmp/repo-c");
        assert_eq!(config.recent[0].last_opened_at, Some(500));
        assert!(
            config
                .recent
                .iter()
                .any(|entry| entry.path == "/tmp/repo-a")
        );
        let count = config.recent.len();
        assert!(!config.merge_legacy_recent(&["/tmp/repo-a".into()], 600));
        assert_eq!(config.recent.len(), count);
    }

    #[test]
    fn future_version_is_rejected_and_preserved_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(dir.path().to_path_buf());
        let future = r#"{"version": 99, "recent": [{"path": "/tmp/x"}]}"#;
        fs::write(store.path(), future).unwrap();
        assert!(
            store
                .load(&[], 1)
                .unwrap_err()
                .to_string()
                .contains("newer")
        );
        assert!(store.save(RepoConfig::default()).is_err());
        assert_eq!(fs::read_to_string(store.path()).unwrap(), future);
        assert!(RepoConfig::from_json_str(r#"{"version": 4294967297}"#).is_err());
    }

    #[test]
    fn corrupt_file_is_backed_up_and_recovered() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(dir.path().to_path_buf());
        let corrupt = b"{ not valid json";
        fs::write(store.path(), corrupt).unwrap();
        let result = store.load(&["/tmp/legacy-repo".into()], 1234).unwrap();
        let notice = result.notice.unwrap();
        assert!(notice.contains("preserved"));
        assert_eq!(result.config.recent[0].path, "/tmp/legacy-repo");
        assert_eq!(result.missing_paths, vec!["/tmp/legacy-repo"]);
        let backups: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().contains(".corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(backups[0].path()).unwrap(), corrupt);

        // Saving afterwards produces a new valid config without touching the backup.
        store.save(result.config).unwrap();
        let loaded = store.load(&[], 2).unwrap();
        assert!(loaded.notice.is_none());
        assert_eq!(loaded.config.recent[0].path, "/tmp/legacy-repo");
        assert_eq!(fs::read(backups[0].path()).unwrap(), corrupt);
    }

    #[test]
    fn atomic_save_replaces_complete_file_without_temp_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(dir.path().to_path_buf());
        let first = sample_config();
        store.save(first.clone()).unwrap();
        let mut second = first;
        second.recent = vec![RecentRepo {
            path: "/tmp/repo-z".into(),
            name: Some("repo-z".into()),
            last_opened_at: Some(999),
        }];
        store.save(second.clone()).unwrap();
        let raw = fs::read_to_string(store.path()).unwrap();
        let (parsed, _) = RepoConfig::from_json_str(&raw).unwrap();
        assert_eq!(parsed.recent[0].path, "/tmp/repo-z");
        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty());
        assert!(parsed.workspaces.contains_key("/tmp/repo-a"));
    }

    #[test]
    fn path_normalization_handles_unicode_spaces_and_relative_aliases() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("仓库 空格 (特殊)");
        fs::create_dir_all(&repo).unwrap();
        let normalized = normalize_path_string(&repo.to_string_lossy());
        assert!(normalized.ends_with("仓库 空格 (特殊)"));
        let with_dot = repo.join(".");
        let normalized_dot = normalize_path_string(&with_dot.to_string_lossy());
        assert_eq!(normalized_dot, normalized);
        // Windows canonicalize returns a verbatim path. Check filesystem
        // identity separately from the user-facing representation.
        assert_eq!(
            fs::canonicalize(&normalized_dot).unwrap(),
            fs::canonicalize(&repo).unwrap()
        );
        #[cfg(windows)]
        {
            assert!(!normalized.starts_with(r"\\?\"));
            assert_eq!(
                simplify_canonical_path(Path::new(r"\\?\UNC\server\share\仓库 空格")),
                r"\\server\share\仓库 空格"
            );
        }
        assert_eq!(normalize_path_string("   "), "");
        assert_eq!(
            normalize_path_string("/tmp/missing/a/../b"),
            "/tmp/missing/a/../b"
        );
    }

    #[test]
    fn camel_case_json_and_reserved_repo_settings_round_trip() {
        let mut config = RepoConfig::default();
        config.repo_settings.insert(
            r"C:\Users\测试 用户\repo".to_string(),
            RepoSettings {
                proxy: Some(serde_json::json!({
                    "mode": "future-http-proxy",
                    "url": "http://127.0.0.1:8080"
                })),
                extra: BTreeMap::new(),
            },
        );
        config.recent.push(RecentRepo {
            path: r"C:\Users\测试 用户\repo".to_string(),
            name: Some("repo".into()),
            last_opened_at: Some(55),
        });
        let json = config.to_json_string().unwrap();
        assert!(json.contains("\"lastOpenedAt\""));
        assert!(json.contains("\"restoreWorkspace\""));
        assert!(json.contains("\"repoSettings\""));
        let (parsed, migrated) = RepoConfig::from_json_str(&json).unwrap();
        assert!(!migrated);
        assert_eq!(parsed.recent[0].path, r"C:\Users\测试 用户\repo");
        assert_eq!(
            parsed.repo_settings[r"C:\Users\测试 用户\repo"]
                .proxy
                .as_ref()
                .unwrap()["mode"],
            "future-http-proxy"
        );
    }

    #[test]
    fn missing_paths_deduplicates_recent_and_favorites() {
        let dir = tempfile::tempdir().unwrap();
        let existing = dir.path().join("exists");
        fs::create_dir_all(&existing).unwrap();
        let missing = dir.path().join("missing");
        let config = RepoConfig {
            recent: vec![
                RecentRepo {
                    path: existing.to_string_lossy().into_owned(),
                    name: None,
                    last_opened_at: None,
                },
                RecentRepo {
                    path: missing.to_string_lossy().into_owned(),
                    name: None,
                    last_opened_at: None,
                },
            ],
            favorites: vec![FavoriteRepo {
                path: missing.to_string_lossy().into_owned(),
                name: "missing".into(),
                group_id: None,
            }],
            ..Default::default()
        };
        let missing_paths = config.missing_paths();
        assert_eq!(missing_paths.len(), 1);
        assert!(missing_paths[0].ends_with("missing"));
    }

    #[test]
    fn proxy_updates_preserve_unknown_fields_and_ignore_stale_workspace_saves() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(dir.path().to_path_buf());
        let initial = r#"{
            "version": 1,
            "unknownTopLevel": { "keep": true },
            "recent": [{ "path": "/tmp/repo-a", "name": "repo-a" }],
            "openTabs": ["/tmp/repo-a"],
            "activeTabPath": "/tmp/repo-a",
            "workspaces": {
                "/tmp/repo-a": { "activeView": "graph", "futureWsField": 42 }
            },
            "repoSettings": {
                "/tmp/repo-a": {
                    "proxy": { "mode": "future-http-proxy", "url": "http://127.0.0.1:8888" },
                    "futureSetting": "keep-me"
                },
                "/tmp/repo-b": {
                    "proxy": { "mode": "disabled" }
                }
            }
        }"#;
        fs::write(store.path(), initial).unwrap();
        store.load(&[], 100).unwrap();

        let state_a = store.repo_proxy_state("/tmp/repo-a", "repo-a").unwrap();
        assert!(state_a.invalid_saved_message.is_some());
        assert!(matches!(
            store.repo_proxy_resolution("/tmp/repo-a"),
            ProxyConfigResolution::Invalid { .. }
        ));

        let mut stale = store.current();
        stale.repo_settings.clear();
        stale.extra.clear();
        stale
            .workspaces
            .get_mut("/tmp/repo-a")
            .unwrap()
            .extra
            .clear();
        store.save_preserving_repo_settings(stale).unwrap();
        let raw_after_stale: Value =
            serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert_eq!(raw_after_stale["unknownTopLevel"]["keep"], true);
        assert_eq!(
            raw_after_stale["workspaces"]["/tmp/repo-a"]["futureWsField"],
            42
        );
        assert_eq!(
            raw_after_stale["repoSettings"]["/tmp/repo-a"]["proxy"]["mode"],
            "future-http-proxy"
        );
        assert_eq!(
            raw_after_stale["repoSettings"]["/tmp/repo-a"]["futureSetting"],
            "keep-me"
        );

        store
            .update_repo_proxy("/tmp/repo-a", &ProxyConfig::custom("http://127.0.0.1:7890"))
            .unwrap();
        let state_a = store.repo_proxy_state("/tmp/repo-a", "repo-a").unwrap();
        assert_eq!(state_a.proxy, ProxyConfig::custom("http://127.0.0.1:7890"));
        assert!(state_a.invalid_saved_message.is_none());
        let state_b = store.repo_proxy_state("/tmp/repo-b", "repo-b").unwrap();
        assert_eq!(state_b.proxy, ProxyConfig::disabled());

        store
            .update_repo_proxy("/tmp/repo-a", &ProxyConfig::follow_system())
            .unwrap();
        let raw_after_reset: Value =
            serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert!(
            raw_after_reset["repoSettings"]["/tmp/repo-a"]
                .get("proxy")
                .is_none()
        );
        assert_eq!(
            raw_after_reset["repoSettings"]["/tmp/repo-a"]["futureSetting"],
            "keep-me"
        );
        store
            .update_repo_proxy("/tmp/repo-b", &ProxyConfig::follow_system())
            .unwrap();
        let raw_final: Value =
            serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert!(raw_final["repoSettings"].get("/tmp/repo-b").is_none());
    }

    #[test]
    fn unavailable_configuration_never_falls_back_to_system_proxy() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(dir.path().to_path_buf());
        fs::write(store.path(), r#"{"version": 99}"#).unwrap();
        assert!(matches!(
            store.repo_proxy_resolution("/repo"),
            ProxyConfigResolution::Invalid { .. }
        ));
        assert!(store.load(&[], 1).is_err());
        assert!(matches!(
            store.repo_proxy_resolution("/repo"),
            ProxyConfigResolution::Invalid { .. }
        ));
    }

    #[test]
    fn future_config_blocks_proxy_writes_and_concurrent_updates_preserve_all_repos() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(ConfigStore::new(dir.path().to_path_buf()));
        let future = r#"{"version": 99}"#;
        fs::write(store.path(), future).unwrap();
        assert!(store.load(&[], 1).is_err());
        let state = store.repo_proxy_state("/tmp/a", "a").unwrap();
        assert!(!state.can_save);
        assert!(state.save_disabled_reason.is_some());
        assert!(
            store
                .update_repo_proxy("/tmp/a", &ProxyConfig::disabled())
                .is_err()
        );
        assert_eq!(fs::read_to_string(store.path()).unwrap(), future);

        let dir2 = tempfile::tempdir().unwrap();
        let store2 = Arc::new(ConfigStore::new(dir2.path().to_path_buf()));
        store2.load(&[], 1).unwrap();
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let s = Arc::clone(&store2);
                std::thread::spawn(move || {
                    let path = format!("/tmp/repo-{i}");
                    let cfg = if i % 2 == 0 {
                        ProxyConfig::disabled()
                    } else {
                        ProxyConfig::custom(format!("http://127.0.0.1:{}", 7800 + i))
                    };
                    s.update_repo_proxy(&path, &cfg).unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        for i in 0..8 {
            let path = format!("/tmp/repo-{i}");
            let st = store2.repo_proxy_state(&path, "r").unwrap();
            let expected = if i % 2 == 0 {
                ProxyConfig::disabled()
            } else {
                ProxyConfig::custom(format!("http://127.0.0.1:{}", 7800 + i))
            };
            assert_eq!(st.proxy, expected);
        }
    }

    #[test]
    fn migrate_and_remove_worktree_paths_preserve_conflicts_and_unknown_fields() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(dir.path().to_path_buf());
        let initial = r#"{
            "version": 1,
            "unknownRoot": "keep-root",
            "recent": [
                { "path": "/tmp/wt-old", "name": "wt-old", "lastOpenedAt": 100 },
                { "path": "/tmp/unrelated", "name": "unrelated", "lastOpenedAt": 200 }
            ],
            "favorites": [
                { "path": "/tmp/wt-old", "name": "My WT", "groupId": "g1" }
            ],
            "groups": [{ "id": "g1", "name": "Work" }],
            "openTabs": ["/tmp/wt-old", "/tmp/unrelated"],
            "activeTabPath": "/tmp/wt-old",
            "workspaces": {
                "/tmp/wt-old": { "activeView": "changes", "futureWs": 7 },
                "/tmp/unrelated": { "activeView": "graph" }
            },
            "repoSettings": {
                "/tmp/wt-old": {
                    "proxy": { "mode": "custom", "url": "http://127.0.0.1:8080" },
                    "futureExt": true
                },
                "/tmp/unrelated": {
                    "proxy": { "mode": "disabled" }
                }
            }
        }"#;
        fs::write(store.path(), initial).unwrap();
        store.load(&[], 1).unwrap();

        // Successful migration moves every key and preserves custom favorite name & unknown fields.
        let outcome = store
            .migrate_repo_path("/tmp/wt-old", "/tmp/wt-new")
            .unwrap();
        assert!(outcome.skipped_conflicts.is_empty());
        assert!(outcome.migrated_sections.contains(&"recent".to_string()));
        assert!(outcome.migrated_sections.contains(&"favorites".to_string()));
        assert!(
            outcome
                .migrated_sections
                .contains(&"workspaces".to_string())
        );
        assert!(
            outcome
                .migrated_sections
                .contains(&"repoSettings".to_string())
        );

        let raw: Value = serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert_eq!(raw["unknownRoot"], "keep-root");
        assert_eq!(raw["favorites"][0]["path"], "/tmp/wt-new");
        assert_eq!(raw["favorites"][0]["name"], "My WT");
        assert_eq!(raw["workspaces"]["/tmp/wt-new"]["futureWs"], 7);
        assert!(raw["workspaces"].get("/tmp/wt-old").is_none());
        assert_eq!(
            raw["repoSettings"]["/tmp/wt-new"]["proxy"]["url"],
            "http://127.0.0.1:8080"
        );
        assert_eq!(raw["repoSettings"]["/tmp/wt-new"]["futureExt"], true);
        assert_eq!(
            raw["repoSettings"]["/tmp/unrelated"]["proxy"]["mode"],
            "disabled"
        );

        // Conflict protection: moving onto a path that already has settings must NOT overwrite target.
        let conflict = store
            .migrate_repo_path("/tmp/wt-new", "/tmp/unrelated")
            .unwrap();
        assert!(conflict.skipped_conflicts.contains(&"recent".to_string()));
        assert!(
            conflict
                .skipped_conflicts
                .contains(&"workspaces".to_string())
        );
        assert!(
            conflict
                .skipped_conflicts
                .contains(&"repoSettings".to_string())
        );
        let after_conflict: Value =
            serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert_eq!(
            after_conflict["repoSettings"]["/tmp/unrelated"]["proxy"]["mode"],
            "disabled"
        );
        assert_eq!(
            after_conflict["workspaces"]["/tmp/unrelated"]["activeView"],
            "graph"
        );

        // Removing a stale path drops recent/favorites/tabs/workspaces/proxy while keeping extra fields.
        store
            .update_repo_proxy("/tmp/rm-me", &ProxyConfig::custom("http://127.0.0.1:7890"))
            .unwrap();
        let mut with_extra = store.current();
        with_extra
            .repo_settings
            .get_mut("/tmp/rm-me")
            .unwrap()
            .extra
            .insert("keepField".into(), serde_json::json!(99));
        with_extra.recent.push(RecentRepo {
            path: "/tmp/rm-me".into(),
            name: Some("rm-me".into()),
            last_opened_at: Some(300),
        });
        store.save(with_extra).unwrap();
        let rm_out = store.remove_stale_repo_path("/tmp/rm-me").unwrap();
        assert!(rm_out.migrated_sections.contains(&"recent".to_string()));
        assert!(
            rm_out
                .migrated_sections
                .contains(&"repoSettings.proxy".to_string())
        );
        assert!(
            rm_out
                .skipped_conflicts
                .contains(&"repoSettings.extra".to_string())
        );
        let after_rm: Value =
            serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert!(
            after_rm["repoSettings"]["/tmp/rm-me"]
                .get("proxy")
                .is_none()
        );
        assert_eq!(after_rm["repoSettings"]["/tmp/rm-me"]["keepField"], 99);
        assert_eq!(
            after_rm["repoSettings"]["/tmp/unrelated"]["proxy"]["mode"],
            "disabled"
        );

        // Future config version blocks migration and preserves file untouched.
        let future = r#"{"version": 99}"#;
        fs::write(store.path(), future).unwrap();
        assert!(store.load(&[], 1).is_err());
        assert!(store.migrate_repo_path("/a", "/b").is_err());
        assert_eq!(fs::read_to_string(store.path()).unwrap(), future);
    }
}
