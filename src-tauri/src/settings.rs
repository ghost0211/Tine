use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::config::atomic_write;

pub const APP_SETTINGS_VERSION: u32 = 1;
pub const SETTINGS_FILE_NAME: &str = "settings.json";

pub const DEFAULT_UI_FONT_FAMILY: &str = "system";
pub const DEFAULT_UI_FONT_SIZE: u16 = 13;
pub const MIN_UI_FONT_SIZE: u16 = 11;
pub const MAX_UI_FONT_SIZE: u16 = 18;

pub const DEFAULT_CODE_FONT_FAMILY: &str = "default";
pub const DEFAULT_CODE_FONT_SIZE: u16 = 12;
pub const MIN_CODE_FONT_SIZE: u16 = 10;
pub const MAX_CODE_FONT_SIZE: u16 = 24;

pub const MAX_FONT_FAMILY_CHARS: usize = 120;

static BACKUP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

impl ThemeMode {
    pub fn from_str_strict(raw: &str) -> Option<Self> {
        match raw.trim() {
            "system" => Some(Self::System),
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    pub fn to_tauri_theme(self) -> Option<tauri::Theme> {
        match self {
            Self::System => None,
            Self::Light => Some(tauri::Theme::Light),
            Self::Dark => Some(tauri::Theme::Dark),
        }
    }
}

fn default_settings_version() -> u32 {
    APP_SETTINGS_VERSION
}

fn default_ui_font_family() -> String {
    DEFAULT_UI_FONT_FAMILY.to_string()
}

fn default_ui_font_size() -> u16 {
    DEFAULT_UI_FONT_SIZE
}

fn default_code_font_family() -> String {
    DEFAULT_CODE_FONT_FAMILY.to_string()
}

fn default_code_font_size() -> u16 {
    DEFAULT_CODE_FONT_SIZE
}

/// Application-wide visual appearance preferences stored in `settings.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    #[serde(default)]
    pub theme: ThemeMode,
    #[serde(default = "default_ui_font_family")]
    pub ui_font_family: String,
    #[serde(default = "default_ui_font_size")]
    pub ui_font_size: u16,
    #[serde(default = "default_code_font_family")]
    pub code_font_family: String,
    #[serde(default = "default_code_font_size")]
    pub code_font_size: u16,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme: ThemeMode::System,
            ui_font_family: default_ui_font_family(),
            ui_font_size: DEFAULT_UI_FONT_SIZE,
            code_font_family: default_code_font_family(),
            code_font_size: DEFAULT_CODE_FONT_SIZE,
            extra: BTreeMap::new(),
        }
    }
}

/// Validated update payload sent from the frontend when saving appearance preferences.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceUpdateInput {
    pub theme: String,
    pub ui_font_family: String,
    pub ui_font_size: i64,
    pub code_font_family: String,
    pub code_font_size: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedAppearance {
    pub theme: ThemeMode,
    pub ui_font_family: String,
    pub ui_font_size: u16,
    pub code_font_family: String,
    pub code_font_size: u16,
}

/// Validates a font preset key or safe custom font family name.
/// Rejects empty values, excessive length, control characters, and CSS syntax delimiters.
pub fn validate_font_family(raw: &str, field: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} cannot be empty."));
    }
    let char_count = trimmed.chars().count();
    if char_count > MAX_FONT_FAMILY_CHARS {
        return Err(format!(
            "{field} exceeds maximum length of {MAX_FONT_FAMILY_CHARS} characters."
        ));
    }
    for ch in trimmed.chars() {
        if ch.is_control()
            || matches!(
                ch,
                ';' | '{' | '}' | '(' | ')' | '"' | '\'' | '\\' | '/' | '<' | '>' | '`'
            )
        {
            return Err(format!("{field} contains unsupported characters."));
        }
    }
    Ok(trimmed.to_string())
}

