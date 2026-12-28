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
pub const MAX_COMMAND_ID_CHARS: usize = 80;
pub const MAX_SHORTCUT_CHARS: usize = 64;
pub const MAX_SHORTCUT_BINDINGS: usize = 512;
pub const MAX_CUSTOM_GIT_PATH_CHARS: usize = tine_git::cli::MAX_CUSTOM_GIT_PATH_CHARS;
pub const DEFAULT_DIFF_CONTEXT_LINES: u8 = tine_git::types::DEFAULT_DIFF_CONTEXT_LINES;
pub const MIN_DIFF_CONTEXT_LINES: u8 = tine_git::types::MIN_DIFF_CONTEXT_LINES;
pub const MAX_DIFF_CONTEXT_LINES: u8 = tine_git::types::MAX_DIFF_CONTEXT_LINES;
pub const MAX_SKIPPED_VERSION_CHARS: usize = 64;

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

/// Customizable keyboard shortcut overrides stored in `settings.json`.
/// Missing command IDs use application defaults; explicit `None` (`null`) unbinds a command.
/// Unknown keys inside `shortcuts` (including legacy M3 Part 6 fields) are preserved verbatim.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutSettings {
    // Future structured bindings are disk-only. Never expose them as executable shortcuts.
    #[serde(skip)]
    opaque_bindings: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub bindings: BTreeMap<String, Option<String>>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

impl ShortcutSettings {
    pub fn is_empty(&self) -> bool {
        self.bindings.is_empty() && self.extra.is_empty() && self.opaque_bindings.is_empty()
    }
}

/// Validated update payload sent from the frontend when saving keyboard shortcut overrides.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutsUpdateInput {
    pub bindings: BTreeMap<String, Option<String>>,
}

pub fn validate_command_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Command ID cannot be empty.".into());
    }
    if trimmed.chars().count() > MAX_COMMAND_ID_CHARS {
        return Err(format!(
            "Command ID exceeds maximum length of {MAX_COMMAND_ID_CHARS} characters."
        ));
    }
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return Err("Command ID cannot be empty.".into());
    };
    if !first.is_ascii_alphanumeric() {
        return Err(format!("Invalid command ID '{trimmed}'."));
    }
    if !chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-')) {
        return Err(format!(
            "Command ID '{trimmed}' contains unsupported characters."
        ));
    }
    Ok(trimmed.to_string())
}

fn normalize_shortcut_key_token(raw: &str) -> Option<&'static str> {
    let trimmed = if raw == " " { " " } else { raw.trim() };
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len() == 1 {
        let byte = trimmed.as_bytes()[0];
        if byte.is_ascii_alphabetic() {
            const LETTERS: [&str; 26] = [
                "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P",
                "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
            ];
            return Some(LETTERS[(byte.to_ascii_uppercase() - b'A') as usize]);
        }
        if byte.is_ascii_digit() {
            const DIGITS: [&str; 10] = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
            return Some(DIGITS[(byte - b'0') as usize]);
        }
    }

    match trimmed.to_ascii_lowercase().as_str() {
        "f1" => Some("F1"),
        "f2" => Some("F2"),
        "f3" => Some("F3"),
        "f4" => Some("F4"),
        "f5" => Some("F5"),
        "f6" => Some("F6"),
        "f7" => Some("F7"),
        "f8" => Some("F8"),
        "f9" => Some("F9"),
        "f10" => Some("F10"),
        "f11" => Some("F11"),
        "f12" => Some("F12"),
        "space" | "spacebar" | " " => Some("Space"),
        "enter" | "return" => Some("Enter"),
        "escape" | "esc" => Some("Escape"),
        "tab" | "iso_left_tab" => Some("Tab"),
        "backspace" => Some("Backspace"),
        "delete" | "del" => Some("Delete"),
        "arrowup" | "up" => Some("ArrowUp"),
        "arrowdown" | "down" => Some("ArrowDown"),
        "arrowleft" | "left" => Some("ArrowLeft"),
        "arrowright" | "right" => Some("ArrowRight"),
        "home" => Some("Home"),
        "end" => Some("End"),
        "pageup" | "pgup" => Some("PageUp"),
        "pagedown" | "pgdn" => Some("PageDown"),
        "comma" | "," => Some("Comma"),
        "period" | "." => Some("Period"),
        "slash" | "/" => Some("Slash"),
        "backslash" | "\\" => Some("Backslash"),
        "semicolon" | ";" => Some("Semicolon"),
        "quote" | "'" => Some("Quote"),
        "bracketleft" | "[" => Some("BracketLeft"),
        "bracketright" | "]" => Some("BracketRight"),
        "minus" | "-" => Some("Minus"),
        "equal" | "=" => Some("Equal"),
        "backquote" | "`" => Some("Backquote"),
        "numpad0" | "num0" => Some("Numpad0"),
        "numpad1" | "num1" => Some("Numpad1"),
        "numpad2" | "num2" => Some("Numpad2"),
        "numpad3" | "num3" => Some("Numpad3"),
        "numpad4" | "num4" => Some("Numpad4"),
        "numpad5" | "num5" => Some("Numpad5"),
        "numpad6" | "num6" => Some("Numpad6"),
        "numpad7" | "num7" => Some("Numpad7"),
        "numpad8" | "num8" => Some("Numpad8"),
        "numpad9" | "num9" => Some("Numpad9"),
        "numpadadd" | "num+" => Some("NumpadAdd"),
        "numpadsubtract" | "num-" => Some("NumpadSubtract"),
        "numpadmultiply" | "num*" => Some("NumpadMultiply"),
        "numpaddivide" | "num/" => Some("NumpadDivide"),
        "numpaddecimal" | "num." => Some("NumpadDecimal"),
        "numpadenter" | "numenter" => Some("NumpadEnter"),
        _ => None,
    }
}