impl AppearanceUpdateInput {
    pub fn validate(&self) -> Result<ValidatedAppearance, String> {
        let theme = ThemeMode::from_str_strict(&self.theme).ok_or_else(|| {
            format!(
                "Invalid theme '{}'. Expected 'system', 'light', or 'dark'.",
                self.theme
            )
        })?;
        let ui_font_family = validate_font_family(&self.ui_font_family, "uiFontFamily")?;
        if !(i64::from(MIN_UI_FONT_SIZE)..=i64::from(MAX_UI_FONT_SIZE)).contains(&self.ui_font_size)
        {
            return Err(format!(
                "uiFontSize must be between {MIN_UI_FONT_SIZE} and {MAX_UI_FONT_SIZE}."
            ));
        }
        let code_font_family = validate_font_family(&self.code_font_family, "codeFontFamily")?;
        if !(i64::from(MIN_CODE_FONT_SIZE)..=i64::from(MAX_CODE_FONT_SIZE))
            .contains(&self.code_font_size)
        {
            return Err(format!(
                "codeFontSize must be between {MIN_CODE_FONT_SIZE} and {MAX_CODE_FONT_SIZE}."
            ));
        }
        Ok(ValidatedAppearance {
            theme,
            ui_font_family,
            ui_font_size: self.ui_font_size as u16,
            code_font_family,
            code_font_size: self.code_font_size as u16,
        })
    }
}

/// Top-level application settings persisted in `settings.json`.
/// Unknown top-level sections and unknown nested keys inside `appearance`
/// are preserved verbatim for forward compatibility.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_settings_version")]
    pub version: u32,
    #[serde(default)]
    pub appearance: AppearanceSettings,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            version: APP_SETTINGS_VERSION,
            appearance: AppearanceSettings::default(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettingsState {
    pub settings: AppSettings,
    pub revision: u64,
    pub last_client_seq: u64,
    pub can_save: bool,
    pub save_disabled_reason: Option<String>,
    pub notice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_theme: Option<String>,
}

#[derive(Debug, Clone)]
pub enum SettingsError {
    InvalidInput(String),
    Io(String),
}

impl std::fmt::Display for SettingsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidInput(msg) | Self::Io(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for SettingsError {}

enum ParseOutcome {
    Current {
        settings: AppSettings,
        warnings: Vec<String>,
    },
    FutureVersion {
        version: u64,
        fallback_settings: AppSettings,
    },
}

fn parse_u16_in_range(value: &Value, min: u16, max: u16) -> Option<u16> {
    let raw = value.as_u64()?;
    if raw >= u64::from(min) && raw <= u64::from(max) {
        Some(raw as u16)
    } else {
        None
    }
}

fn parse_appearance_object(
    map: &Map<String, Value>,
    warnings: &mut Vec<String>,
) -> AppearanceSettings {
    let mut appearance = AppearanceSettings::default();
    for (key, value) in map {
        match key.as_str() {
            "theme" => {
                if let Some(mode) = value.as_str().and_then(ThemeMode::from_str_strict) {
                    appearance.theme = mode;
                } else {
                    warnings.push("appearance.theme was invalid and reset to 'system'.".into());
                }
            }
            "uiFontFamily" => {
                if let Some(valid) = value
                    .as_str()
                    .and_then(|raw| validate_font_family(raw, "uiFontFamily").ok())
                {
                    appearance.ui_font_family = valid;
                } else {
                    warnings
                        .push("appearance.uiFontFamily was invalid and reset to default.".into());
                }
            }
            "uiFontSize" => {
                if let Some(size) = parse_u16_in_range(value, MIN_UI_FONT_SIZE, MAX_UI_FONT_SIZE) {
                    appearance.ui_font_size = size;
                } else {
                    warnings.push(format!(
                        "appearance.uiFontSize was out of range ({MIN_UI_FONT_SIZE}-{MAX_UI_FONT_SIZE}) and reset to {DEFAULT_UI_FONT_SIZE}."
                    ));
                }
            }
            "codeFontFamily" => {
                if let Some(valid) = value
                    .as_str()
                    .and_then(|raw| validate_font_family(raw, "codeFontFamily").ok())
                {
                    appearance.code_font_family = valid;
                } else {
                    warnings
                        .push("appearance.codeFontFamily was invalid and reset to default.".into());
                }
            }
            "codeFontSize" => {
                if let Some(size) =
                    parse_u16_in_range(value, MIN_CODE_FONT_SIZE, MAX_CODE_FONT_SIZE)
                {
                    appearance.code_font_size = size;
                } else {
                    warnings.push(format!(
                        "appearance.codeFontSize was out of range ({MIN_CODE_FONT_SIZE}-{MAX_CODE_FONT_SIZE}) and reset to {DEFAULT_CODE_FONT_SIZE}."
                    ));
                }
            }
            _ => {
                appearance.extra.insert(key.clone(), value.clone());
            }
        }
    }
    appearance
}

impl AppSettings {
    fn parse_json_str(raw: &str) -> Result<ParseOutcome, String> {
        let value: Value = serde_json::from_str(raw).map_err(|err| err.to_string())?;
        Self::parse_value(value)
    }

    fn parse_value(value: Value) -> Result<ParseOutcome, String> {
        let Some(object) = value.as_object() else {
            return Err("settings root must be a JSON object".to_string());
        };

        let version = match object.get("version") {
            None => u64::from(APP_SETTINGS_VERSION),
            Some(v) => v.as_u64().ok_or("invalid settings version")?,
        };

        let mut warnings = Vec::new();
        let mut settings = AppSettings::default();

        for (key, val) in object {
            match key.as_str() {
                "version" => {}
                "appearance" => match val.as_object() {
                    Some(map) => {
                        settings.appearance = parse_appearance_object(map, &mut warnings);
                    }
                    None => {
                        warnings.push(
                            "appearance section was not a JSON object and reset to defaults."
                                .into(),
                        );
                    }
                },
                _ => {
                    settings.extra.insert(key.clone(), val.clone());
                }
            }
        }

        if version > u64::from(APP_SETTINGS_VERSION) {
            return Ok(ParseOutcome::FutureVersion {
                version,
                fallback_settings: settings,
            });
        }

        settings.version = APP_SETTINGS_VERSION;
        Ok(ParseOutcome::Current { settings, warnings })
    }

    pub fn to_json_string(&self) -> Result<String, String> {
        let mut normalized = self.clone();
        normalized.version = APP_SETTINGS_VERSION;
        let mut text = serde_json::to_string_pretty(&normalized).map_err(|err| err.to_string())?;
        text.push('\n');
        Ok(text)
    }
}

struct SettingsStoreState {
    settings: AppSettings,
    loaded: bool,
    revision: u64,
    last_client_seq: u64,
    disk_snapshot: Option<Vec<u8>>,
    save_disabled_reason: Option<String>,
    notice: Option<String>,
}

pub struct SettingsStore {
    dir: PathBuf,
    state: Mutex<SettingsStoreState>,
}

impl SettingsStore {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            state: Mutex::new(SettingsStoreState {
                settings: AppSettings::default(),
                loaded: false,
                revision: 0,
                last_client_seq: 0,
                disk_snapshot: None,
                save_disabled_reason: None,
                notice: None,
            }),
        }
    }

    pub fn path(&self) -> PathBuf {
        self.dir.join(SETTINGS_FILE_NAME)
    }

    fn backup_corrupt_file(&self, raw: &[u8], reason: &str) -> Option<PathBuf> {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let backup = self.dir.join(format!(
            "{SETTINGS_FILE_NAME}.corrupt-{stamp}-{}",
            BACKUP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        if let Some(parent) = backup.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&backup, raw).is_ok() {
            if let Ok(file) = File::open(&backup) {
                let _ = file.sync_all();
            }
            tracing::warn!(
                path = %backup.display(),
                reason,
                "Backed up unreadable application settings"
            );
            Some(backup)
        } else {
            None
        }
    }

    fn snapshot_locked(state: &SettingsStoreState) -> AppSettingsState {
        AppSettingsState {
            settings: state.settings.clone(),
            revision: state.revision,
            last_client_seq: state.last_client_seq,
            can_save: state.save_disabled_reason.is_none(),
            save_disabled_reason: state.save_disabled_reason.clone(),
            notice: state.notice.clone(),
            system_theme: None,
        }
    }

    /// Loads `settings.json` from disk. Never prevents application startup:
    /// unreadable, corrupt, or future-version files fall back gracefully with
    /// clear diagnostics and save protection where required.
    pub fn load(&self) -> AppSettingsState {
        let Ok(mut state) = self.state.lock() else {
            return AppSettingsState {
                settings: AppSettings::default(),
                revision: 0,
                last_client_seq: 0,
                can_save: false,
                save_disabled_reason: Some("Application settings lock poisoned.".into()),
                notice: Some("Failed to access application settings store.".into()),
                system_theme: None,
            };
        };

        let path = self.path();
        state.save_disabled_reason = None;
        state.notice = None;

        let disk = fs::read(&path);
        match &disk {
            Ok(bytes) => match std::str::from_utf8(bytes)
                .map_err(|err| err.to_string())
                .and_then(AppSettings::parse_json_str)
            {
                Ok(ParseOutcome::Current { settings, warnings }) => {
                    state.settings = settings;
                    if !warnings.is_empty() {
                        state.notice = Some(format!(
                            "Some invalid settings were replaced with defaults: {}",
                            warnings.join(" ")
                        ));
                    }
                }
                Ok(ParseOutcome::FutureVersion {
                    version,
                    fallback_settings,
                }) => {
                    let message = format!(
                        "Settings file version {version} is newer than supported version {APP_SETTINGS_VERSION}. Saving is disabled to preserve the newer configuration."
                    );
                    state.settings = fallback_settings;
                    state.save_disabled_reason = Some(message.clone());
                    state.notice = Some(message);
                }
                Err(reason) => {
                    let backup = self.backup_corrupt_file(bytes, &reason);
                    state.settings = AppSettings::default();
                    match backup {
                        Some(backup_path) => {
                            state.notice = Some(format!(
                                "Application settings file was unreadable ({reason}). The original file was preserved at {} and defaults were loaded.",
                                backup_path.display()
                            ));
                        }
                        None => {
                            let message = format!(
                                "Application settings file was unreadable ({reason}) and could not be backed up. Saving is disabled to avoid overwriting it."
                            );
                            state.save_disabled_reason = Some(message.clone());
                            state.notice = Some(message);
                        }
                    }
                }
            },
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                state.settings = AppSettings::default();
            }
            Err(err) => {
                let message = format!(
                    "Failed to read {}: {err}. Using defaults with saving disabled.",
                    path.display()
                );
                state.settings = AppSettings::default();
                state.save_disabled_reason = Some(message.clone());
                state.notice = Some(message);
            }
        }

        state.disk_snapshot = disk.ok();
        state.loaded = true;
        state.revision = state.revision.saturating_add(1);
        Self::snapshot_locked(&state)
    }

    /// Returns cached settings if already loaded, otherwise loads from disk once.
    pub fn get_or_load(&self) -> AppSettingsState {
        let needs_load = self.state.lock().map(|state| !state.loaded).unwrap_or(true);
        if needs_load {
            return self.load();
        }
        match self.state.lock() {
            Ok(state) => Self::snapshot_locked(&state),
            Err(_) => AppSettingsState {
                settings: AppSettings::default(),
                revision: 0,
                last_client_seq: 0,
                can_save: false,
                save_disabled_reason: Some("Application settings lock poisoned.".into()),
                notice: None,
                system_theme: None,
            },
        }
    }

    fn ensure_loaded_and_writable(&self, state: &SettingsStoreState) -> Result<(), SettingsError> {
        if let Some(reason) = &state.save_disabled_reason {
            return Err(SettingsError::Io(reason.clone()));
        }
        // A different instance may have upgraded the file or added sections
        // since startup. Never replace that file with our cached settings.
        let current = match fs::read(self.path()) {
            Ok(bytes) => Some(bytes),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(err) => return Err(SettingsError::Io(err.to_string())),
        };
        if !state.loaded || current != state.disk_snapshot {
            return Err(SettingsError::Io(
                "settings.json changed on disk. Restart Tine to load the new settings before saving.".into(),
            ));
        }
        Ok(())
    }

    fn persist_locked(
        &self,
        state: &mut SettingsStoreState,
        next: AppSettings,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        let json = next.to_json_string().map_err(SettingsError::Io)?;
        fs::create_dir_all(&self.dir).map_err(|err| {
            SettingsError::Io(format!("failed to create settings directory: {err}"))
        })?;
        atomic_write(&self.dir, &self.path(), json.as_bytes()).map_err(|err| {
            SettingsError::Io(format!("failed to save application settings: {err}"))
        })?;
        state.disk_snapshot = Some(json.into_bytes());
        state.settings = next;
        state.loaded = true;
        state.revision = state.revision.saturating_add(1);
        if let Some(seq) = client_seq {
            state.last_client_seq = state.last_client_seq.max(seq);
        }
        state.notice = None;
        Ok(Self::snapshot_locked(state))
    }

    /// Validates and atomically updates only the known appearance fields,
    /// preserving unknown keys inside `appearance` and all other top-level sections.
    pub fn update_appearance(
        &self,
        input: &AppearanceUpdateInput,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        let validated = input.validate().map_err(SettingsError::InvalidInput)?;
        // Ensure disk state is loaded at least once before mutating so unknown fields are preserved.
        let _ = self.get_or_load();
        let mut state = self
            .state
            .lock()
            .map_err(|_| SettingsError::Io("application settings lock poisoned".into()))?;
        self.ensure_loaded_and_writable(&state)?;
        if let Some(seq) = client_seq
            && seq < state.last_client_seq
        {
            return Ok(Self::snapshot_locked(&state));
        }
        let mut next = state.settings.clone();
        next.version = APP_SETTINGS_VERSION;
        next.appearance.theme = validated.theme;
        next.appearance.ui_font_family = validated.ui_font_family;
        next.appearance.ui_font_size = validated.ui_font_size;
        next.appearance.code_font_family = validated.code_font_family;
        next.appearance.code_font_size = validated.code_font_size;
        self.persist_locked(&mut state, next, client_seq)
    }

    /// Resets only the known appearance fields to defaults while preserving
    /// unknown nested keys inside `appearance` and every other top-level section.
    pub fn reset_appearance(
        &self,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        let _ = self.get_or_load();
        let mut state = self
            .state
            .lock()
            .map_err(|_| SettingsError::Io("application settings lock poisoned".into()))?;
        self.ensure_loaded_and_writable(&state)?;
        if let Some(seq) = client_seq
            && seq < state.last_client_seq
        {
            return Ok(Self::snapshot_locked(&state));
        }
        let mut next = state.settings.clone();
        let preserved_extra = std::mem::take(&mut next.appearance.extra);
        next.version = APP_SETTINGS_VERSION;
        next.appearance = AppearanceSettings {
            extra: preserved_extra,
            ..AppearanceSettings::default()
        };
        self.persist_locked(&mut state, next, client_seq)
    }
}