/// Validates and normalizes a single-chord shortcut string into canonical form
/// (`Mod+Ctrl+Alt+Shift+Meta+<Key>`). Rejects modifier-only chords, empty segments,
/// multi-key sequences, and arbitrary strings or scripts.
pub fn normalize_shortcut_chord(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_SHORTCUT_CHARS {
        return Err(format!("Invalid shortcut binding '{raw}'."));
    }

    let mut tokens: Vec<&str> = Vec::new();
    let bytes = trimmed.as_bytes();
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        let rest = &trimmed[cursor..];
        if rest.len() >= 4
            && rest[..4].eq_ignore_ascii_case("num+")
            && (rest.len() == 4 || rest.as_bytes()[4] == b'+')
        {
            tokens.push("Num+");
            cursor += 4;
            if cursor < bytes.len() && bytes[cursor] == b'+' {
                cursor += 1;
            }
            continue;
        }
        if let Some(rel_plus) = rest.find('+') {
            let segment = &rest[..rel_plus];
            if segment.trim().is_empty() {
                return Err(format!("Invalid shortcut binding '{raw}'."));
            }
            tokens.push(segment);
            cursor += rel_plus + 1;
            if cursor == bytes.len() {
                return Err(format!("Invalid shortcut binding '{raw}'."));
            }
        } else {
            tokens.push(rest);
            break;
        }
    }

    if tokens.is_empty() {
        return Err(format!("Invalid shortcut binding '{raw}'."));
    }

    let mut has_mod = false;
    let mut has_ctrl = false;
    let mut has_alt = false;
    let mut has_shift = false;
    let mut has_meta = false;
    let mut key: Option<&'static str> = None;

    for token in tokens {
        let cleaned = if token == " " { " " } else { token.trim() };
        match cleaned.to_ascii_lowercase().as_str() {
            "mod" | "primary" => has_mod = true,
            "ctrl" | "control" => has_ctrl = true,
            "alt" | "option" | "opt" => has_alt = true,
            "shift" => has_shift = true,
            "meta" | "cmd" | "command" | "super" | "win" => has_meta = true,
            _ => {
                if key.is_some() {
                    return Err(format!(
                        "Shortcut '{raw}' cannot contain multiple primary keys."
                    ));
                }
                key =
                    Some(normalize_shortcut_key_token(cleaned).ok_or_else(|| {
                        format!("Unsupported key '{cleaned}' in shortcut '{raw}'.")
                    })?);
            }
        }
    }

    let Some(final_key) = key else {
        return Err(format!("Shortcut '{raw}' must include a non-modifier key."));
    };

    let mut parts: Vec<&str> = Vec::with_capacity(6);
    if has_mod {
        parts.push("Mod");
    }
    if has_ctrl {
        parts.push("Ctrl");
    }
    if has_alt {
        parts.push("Alt");
    }
    if has_shift {
        parts.push("Shift");
    }
    if has_meta {
        parts.push("Meta");
    }
    parts.push(final_key);
    Ok(parts.join("+"))
}