pub type SharedSettingsStore = Arc<SettingsStore>;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{ConfigStore, RecentRepo, RepoConfig};
    use std::sync::Barrier;

    fn sample_input(theme: &str, ui_size: i64, code_size: i64) -> AppearanceUpdateInput {
        AppearanceUpdateInput {
            theme: theme.to_string(),
            ui_font_family: "inter".to_string(),
            ui_font_size: ui_size,
            code_font_family: "jetbrains-mono".to_string(),
            code_font_size: code_size,
        }
    }

    #[test]
    fn first_load_without_file_returns_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        let state = store.load();
        assert!(state.can_save);
        assert!(state.save_disabled_reason.is_none());
        assert!(state.notice.is_none());
        assert_eq!(state.settings, AppSettings::default());
        assert_eq!(state.settings.version, 1);
        assert_eq!(state.settings.appearance.theme, ThemeMode::System);
        assert_eq!(state.settings.appearance.ui_font_family, "system");
        assert_eq!(state.settings.appearance.ui_font_size, 13);
        assert_eq!(state.settings.appearance.code_font_family, "default");
        assert_eq!(state.settings.appearance.code_font_size, 12);
        assert!(!store.path().exists());
    }

    #[test]
    fn save_and_reload_round_trip_without_temp_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        let saved = store
            .update_appearance(&sample_input("light", 15, 14), Some(1))
            .unwrap();
        assert_eq!(saved.settings.appearance.theme, ThemeMode::Light);
        assert_eq!(saved.settings.appearance.ui_font_family, "inter");
        assert_eq!(saved.settings.appearance.ui_font_size, 15);
        assert_eq!(saved.settings.appearance.code_font_family, "jetbrains-mono");
        assert_eq!(saved.settings.appearance.code_font_size, 14);

        let raw = fs::read_to_string(store.path()).unwrap();
        assert!(raw.contains("\"uiFontFamily\": \"inter\""));
        assert!(raw.contains("\"codeFontSize\": 14"));

        let reloaded = SettingsStore::new(dir.path().to_path_buf()).load();
        assert_eq!(reloaded.settings, saved.settings);
        assert!(reloaded.notice.is_none());

        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn missing_fields_use_defaults_and_preserve_valid_fields() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        fs::write(
            store.path(),
            r#"{ "version": 1, "appearance": { "theme": "dark" } }"#,
        )
        .unwrap();
        let loaded = store.load();
        assert!(loaded.notice.is_none());
        assert_eq!(loaded.settings.appearance.theme, ThemeMode::Dark);
        assert_eq!(loaded.settings.appearance.ui_font_family, "system");
        assert_eq!(loaded.settings.appearance.ui_font_size, 13);
        assert_eq!(loaded.settings.appearance.code_font_family, "default");
        assert_eq!(loaded.settings.appearance.code_font_size, 12);
    }

    #[test]
    fn invalid_theme_font_sizes_and_strings_are_sanitized_on_load_and_rejected_on_update() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        fs::write(
            store.path(),
            r#"{
                "version": 1,
                "appearance": {
                    "theme": "neon",
                    "uiFontFamily": "bad;font{}",
                    "uiFontSize": 99,
                    "codeFontFamily": "",
                    "codeFontSize": 4
                }
            }"#,
        )
        .unwrap();
        let loaded = store.load();
        assert!(loaded.can_save);
        assert!(loaded.notice.is_some());
        assert_eq!(loaded.settings.appearance, AppearanceSettings::default());

        assert!(matches!(
            store.update_appearance(&sample_input("sepia", 13, 12), None),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_appearance(&sample_input("dark", 10, 12), None),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_appearance(&sample_input("dark", 19, 12), None),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_appearance(&sample_input("dark", 13, 9), None),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_appearance(&sample_input("dark", 13, 25), None),
            Err(SettingsError::InvalidInput(_))
        ));
        let too_long = AppearanceUpdateInput {
            theme: "dark".into(),
            ui_font_family: "a".repeat(MAX_FONT_FAMILY_CHARS + 1),
            ui_font_size: 13,
            code_font_family: "default".into(),
            code_font_size: 12,
        };
        assert!(matches!(
            store.update_appearance(&too_long, None),
            Err(SettingsError::InvalidInput(_))
        ));
        let injection = AppearanceUpdateInput {
            theme: "dark".into(),
            ui_font_family: "Inter; background: red".into(),
            ui_font_size: 13,
            code_font_family: "default".into(),
            code_font_size: 12,
        };
        assert!(matches!(
            store.update_appearance(&injection, None),
            Err(SettingsError::InvalidInput(_))
        ));
    }

    #[test]
    fn preserves_top_level_and_nested_unknown_fields_across_update_and_reset() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        fs::write(
            store.path(),
            r#"{
                "version": 1,
                "appearance": {
                    "theme": "dark",
                    "uiFontSize": 14,
                    "accentColor": "teal",
                    "nestedFuture": { "density": "compact", "enabled": true }
                },
                "git": { "executablePath": "/usr/local/bin/git" },
                "shortcuts": { "openSettings": "Ctrl+," },
                "language": "zh-CN"
            }"#,
        )
        .unwrap();
        let loaded = store.load();
        assert_eq!(loaded.settings.appearance.theme, ThemeMode::Dark);
        assert_eq!(
            loaded.settings.appearance.extra.get("accentColor"),
            Some(&serde_json::json!("teal"))
        );
        assert_eq!(
            loaded.settings.extra.get("git"),
            Some(&serde_json::json!({ "executablePath": "/usr/local/bin/git" }))
        );

        store
            .update_appearance(&sample_input("light", 16, 15), Some(1))
            .unwrap();
        let after_update: Value =
            serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert_eq!(after_update["appearance"]["theme"], "light");
        assert_eq!(after_update["appearance"]["accentColor"], "teal");
        assert_eq!(
            after_update["appearance"]["nestedFuture"]["density"],
            "compact"
        );
        assert_eq!(after_update["git"]["executablePath"], "/usr/local/bin/git");
        assert_eq!(after_update["shortcuts"]["openSettings"], "Ctrl+,");
        assert_eq!(after_update["language"], "zh-CN");

        store.reset_appearance(Some(2)).unwrap();
        let after_reset: Value =
            serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert_eq!(after_reset["appearance"]["theme"], "system");
        assert_eq!(after_reset["appearance"]["uiFontFamily"], "system");
        assert_eq!(after_reset["appearance"]["uiFontSize"], 13);
        assert_eq!(after_reset["appearance"]["codeFontFamily"], "default");
        assert_eq!(after_reset["appearance"]["codeFontSize"], 12);
        assert_eq!(after_reset["appearance"]["accentColor"], "teal");
        assert_eq!(after_reset["appearance"]["nestedFuture"]["enabled"], true);
        assert_eq!(after_reset["git"]["executablePath"], "/usr/local/bin/git");
        assert_eq!(after_reset["language"], "zh-CN");
    }

    #[test]
    fn corrupt_settings_are_backed_up_and_recovered() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        let corrupt = b"{ definitely broken json";
        fs::write(store.path(), corrupt).unwrap();

        let loaded = store.load();
        assert!(loaded.can_save);
        assert!(loaded.notice.as_deref().unwrap().contains("preserved"));
        assert_eq!(loaded.settings, AppSettings::default());

        let backups: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("settings.json.corrupt-")
            })
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(backups[0].path()).unwrap(), corrupt);

        store
            .update_appearance(&sample_input("dark", 14, 13), Some(1))
            .unwrap();
        let reloaded = SettingsStore::new(dir.path().to_path_buf()).load();
        assert_eq!(reloaded.settings.appearance.theme, ThemeMode::Dark);
        assert!(reloaded.notice.is_none());
        assert_eq!(fs::read(backups[0].path()).unwrap(), corrupt);
    }

    #[test]
    fn future_version_is_protected_against_overwrite_while_allowing_startup() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        let future_json = r#"{
            "version": 99,
            "appearance": { "theme": "dark", "uiFontSize": 14, "futureThemeEngine": 2 }
        }"#;
        fs::write(store.path(), future_json).unwrap();

        let loaded = store.load();
        assert!(!loaded.can_save);
        assert!(
            loaded
                .save_disabled_reason
                .as_deref()
                .unwrap()
                .contains("newer")
        );
        assert_eq!(loaded.settings.appearance.theme, ThemeMode::Dark);
        assert_eq!(loaded.settings.appearance.ui_font_size, 14);

        assert!(
            store
                .update_appearance(&sample_input("light", 12, 12), Some(1))
                .is_err()
        );
        assert!(store.reset_appearance(Some(2)).is_err());
        assert_eq!(fs::read_to_string(store.path()).unwrap(), future_json);
    }

    #[test]
    fn external_changes_after_load_are_preserved_on_update_and_reset() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        let update = sample_input("dark", 13, 12);
        store.load();
        for raw in [r#"{"version":1,"extension":42}"#, r#"{"version":99}"#] {
            fs::write(store.path(), raw).unwrap();
            assert!(store.update_appearance(&update, Some(1)).is_err());
            assert!(store.reset_appearance(Some(2)).is_err());
            assert_eq!(fs::read_to_string(store.path()).unwrap(), raw);
            store.load();
        }
    }

    #[test]
    fn out_of_order_and_concurrent_updates_preserve_latest_sequence() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(SettingsStore::new(dir.path().to_path_buf()));
        store.load();

        // Out-of-order client sequence: seq 5 arrives before seq 3.
        let s5 = store
            .update_appearance(&sample_input("dark", 16, 16), Some(5))
            .unwrap();
        assert_eq!(s5.settings.appearance.theme, ThemeMode::Dark);
        assert_eq!(s5.settings.appearance.ui_font_size, 16);

        let s3 = store
            .update_appearance(&sample_input("light", 11, 10), Some(3))
            .unwrap();
        // Stale seq 3 must not overwrite seq 5.
        assert_eq!(s3.settings.appearance.theme, ThemeMode::Dark);
        assert_eq!(s3.settings.appearance.ui_font_size, 16);

        // Concurrent updates from multiple threads must leave valid JSON on disk.
        let barrier = Arc::new(Barrier::new(6));
        let mut handles = Vec::new();
        for idx in 0..6u64 {
            let store = Arc::clone(&store);
            let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                let theme = if idx % 2 == 0 { "light" } else { "dark" };
                store
                    .update_appearance(
                        &sample_input(theme, 12 + (idx as i64 % 5), 11 + (idx as i64 % 6)),
                        Some(10 + idx),
                    )
                    .unwrap();
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }
        let reloaded = SettingsStore::new(dir.path().to_path_buf()).load();
        assert!(reloaded.notice.is_none());
        // Highest sequence number is 15 (odd -> dark, ui=12, code=16).
        assert_eq!(reloaded.settings.appearance.theme, ThemeMode::Dark);
        assert_eq!(reloaded.settings.appearance.ui_font_size, 12);
        assert_eq!(reloaded.settings.appearance.code_font_size, 16);
    }

    #[test]
    fn failed_save_preserves_existing_valid_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        store
            .update_appearance(&sample_input("light", 15, 14), Some(1))
            .unwrap();
        let before = fs::read_to_string(store.path()).unwrap();

        // Point a separate store at a non-writable path (file used as directory) to force failure,
        // and on Unix also test read-only directory over the real file.
        let blocking_file = dir.path().join("not-a-dir");
        fs::write(&blocking_file, b"file").unwrap();
        let failing_store = SettingsStore::new(blocking_file);
        assert!(
            failing_store
                .update_appearance(&sample_input("dark", 12, 12), Some(1))
                .is_err()
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let orig_perms = fs::metadata(dir.path()).unwrap().permissions();
            let mut ro = orig_perms.clone();
            ro.set_mode(0o555);
            fs::set_permissions(dir.path(), ro).unwrap();

            // Skip assertion only if running as root where chmod 0555 still allows writes.
            let write_attempt = store.update_appearance(&sample_input("dark", 12, 12), Some(2));
            fs::set_permissions(dir.path(), orig_perms).unwrap();
            if write_attempt.is_err() {
                assert_eq!(fs::read_to_string(store.path()).unwrap(), before);
                let current = store.get_or_load();
                assert_eq!(current.settings.appearance.theme, ThemeMode::Light);
                assert_eq!(current.settings.appearance.ui_font_size, 15);
            }
        }
    }

    #[test]
    fn settings_json_and_repos_json_are_completely_independent() {
        let dir = tempfile::tempdir().unwrap();
        let config_store = ConfigStore::new(dir.path().to_path_buf());
        let settings_store = SettingsStore::new(dir.path().to_path_buf());

        let mut repo_cfg = RepoConfig::default();
        repo_cfg.recent.push(RecentRepo {
            path: "/tmp/demo-repo".into(),
            name: Some("demo-repo".into()),
            last_opened_at: Some(42),
        });
        config_store.save(repo_cfg).unwrap();
        settings_store
            .update_appearance(&sample_input("dark", 16, 15), Some(1))
            .unwrap();

        // Mutating and resetting settings.json must never alter repos.json.
        let repos_before = fs::read_to_string(config_store.path()).unwrap();
        settings_store.reset_appearance(Some(2)).unwrap();
        assert_eq!(
            fs::read_to_string(config_store.path()).unwrap(),
            repos_before
        );
        assert!(!repos_before.contains("\"appearance\""));
        assert!(!repos_before.contains("\"theme\""));

        // Mutating repos.json must never alter settings.json.
        let settings_before = fs::read_to_string(settings_store.path()).unwrap();
        let mut updated_repo = config_store.current();
        updated_repo.restore_workspace = false;
        config_store.save(updated_repo).unwrap();
        assert_eq!(
            fs::read_to_string(settings_store.path()).unwrap(),
            settings_before
        );
        assert!(!settings_before.contains("demo-repo"));
    }

    #[test]
    fn non_object_root_and_invalid_version_recover_gracefully() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());

        // Non-object root (array) is treated as corrupt and backed up
        let array_json = br#"["not", "an", "object"]"#;
        fs::write(store.path(), array_json).unwrap();
        let loaded = store.load();
        assert!(loaded.can_save);
        assert_eq!(loaded.settings, AppSettings::default());
        assert!(loaded.notice.as_deref().unwrap().contains("preserved"));

        // Invalid version (0) and non-object appearance section recover cleanly while keeping other top-level keys
        fs::write(
            store.path(),
            r#"{ "version": 0, "appearance": 42, "customModule": { "enabled": true } }"#,
        )
        .unwrap();
        let loaded2 = store.load();
        assert!(loaded2.can_save);
        assert_eq!(loaded2.settings.version, APP_SETTINGS_VERSION);
        assert_eq!(loaded2.settings.appearance, AppearanceSettings::default());
        assert_eq!(
            loaded2.settings.extra.get("customModule"),
            Some(&serde_json::json!({ "enabled": true }))
        );
    }

    #[test]
    fn reset_appearance_without_prior_update_preserves_other_sections() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        fs::write(
            store.path(),
            r#"{
                "version": 1,
                "appearance": {
                    "theme": "light",
                    "uiFontSize": 17,
                    "customAppearanceExt": "keep-me"
                },
                "diff": { "contextLines": 5 }
            }"#,
        )
        .unwrap();

        let reset = store.reset_appearance(Some(1)).unwrap();
        assert_eq!(reset.settings.appearance.theme, ThemeMode::System);
        assert_eq!(reset.settings.appearance.ui_font_size, 13);
        let raw: Value = serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert_eq!(raw["appearance"]["customAppearanceExt"], "keep-me");
        assert_eq!(raw["diff"]["contextLines"], 5);
    }
}