impl ShortcutsUpdateInput {
    pub fn validate(&self) -> Result<BTreeMap<String, Option<String>>, String> {
        if self.bindings.len() > MAX_SHORTCUT_BINDINGS {
            return Err(format!(
                "Shortcut bindings exceed maximum count of {MAX_SHORTCUT_BINDINGS}."
            ));
        }
        let mut normalized = BTreeMap::new();
        for (raw_id, raw_binding) in &self.bindings {
            let cmd_id = validate_command_id(raw_id)?;
            let next_binding = match raw_binding {
                None => None,
                Some(chord) => Some(normalize_shortcut_chord(chord)?),
            };
            normalized.insert(cmd_id, next_binding);
        }
        Ok(normalized)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
pub enum AppLocale {
    #[default]
    #[serde(rename = "system")]
    System,
    #[serde(rename = "en")]
    En,
    #[serde(rename = "zh-CN")]
    ZhCn,
}

impl AppLocale {
    pub fn from_str_strict(raw: &str) -> Option<Self> {
        match raw.trim() {
            "system" => Some(Self::System),
            "en" => Some(Self::En),
            "zh-CN" => Some(Self::ZhCn),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::En => "en",
            Self::ZhCn => "zh-CN",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LanguageSettings {
    #[serde(default)]
    pub locale: AppLocale,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguageUpdateInput {
    pub locale: String,
}

impl LanguageUpdateInput {
    pub fn validate(&self) -> Result<AppLocale, String> {
        AppLocale::from_str_strict(&self.locale).ok_or_else(|| {
            format!(
                "Invalid locale '{}'. Expected 'system', 'en', or 'zh-CN'.",
                self.locale
            )
        })
    }
}

fn default_confirm_before_discard() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GeneralSettings {
    #[serde(default = "default_confirm_before_discard")]
    pub confirm_before_discard: bool,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            confirm_before_discard: true,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GeneralUpdateInput {
    pub confirm_before_discard: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitSettings {
    #[serde(default)]
    pub custom_git_path: Option<String>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitUpdateInput {
    #[serde(default)]
    pub custom_git_path: Option<String>,
}

pub fn validate_custom_git_path(raw: Option<&str>) -> Result<Option<String>, String> {
    match raw {
        None => Ok(None),
        Some(value) => tine_git::cli::validate_git_path_input(value).map(Some),
    }
}

impl GitUpdateInput {
    pub fn validate(&self) -> Result<Option<String>, String> {
        validate_custom_git_path(self.custom_git_path.as_deref())
    }
}

fn default_diff_context_lines() -> u8 {
    DEFAULT_DIFF_CONTEXT_LINES
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffSettings {
    #[serde(default = "default_diff_context_lines")]
    pub context_lines: u8,
    #[serde(default)]
    pub ignore_whitespace: bool,
    #[serde(default)]
    pub word_wrap: bool,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for DiffSettings {
    fn default() -> Self {
        Self {
            context_lines: DEFAULT_DIFF_CONTEXT_LINES,
            ignore_whitespace: false,
            word_wrap: false,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffUpdateInput {
    pub context_lines: i64,
    pub ignore_whitespace: bool,
    pub word_wrap: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ValidatedDiff {
    pub context_lines: u8,
    pub ignore_whitespace: bool,
    pub word_wrap: bool,
}

impl DiffUpdateInput {
    pub fn validate(&self) -> Result<ValidatedDiff, String> {
        if !(i64::from(MIN_DIFF_CONTEXT_LINES)..=i64::from(MAX_DIFF_CONTEXT_LINES))
            .contains(&self.context_lines)
        {
            return Err(format!(
                "contextLines must be between {MIN_DIFF_CONTEXT_LINES} and {MAX_DIFF_CONTEXT_LINES}."
            ));
        }
        Ok(ValidatedDiff {
            context_lines: self.context_lines as u8,
            ignore_whitespace: self.ignore_whitespace,
            word_wrap: self.word_wrap,
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Prerelease,
}

impl UpdateChannel {
    pub fn from_str_strict(raw: &str) -> Option<Self> {
        match raw.trim() {
            "stable" => Some(Self::Stable),
            "prerelease" => Some(Self::Prerelease),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Prerelease => "prerelease",
        }
    }
}

fn default_auto_check() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettings {
    #[serde(default = "default_auto_check")]
    pub auto_check: bool,
    #[serde(default)]
    pub channel: UpdateChannel,
    #[serde(default)]
    pub skipped_version: Option<String>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            auto_check: true,
            channel: UpdateChannel::Stable,
            skipped_version: None,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdatesUpdateInput {
    pub auto_check: bool,
    pub channel: String,
    #[serde(default)]
    pub skipped_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedUpdates {
    pub auto_check: bool,
    pub channel: UpdateChannel,
    pub skipped_version: Option<String>,
}

pub fn validate_skipped_version(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    if value.chars().any(|ch| ch.is_control() || ch == '\0') {
        return Err("skippedVersion cannot contain control or NUL characters.".into());
    }
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("skippedVersion cannot be empty. Pass null to clear it.".into());
    }
    if trimmed.chars().count() > MAX_SKIPPED_VERSION_CHARS {
        return Err(format!(
            "skippedVersion exceeds maximum length of {MAX_SKIPPED_VERSION_CHARS} characters."
        ));
    }
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let parsed = semver::Version::parse(stripped)
        .map_err(|err| format!("Invalid skippedVersion '{trimmed}': {err}"))?;
    Ok(Some(parsed.to_string()))
}

impl UpdatesUpdateInput {
    pub fn validate(&self) -> Result<ValidatedUpdates, String> {
        let channel = UpdateChannel::from_str_strict(&self.channel).ok_or_else(|| {
            format!(
                "Invalid update channel '{}'. Expected 'stable' or 'prerelease'.",
                self.channel
            )
        })?;
        let skipped_version = validate_skipped_version(self.skipped_version.as_deref())?;
        Ok(ValidatedUpdates {
            auto_check: self.auto_check,
            channel,
            skipped_version,
        })
    }
}

/// Top-level application settings persisted in `settings.json`.
/// Unknown top-level sections and unknown nested keys inside every section
/// are preserved verbatim for forward compatibility.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_settings_version")]
    pub version: u32,
    #[serde(default)]
    pub appearance: AppearanceSettings,
    #[serde(default, skip_serializing_if = "ShortcutSettings::is_empty")]
    pub shortcuts: ShortcutSettings,
    #[serde(default)]
    pub language: LanguageSettings,
    #[serde(default)]
    pub general: GeneralSettings,
    #[serde(default)]
    pub git: GitSettings,
    #[serde(default)]
    pub diff: DiffSettings,
    #[serde(default)]
    pub updates: UpdateSettings,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            version: APP_SETTINGS_VERSION,
            appearance: AppearanceSettings::default(),
            shortcuts: ShortcutSettings::default(),
            language: LanguageSettings::default(),
            general: GeneralSettings::default(),
            git: GitSettings::default(),
            diff: DiffSettings::default(),
            updates: UpdateSettings::default(),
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

fn parse_shortcuts_object(
    map: &Map<String, Value>,
    warnings: &mut Vec<String>,
) -> ShortcutSettings {
    let mut shortcuts = ShortcutSettings::default();
    for (key, value) in map {
        match key.as_str() {
            "bindings" => match value.as_object() {
                Some(bindings_map) => {
                    for (raw_id, raw_val) in bindings_map {
                        if shortcuts.bindings.len() + shortcuts.opaque_bindings.len()
                            >= MAX_SHORTCUT_BINDINGS
                        {
                            warnings.push(format!(
                                "shortcuts.bindings exceeded {MAX_SHORTCUT_BINDINGS} entries; extra entries were ignored."
                            ));
                            break;
                        }
                        let Ok(cmd_id) = validate_command_id(raw_id) else {
                            warnings
                                .push(format!("Ignored invalid shortcut command ID '{raw_id}'."));
                            continue;
                        };
                        if raw_val.is_null() {
                            shortcuts.bindings.insert(cmd_id, None);
                        } else if let Some(chord) = raw_val.as_str() {
                            match normalize_shortcut_chord(chord) {
                                Ok(canonical) => {
                                    shortcuts.bindings.insert(cmd_id, Some(canonical));
                                }
                                Err(_) => {
                                    warnings.push(format!(
                                        "Invalid shortcut binding for '{cmd_id}' was ignored and reverted to default."
                                    ));
                                }
                            }
                        } else {
                            if raw_val.is_object() || raw_val.is_array() {
                                shortcuts
                                    .opaque_bindings
                                    .insert(cmd_id.clone(), raw_val.clone());
                            }
                            warnings.push(format!(
                                "Invalid shortcut value for '{cmd_id}' was ignored and reverted to default."
                            ));
                        }
                    }
                }
                None => {
                    warnings
                        .push("shortcuts.bindings was not a JSON object and was ignored.".into());
                }
            },
            _ => {
                shortcuts.extra.insert(key.clone(), value.clone());
            }
        }
    }
    shortcuts
}

fn parse_language_object(map: &Map<String, Value>, warnings: &mut Vec<String>) -> LanguageSettings {
    let mut language = LanguageSettings::default();
    for (key, value) in map {
        match key.as_str() {
            "locale" => {
                if let Some(locale) = value.as_str().and_then(AppLocale::from_str_strict) {
                    language.locale = locale;
                } else {
                    warnings.push("language.locale was invalid and reset to 'system'.".into());
                }
            }
            _ => {
                language.extra.insert(key.clone(), value.clone());
            }
        }
    }
    language
}

fn parse_general_object(map: &Map<String, Value>, warnings: &mut Vec<String>) -> GeneralSettings {
    let mut general = GeneralSettings::default();
    for (key, value) in map {
        match key.as_str() {
            "confirmBeforeDiscard" => {
                if let Some(v) = value.as_bool() {
                    general.confirm_before_discard = v;
                } else {
                    warnings
                        .push("general.confirmBeforeDiscard was invalid and reset to true.".into());
                }
            }
            _ => {
                general.extra.insert(key.clone(), value.clone());
            }
        }
    }
    general
}

fn parse_git_object(map: &Map<String, Value>, warnings: &mut Vec<String>) -> GitSettings {
    let mut git = GitSettings::default();
    for (key, value) in map {
        match key.as_str() {
            "customGitPath" => match value {
                Value::Null => git.custom_git_path = None,
                Value::String(s) => match validate_custom_git_path(Some(s)) {
                    Ok(valid) => git.custom_git_path = valid,
                    Err(_) => {
                        warnings.push("git.customGitPath was invalid and cleared.".into());
                    }
                },
                _ => {
                    warnings.push("git.customGitPath was invalid and cleared.".into());
                }
            },
            _ => {
                git.extra.insert(key.clone(), value.clone());
            }
        }
    }
    git
}

fn parse_diff_object(map: &Map<String, Value>, warnings: &mut Vec<String>) -> DiffSettings {
    let mut diff = DiffSettings::default();
    for (key, value) in map {
        match key.as_str() {
            "contextLines" => {
                if let Some(n) = parse_u16_in_range(
                    value,
                    u16::from(MIN_DIFF_CONTEXT_LINES),
                    u16::from(MAX_DIFF_CONTEXT_LINES),
                ) {
                    diff.context_lines = n as u8;
                } else {
                    warnings.push(format!(
                        "diff.contextLines was out of range ({MIN_DIFF_CONTEXT_LINES}-{MAX_DIFF_CONTEXT_LINES}) and reset to {DEFAULT_DIFF_CONTEXT_LINES}."
                    ));
                }
            }
            "ignoreWhitespace" => {
                if let Some(v) = value.as_bool() {
                    diff.ignore_whitespace = v;
                } else {
                    warnings.push("diff.ignoreWhitespace was invalid and reset to false.".into());
                }
            }
            "wordWrap" => {
                if let Some(v) = value.as_bool() {
                    diff.word_wrap = v;
                } else {
                    warnings.push("diff.wordWrap was invalid and reset to false.".into());
                }
            }
            _ => {
                diff.extra.insert(key.clone(), value.clone());
            }
        }
    }
    diff
}

fn parse_updates_object(map: &Map<String, Value>, warnings: &mut Vec<String>) -> UpdateSettings {
    let mut updates = UpdateSettings::default();
    for (key, value) in map {
        match key.as_str() {
            "autoCheck" => {
                if let Some(v) = value.as_bool() {
                    updates.auto_check = v;
                } else {
                    warnings.push("updates.autoCheck was invalid and reset to true.".into());
                }
            }
            "channel" => {
                if let Some(ch) = value.as_str().and_then(UpdateChannel::from_str_strict) {
                    updates.channel = ch;
                } else {
                    warnings.push("updates.channel was invalid and reset to 'stable'.".into());
                }
            }
            "skippedVersion" => match value {
                Value::Null => updates.skipped_version = None,
                Value::String(s) => match validate_skipped_version(Some(s)) {
                    Ok(valid) => updates.skipped_version = valid,
                    Err(_) => {
                        warnings.push("updates.skippedVersion was invalid and cleared.".into());
                    }
                },
                _ => {
                    warnings.push("updates.skippedVersion was invalid and cleared.".into());
                }
            },
            _ => {
                updates.extra.insert(key.clone(), value.clone());
            }
        }
    }
    updates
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
                "shortcuts" => match val.as_object() {
                    Some(map) => {
                        settings.shortcuts = parse_shortcuts_object(map, &mut warnings);
                    }
                    None => {
                        warnings.push(
                            "shortcuts section was not a JSON object and reset to defaults.".into(),
                        );
                    }
                },
                "language" => match val {
                    Value::Object(map) => {
                        settings.language = parse_language_object(map, &mut warnings);
                    }
                    Value::String(raw_locale) => {
                        if let Some(locale) = AppLocale::from_str_strict(raw_locale) {
                            settings.language.locale = locale;
                        } else {
                            warnings
                                .push("language section was invalid and reset to defaults.".into());
                        }
                    }
                    _ => {
                        warnings.push(
                            "language section was not a JSON object and reset to defaults.".into(),
                        );
                    }
                },
                "general" => match val.as_object() {
                    Some(map) => {
                        settings.general = parse_general_object(map, &mut warnings);
                    }
                    None => {
                        warnings.push(
                            "general section was not a JSON object and reset to defaults.".into(),
                        );
                    }
                },
                "git" => match val.as_object() {
                    Some(map) => {
                        settings.git = parse_git_object(map, &mut warnings);
                    }
                    None => {
                        warnings.push(
                            "git section was not a JSON object and reset to defaults.".into(),
                        );
                    }
                },
                "diff" => match val.as_object() {
                    Some(map) => {
                        settings.diff = parse_diff_object(map, &mut warnings);
                    }
                    None => {
                        warnings.push(
                            "diff section was not a JSON object and reset to defaults.".into(),
                        );
                    }
                },
                "updates" => match val.as_object() {
                    Some(map) => {
                        settings.updates = parse_updates_object(map, &mut warnings);
                    }
                    None => {
                        warnings.push(
                            "updates section was not a JSON object and reset to defaults.".into(),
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
        let mut disk = serde_json::to_value(&normalized).map_err(|err| err.to_string())?;
        for (id, value) in normalized.shortcuts.opaque_bindings {
            disk["shortcuts"]["bindings"][id] = value;
        }
        let mut text = serde_json::to_string_pretty(&disk).map_err(|err| err.to_string())?;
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

    /// Validates and atomically updates only `shortcuts.bindings`, preserving
    /// `appearance`, unknown keys inside `shortcuts`, and all other top-level sections.
    pub fn update_shortcuts(
        &self,
        input: &ShortcutsUpdateInput,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        let validated = input.validate().map_err(SettingsError::InvalidInput)?;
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
        next.shortcuts
            .opaque_bindings
            .retain(|id, _| !validated.contains_key(id));
        next.shortcuts.bindings = validated;
        self.persist_locked(&mut state, next, client_seq)
    }

    /// Resets shortcut bindings to defaults while preserving `appearance`,
    /// unknown keys inside `shortcuts`, and every other top-level section.
    /// When `command_ids` is provided, only those command IDs are removed so
    /// unrecognized future command IDs remain intact.
    pub fn reset_shortcuts(
        &self,
        command_ids: Option<&[String]>,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        if let Some(ids) = command_ids {
            for id in ids {
                validate_command_id(id).map_err(SettingsError::InvalidInput)?;
            }
        }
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
        match command_ids {
            Some(ids) => {
                for id in ids {
                    next.shortcuts.bindings.remove(id.trim());
                    next.shortcuts.opaque_bindings.remove(id.trim());
                }
            }
            None => {
                next.shortcuts.bindings.clear();
                next.shortcuts.opaque_bindings.clear();
            }
        }
        self.persist_locked(&mut state, next, client_seq)
    }

    /// Validates and atomically updates only `language.locale`, preserving
    /// unknown keys inside `language` and every other top-level section.
    pub fn update_language(
        &self,
        input: &LanguageUpdateInput,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        let locale = input.validate().map_err(SettingsError::InvalidInput)?;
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
        next.language.locale = locale;
        self.persist_locked(&mut state, next, client_seq)
    }

    pub fn reset_language(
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
        let preserved_extra = std::mem::take(&mut next.language.extra);
        next.version = APP_SETTINGS_VERSION;
        next.language = LanguageSettings {
            extra: preserved_extra,
            ..LanguageSettings::default()
        };
        self.persist_locked(&mut state, next, client_seq)
    }

    /// Validates and atomically updates only known `general` fields.
    pub fn update_general(
        &self,
        input: &GeneralUpdateInput,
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
        next.version = APP_SETTINGS_VERSION;
        next.general.confirm_before_discard = input.confirm_before_discard;
        self.persist_locked(&mut state, next, client_seq)
    }

    pub fn reset_general(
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
        let preserved_extra = std::mem::take(&mut next.general.extra);
        next.version = APP_SETTINGS_VERSION;
        next.general = GeneralSettings {
            extra: preserved_extra,
            ..GeneralSettings::default()
        };
        self.persist_locked(&mut state, next, client_seq)
    }

    /// Validates and atomically updates only `git.customGitPath`, preserving
    /// unknown keys inside `git` and all other top-level sections.
    pub fn update_git(
        &self,
        input: &GitUpdateInput,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        let custom_git_path = input.validate().map_err(SettingsError::InvalidInput)?;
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
        next.git.custom_git_path = custom_git_path;
        self.persist_locked(&mut state, next, client_seq)
    }

    pub fn reset_git(&self, client_seq: Option<u64>) -> Result<AppSettingsState, SettingsError> {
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
        let preserved_extra = std::mem::take(&mut next.git.extra);
        next.version = APP_SETTINGS_VERSION;
        next.git = GitSettings {
            extra: preserved_extra,
            ..GitSettings::default()
        };
        self.persist_locked(&mut state, next, client_seq)
    }

    /// Validates and atomically updates only known `diff` fields.
    pub fn update_diff(
        &self,
        input: &DiffUpdateInput,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        let validated = input.validate().map_err(SettingsError::InvalidInput)?;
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
        next.diff.context_lines = validated.context_lines;
        next.diff.ignore_whitespace = validated.ignore_whitespace;
        next.diff.word_wrap = validated.word_wrap;
        self.persist_locked(&mut state, next, client_seq)
    }

    pub fn reset_diff(&self, client_seq: Option<u64>) -> Result<AppSettingsState, SettingsError> {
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
        let preserved_extra = std::mem::take(&mut next.diff.extra);
        next.version = APP_SETTINGS_VERSION;
        next.diff = DiffSettings {
            extra: preserved_extra,
            ..DiffSettings::default()
        };
        self.persist_locked(&mut state, next, client_seq)
    }

    /// Validates and atomically updates only known `updates` fields.
    pub fn update_updates(
        &self,
        input: &UpdatesUpdateInput,
        client_seq: Option<u64>,
    ) -> Result<AppSettingsState, SettingsError> {
        let validated = input.validate().map_err(SettingsError::InvalidInput)?;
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
        next.updates.auto_check = validated.auto_check;
        next.updates.channel = validated.channel;
        next.updates.skipped_version = validated.skipped_version;
        self.persist_locked(&mut state, next, client_seq)
    }

    pub fn reset_updates(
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
        let preserved_extra = std::mem::take(&mut next.updates.extra);
        next.version = APP_SETTINGS_VERSION;
        next.updates = UpdateSettings {
            extra: preserved_extra,
            ..UpdateSettings::default()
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
                "language": "zh-CN",
                "futurePlugin": { "enabled": true }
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
            loaded.settings.git.extra.get("executablePath"),
            Some(&serde_json::json!("/usr/local/bin/git"))
        );
        assert_eq!(loaded.settings.language.locale, AppLocale::ZhCn);
        assert_eq!(
            loaded.settings.extra.get("futurePlugin"),
            Some(&serde_json::json!({ "enabled": true }))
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
        assert_eq!(after_update["language"]["locale"], "zh-CN");
        assert_eq!(after_update["futurePlugin"]["enabled"], true);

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
        assert_eq!(after_reset["language"]["locale"], "zh-CN");
        assert_eq!(after_reset["futurePlugin"]["enabled"], true);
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
        assert_eq!(fs::read_to_string(store.path()).unwrap(), before);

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

    #[test]
    fn shortcuts_save_reload_unbind_and_preserve_legacy_and_unknown_fields() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        fs::write(
            store.path(),
            r#"{
                "version": 1,
                "appearance": { "theme": "dark", "uiFontSize": 15 },
                "shortcuts": {
                    "openSettings": "Ctrl+,",
                    "futureNested": { "multiChord": true },
                    "bindings": {
                        "future.command": "Mod+Shift+Y"
                    }
                },
                "language": "zh-CN"
            }"#,
        )
        .unwrap();

        let loaded = store.load();
        assert!(loaded.can_save);
        assert!(loaded.notice.is_none());
        assert_eq!(
            loaded.settings.shortcuts.bindings.get("future.command"),
            Some(&Some("Mod+Shift+Y".to_string()))
        );
        assert_eq!(
            loaded.settings.shortcuts.extra.get("openSettings"),
            Some(&serde_json::json!("Ctrl+,"))
        );

        let mut bindings = loaded.settings.shortcuts.bindings.clone();
        bindings.insert("repository.refresh".into(), Some("shift+mod+r".into()));
        bindings.insert("changes.stageSelected".into(), None);

        let saved = store
            .update_shortcuts(&ShortcutsUpdateInput { bindings }, Some(1))
            .unwrap();
        assert_eq!(
            saved.settings.shortcuts.bindings.get("repository.refresh"),
            Some(&Some("Mod+Shift+R".to_string()))
        );
        assert_eq!(
            saved
                .settings
                .shortcuts
                .bindings
                .get("changes.stageSelected"),
            Some(&None)
        );
        assert_eq!(
            saved.settings.shortcuts.bindings.get("future.command"),
            Some(&Some("Mod+Shift+Y".to_string()))
        );
        // Appearance and legacy/unknown fields untouched
        assert_eq!(saved.settings.appearance.theme, ThemeMode::Dark);
        assert_eq!(saved.settings.appearance.ui_font_size, 15);

        let raw: Value = serde_json::from_str(&fs::read_to_string(store.path()).unwrap()).unwrap();
        assert_eq!(raw["shortcuts"]["openSettings"], "Ctrl+,");
        assert_eq!(raw["shortcuts"]["futureNested"]["multiChord"], true);
        assert_eq!(
            raw["shortcuts"]["bindings"]["repository.refresh"],
            "Mod+Shift+R"
        );
        assert!(raw["shortcuts"]["bindings"]["changes.stageSelected"].is_null());
        assert_eq!(
            raw["shortcuts"]["bindings"]["future.command"],
            "Mod+Shift+Y"
        );
        assert_eq!(raw["language"]["locale"], "zh-CN");

        // Reset known command IDs -> preserves unknown command ID, legacy fields, and appearance
        let known = vec![
            "repository.refresh".to_string(),
            "changes.stageSelected".to_string(),
        ];
        let after_reset = store.reset_shortcuts(Some(&known), Some(2)).unwrap();
        assert!(
            !after_reset
                .settings
                .shortcuts
                .bindings
                .contains_key("repository.refresh")
        );
        assert!(
            !after_reset
                .settings
                .shortcuts
                .bindings
                .contains_key("changes.stageSelected")
        );
        assert_eq!(
            after_reset
                .settings
                .shortcuts
                .bindings
                .get("future.command"),
            Some(&Some("Mod+Shift+Y".to_string()))
        );
        assert_eq!(after_reset.settings.appearance.theme, ThemeMode::Dark);
        assert_eq!(after_reset.settings.appearance.ui_font_size, 15);

        let reloaded = SettingsStore::new(dir.path().to_path_buf()).load();
        assert_eq!(reloaded.settings, after_reset.settings);
    }

    #[test]
    fn shortcuts_sanitize_invalid_values_on_load_and_reject_unsafe_updates() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        fs::write(
            store.path(),
            r#"{
                "version": 1,
                "appearance": { "theme": "light" },
                "shortcuts": {
                    "bindings": {
                        "repository.refresh": "Mod+R",
                        "bad.chord": "$(rm -rf /)",
                        "bad.type": 42,
                        "mod.only": "Ctrl+Shift",
                        "bad cmd id!": "Mod+K",
                        "changes.stageSelected": null
                    }
                }
            }"#,
        )
        .unwrap();

        let loaded = store.load();
        assert!(loaded.can_save);
        assert!(loaded.notice.is_some());
        assert_eq!(loaded.settings.appearance.theme, ThemeMode::Light);
        assert_eq!(
            loaded.settings.shortcuts.bindings.get("repository.refresh"),
            Some(&Some("Mod+R".to_string()))
        );
        assert_eq!(
            loaded
                .settings
                .shortcuts
                .bindings
                .get("changes.stageSelected"),
            Some(&None)
        );
        assert!(!loaded.settings.shortcuts.bindings.contains_key("bad.chord"));
        assert!(!loaded.settings.shortcuts.bindings.contains_key("bad.type"));
        assert!(!loaded.settings.shortcuts.bindings.contains_key("mod.only"));

        // Non-object shortcuts section degrades gracefully without wiping appearance
        fs::write(
            store.path(),
            r#"{ "version": 1, "appearance": { "theme": "dark" }, "shortcuts": "corrupted" }"#,
        )
        .unwrap();
        let degraded = store.load();
        assert!(degraded.can_save);
        assert!(degraded.notice.is_some());
        assert_eq!(degraded.settings.appearance.theme, ThemeMode::Dark);
        assert!(degraded.settings.shortcuts.bindings.is_empty());

        // Reject invalid chords and shell injection attempts on update
        for bad_chord in ["", "Ctrl", "Mod+A+B", "Ctrl+$(whoami)", "Mod+UnknownKey"] {
            let mut bindings = BTreeMap::new();
            bindings.insert("repository.refresh".into(), Some(bad_chord.into()));
            assert!(
                matches!(
                    store.update_shortcuts(&ShortcutsUpdateInput { bindings }, None),
                    Err(SettingsError::InvalidInput(_))
                ),
                "expected InvalidInput for '{bad_chord}'"
            );
        }
        let mut bad_id_bindings = BTreeMap::new();
        bad_id_bindings.insert("bad id; rm -rf".into(), Some("Mod+R".into()));
        assert!(matches!(
            store.update_shortcuts(
                &ShortcutsUpdateInput {
                    bindings: bad_id_bindings
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));
    }

    #[test]
    fn interleaved_appearance_and_shortcuts_share_sequence_and_protect_disk_and_repos_json() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        let repo_store = ConfigStore::new(dir.path().to_path_buf());
        repo_store.save(RepoConfig::default()).unwrap();
        let repos_before = fs::read_to_string(repo_store.path()).unwrap();

        store.load();
        store
            .update_appearance(&sample_input("light", 16, 15), Some(1))
            .unwrap();
        let mut bindings = BTreeMap::new();
        bindings.insert("repository.refresh".into(), Some("Mod+R".into()));
        let after_shortcuts = store
            .update_shortcuts(
                &ShortcutsUpdateInput {
                    bindings: bindings.clone(),
                },
                Some(2),
            )
            .unwrap();
        assert_eq!(after_shortcuts.last_client_seq, 2);
        assert_eq!(after_shortcuts.settings.appearance.theme, ThemeMode::Light);
        assert_eq!(
            after_shortcuts
                .settings
                .shortcuts
                .bindings
                .get("repository.refresh"),
            Some(&Some("Mod+R".to_string()))
        );

        // Stale seq 1 from appearance must NOT overwrite seq 2 state
        let stale = store
            .update_appearance(&sample_input("dark", 11, 10), Some(1))
            .unwrap();
        assert_eq!(stale.settings.appearance.theme, ThemeMode::Light);
        assert_eq!(stale.last_client_seq, 2);

        // External file change blocks shortcut updates & resets
        let external = r#"{"version":99,"appearance":{"theme":"dark"}}"#;
        fs::write(store.path(), external).unwrap();
        assert!(
            store
                .update_shortcuts(
                    &ShortcutsUpdateInput {
                        bindings: bindings.clone()
                    },
                    Some(3)
                )
                .is_err()
        );
        assert!(store.reset_shortcuts(None, Some(4)).is_err());
        assert_eq!(fs::read_to_string(store.path()).unwrap(), external);

        // Loading future version disables shortcut writes as well
        let future = store.load();
        assert!(!future.can_save);
        assert!(
            store
                .update_shortcuts(&ShortcutsUpdateInput { bindings }, Some(5))
                .is_err()
        );
        assert!(store.reset_shortcuts(None, Some(6)).is_err());
        assert_eq!(fs::read_to_string(store.path()).unwrap(), external);

        // repos.json never touched by shortcuts
        assert_eq!(fs::read_to_string(repo_store.path()).unwrap(), repos_before);
        assert!(!repos_before.contains("shortcuts"));
    }
    #[test]
    fn future_structured_bindings_survive_save_and_known_command_reset_only_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        fs::write(
            store.path(),
            r#"{"shortcuts":{"bindings":{"future.multi":{"keys":["Mod+K","Mod+S"]}}}}"#,
        )
        .unwrap();
        let loaded = store.load();
        assert!(loaded.settings.shortcuts.bindings.is_empty());
        assert!(loaded.notice.is_some());
        let update = ShortcutsUpdateInput {
            bindings: BTreeMap::from([("repository.refresh".into(), Some("Mod+R".into()))]),
        };
        store.update_shortcuts(&update, Some(1)).unwrap();
        store
            .reset_shortcuts(Some(&["repository.refresh".into()]), Some(2))
            .unwrap();
        let disk: Value = serde_json::from_slice(&fs::read(store.path()).unwrap()).unwrap();
        assert_eq!(
            disk["shortcuts"]["bindings"]["future.multi"]["keys"][1],
            "Mod+S"
        );
        assert!(
            disk["shortcuts"]["bindings"]
                .get("repository.refresh")
                .is_none()
        );
    }

    #[test]
    fn extended_sections_validate_persist_reset_share_seq_and_preserve_unknown_fields() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().to_path_buf());
        let repo_store = ConfigStore::new(dir.path().to_path_buf());
        repo_store.save(RepoConfig::default()).unwrap();
        let repos_before = fs::read_to_string(repo_store.path()).unwrap();

        fs::write(
            store.path(),
            r#"{
                "version": 1,
                "language": { "locale": "en", "dateStyle": "iso" },
                "general": { "confirmBeforeDiscard": false, "telemetry": false },
                "git": { "customGitPath": "/usr/bin/git", "preferSystem": true },
                "diff": { "contextLines": 5, "ignoreWhitespace": true, "wordWrap": true, "algorithm": "histogram" },
                "updates": { "autoCheck": false, "channel": "prerelease", "skippedVersion": "1.2.0-rc.1", "etag": "abc" },
                "topExtra": { "flag": 123 }
            }"#,
        )
        .unwrap();

        let loaded = store.load();
        assert!(loaded.can_save);
        assert!(loaded.notice.is_none());
        assert_eq!(loaded.settings.language.locale, AppLocale::En);
        assert!(!loaded.settings.general.confirm_before_discard);
        assert_eq!(
            loaded.settings.git.custom_git_path.as_deref(),
            Some("/usr/bin/git")
        );
        assert_eq!(loaded.settings.diff.context_lines, 5);
        assert!(loaded.settings.diff.ignore_whitespace);
        assert!(loaded.settings.diff.word_wrap);
        assert!(!loaded.settings.updates.auto_check);
        assert_eq!(loaded.settings.updates.channel, UpdateChannel::Prerelease);
        assert_eq!(
            loaded.settings.updates.skipped_version.as_deref(),
            Some("1.2.0-rc.1")
        );

        // Update all five sections with monotonic client_seq
        let s1 = store
            .update_language(
                &LanguageUpdateInput {
                    locale: "zh-CN".into(),
                },
                Some(1),
            )
            .unwrap();
        assert_eq!(s1.settings.language.locale, AppLocale::ZhCn);

        let s2 = store
            .update_general(
                &GeneralUpdateInput {
                    confirm_before_discard: true,
                },
                Some(2),
            )
            .unwrap();
        assert!(s2.settings.general.confirm_before_discard);

        let s3 = store
            .update_git(
                &GitUpdateInput {
                    custom_git_path: Some("  /opt/git/bin/git  ".into()),
                },
                Some(3),
            )
            .unwrap();
        assert_eq!(
            s3.settings.git.custom_git_path.as_deref(),
            Some("/opt/git/bin/git")
        );

        let s4 = store
            .update_diff(
                &DiffUpdateInput {
                    context_lines: 12,
                    ignore_whitespace: false,
                    word_wrap: true,
                },
                Some(4),
            )
            .unwrap();
        assert_eq!(s4.settings.diff.context_lines, 12);
        assert!(!s4.settings.diff.ignore_whitespace);
        assert!(s4.settings.diff.word_wrap);

        let s5 = store
            .update_updates(
                &UpdatesUpdateInput {
                    auto_check: true,
                    channel: "stable".into(),
                    skipped_version: Some("v2.0.0".into()),
                },
                Some(5),
            )
            .unwrap();
        assert_eq!(
            s5.settings.updates.skipped_version.as_deref(),
            Some("2.0.0")
        );
        assert_eq!(s5.last_client_seq, 5);

        // Stale seq must not overwrite newer sections
        let stale = store
            .update_diff(
                &DiffUpdateInput {
                    context_lines: 1,
                    ignore_whitespace: true,
                    word_wrap: false,
                },
                Some(3),
            )
            .unwrap();
        assert_eq!(stale.settings.diff.context_lines, 12);

        // Validation rejections
        assert!(matches!(
            store.update_language(
                &LanguageUpdateInput {
                    locale: "fr".into()
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_git(
                &GitUpdateInput {
                    custom_git_path: Some("   ".into())
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_git(
                &GitUpdateInput {
                    custom_git_path: Some("/usr/bin/git\0bad".into())
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_git(
                &GitUpdateInput {
                    custom_git_path: Some("a".repeat(MAX_CUSTOM_GIT_PATH_CHARS + 1))
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_diff(
                &DiffUpdateInput {
                    context_lines: 0,
                    ignore_whitespace: false,
                    word_wrap: false
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_diff(
                &DiffUpdateInput {
                    context_lines: 21,
                    ignore_whitespace: false,
                    word_wrap: false
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_updates(
                &UpdatesUpdateInput {
                    auto_check: true,
                    channel: "nightly".into(),
                    skipped_version: None
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));
        assert!(matches!(
            store.update_updates(
                &UpdatesUpdateInput {
                    auto_check: true,
                    channel: "stable".into(),
                    skipped_version: Some("not-a-semver".into())
                },
                None
            ),
            Err(SettingsError::InvalidInput(_))
        ));

        // Reset each section and verify unknown fields survive everywhere
        store.reset_language(Some(6)).unwrap();
        store.reset_general(Some(7)).unwrap();
        store.reset_git(Some(8)).unwrap();
        store.reset_diff(Some(9)).unwrap();
        let after = store.reset_updates(Some(10)).unwrap();
        assert_eq!(after.settings.language.locale, AppLocale::System);
        assert!(after.settings.general.confirm_before_discard);
        assert_eq!(after.settings.git.custom_git_path, None);
        assert_eq!(after.settings.diff.context_lines, 3);
        assert!(!after.settings.diff.ignore_whitespace);
        assert!(!after.settings.diff.word_wrap);
        assert!(after.settings.updates.auto_check);
        assert_eq!(after.settings.updates.channel, UpdateChannel::Stable);
        assert_eq!(after.settings.updates.skipped_version, None);

        let disk: Value = serde_json::from_slice(&fs::read(store.path()).unwrap()).unwrap();
        assert_eq!(disk["language"]["dateStyle"], "iso");
        assert_eq!(disk["general"]["telemetry"], false);
        assert_eq!(disk["git"]["preferSystem"], true);
        assert_eq!(disk["diff"]["algorithm"], "histogram");
        assert_eq!(disk["updates"]["etag"], "abc");
        assert_eq!(disk["topExtra"]["flag"], 123);

        // repos.json never touched
        assert_eq!(fs::read_to_string(repo_store.path()).unwrap(), repos_before);
    }
}
