import {
  COMMAND_DEFINITIONS,
} from "@/commands/commandDefinitions";
import { validateShortcutForCommand } from "@/commands/commandContext";
import type { CommandId } from "@/commands/commandTypes";
import { normalizeShortcutString } from "@/lib/shortcutParser";
import type {
  AppLocale,
  AppSettings,
  AppearanceSettings,
  DiffSettings,
  GeneralSettings,
  GitSettings,
  LanguageSettings,
  ShortcutSettings,
  ThemeMode,
  UpdateChannel,
  UpdateSettings,
} from "@/lib/types";

export const APP_SETTINGS_VERSION = 1;

export const DEFAULT_UI_FONT_FAMILY = "system";
export const DEFAULT_UI_FONT_SIZE = 13;
export const MIN_UI_FONT_SIZE = 11;
export const MAX_UI_FONT_SIZE = 18;

export const DEFAULT_CODE_FONT_FAMILY = "default";
export const DEFAULT_CODE_FONT_SIZE = 12;
export const MIN_CODE_FONT_SIZE = 10;
export const MAX_CODE_FONT_SIZE = 24;

export const MAX_FONT_FAMILY_CHARS = 120;

export const DEFAULT_DIFF_CONTEXT_LINES = 3;
export const MIN_DIFF_CONTEXT_LINES = 1;
export const MAX_DIFF_CONTEXT_LINES = 20;

export const MAX_CUSTOM_GIT_PATH_CHARS = 1024;
export const MAX_SKIPPED_VERSION_CHARS = 64;

export interface FontPreset {
  id: string;
  label: string;
  description: string;
  cssStack: string;
}

const UI_FALLBACK_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans", Roboto, Helvetica, Arial, sans-serif';

const CODE_FALLBACK_STACK =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", "Sarasa Mono SC", "PingFang SC", "Microsoft YaHei", monospace';

export const UI_FONT_PRESETS: readonly FontPreset[] = [
  {
    id: "system",
    label: "System Default",
    description: "Follows platform UI font with CJK fallback",
    cssStack: UI_FALLBACK_STACK,
  },
  {
    id: "inter",
    label: "Inter",
    description: "Clean geometric sans-serif for dense toolbars",
    cssStack: `"Inter", ${UI_FALLBACK_STACK}`,
  },
  {
    id: "noto-sans",
    label: "Noto Sans",
    description: "Balanced Latin and CJK typography",
    cssStack: `"Noto Sans", "Noto Sans CJK SC", "Noto Sans SC", ${UI_FALLBACK_STACK}`,
  },
  {
    id: "segoe-ui",
    label: "Segoe UI / SF Pro",
    description: "Humanist desktop UI sans-serif",
    cssStack: `"Segoe UI", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`,
  },
  {
    id: "ubuntu",
    label: "Ubuntu / Cantarell",
    description: "Linux desktop sans-serif family",
    cssStack: `"Ubuntu", "Cantarell", "DejaVu Sans", "Noto Sans CJK SC", ${UI_FALLBACK_STACK}`,
  },
];

export const CODE_FONT_PRESETS: readonly FontPreset[] = [
  {
    id: "default",
    label: "System Monospace",
    description: "Platform default monospace stack",
    cssStack: CODE_FALLBACK_STACK,
  },
  {
    id: "jetbrains-mono",
    label: "JetBrains Mono",
    description: "High-legibility developer monospace",
    cssStack: `"JetBrains Mono", ${CODE_FALLBACK_STACK}`,
  },
  {
    id: "fira-code",
    label: "Fira Code",
    description: "Crisp monospace optimized for diffs",
    cssStack: `"Fira Code", "Fira Mono", ${CODE_FALLBACK_STACK}`,
  },
  {
    id: "cascadia-mono",
    label: "Cascadia Mono",
    description: "Modern Windows / cross-platform terminal monospace",
    cssStack: `"Cascadia Mono", "Cascadia Code", ${CODE_FALLBACK_STACK}`,
  },
  {
    id: "source-code-pro",
    label: "Source Code Pro",
    description: "Neutral editorial monospace",
    cssStack: `"Source Code Pro", ${CODE_FALLBACK_STACK}`,
  },
  {
    id: "ibm-plex-mono",
    label: "IBM Plex Mono",
    description: "Distinctive technical monospace",
    cssStack: `"IBM Plex Mono", ${CODE_FALLBACK_STACK}`,
  },
];

export function defaultAppearanceSettings(): AppearanceSettings {
  return {
    theme: "system",
    uiFontFamily: DEFAULT_UI_FONT_FAMILY,
    uiFontSize: DEFAULT_UI_FONT_SIZE,
    codeFontFamily: DEFAULT_CODE_FONT_FAMILY,
    codeFontSize: DEFAULT_CODE_FONT_SIZE,
  };
}

export function defaultLanguageSettings(): LanguageSettings {
  return {
    locale: "system",
  };
}

export function defaultGeneralSettings(): GeneralSettings {
  return {
    confirmBeforeDiscard: true,
  };
}

export function defaultGitSettings(): GitSettings {
  return {
    customGitPath: null,
  };
}

export function defaultDiffSettings(): DiffSettings {
  return {
    contextLines: DEFAULT_DIFF_CONTEXT_LINES,
    ignoreWhitespace: false,
    wordWrap: false,
  };
}

export function defaultUpdateSettings(): UpdateSettings {
  return {
    autoCheck: true,
    channel: "stable",
    skippedVersion: null,
  };
}

export function defaultAppSettings(): AppSettings {
  return {
    version: APP_SETTINGS_VERSION,
    appearance: defaultAppearanceSettings(),
    language: defaultLanguageSettings(),
    general: defaultGeneralSettings(),
    git: defaultGitSettings(),
    diff: defaultDiffSettings(),
    updates: defaultUpdateSettings(),
  };
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "system" || value === "light" || value === "dark";
}

export function isAppLocale(value: unknown): value is AppLocale {
  return value === "system" || value === "en" || value === "zh-CN";
}

export function isUpdateChannel(value: unknown): value is UpdateChannel {
  return value === "stable" || value === "prerelease";
}

const UNSAFE_FONT_CHAR_RE = /[;{}()"'\\/<>`\u0000-\u001f\u007f]/;

export function validateFontFamilyInput(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if ([...trimmed].length > MAX_FONT_FAMILY_CHARS) return null;
  if (UNSAFE_FONT_CHAR_RE.test(trimmed)) return null;
  return trimmed;
}

export function isValidUiFontSize(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_UI_FONT_SIZE &&
    value <= MAX_UI_FONT_SIZE
  );
}

export function isValidCodeFontSize(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_CODE_FONT_SIZE &&
    value <= MAX_CODE_FONT_SIZE
  );
}

export function clampUiFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_UI_FONT_SIZE;
  return Math.max(
    MIN_UI_FONT_SIZE,
    Math.min(MAX_UI_FONT_SIZE, Math.round(value)),
  );
}

export function clampCodeFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CODE_FONT_SIZE;
  return Math.max(
    MIN_CODE_FONT_SIZE,
    Math.min(MAX_CODE_FONT_SIZE, Math.round(value)),
  );
}

export function normalizeAppearanceSettings(raw: unknown): AppearanceSettings {
  const defaults = defaultAppearanceSettings();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const theme = isThemeMode(obj.theme) ? obj.theme : defaults.theme;
  const uiFontFamily =
    validateFontFamilyInput(obj.uiFontFamily) ?? defaults.uiFontFamily;
  const uiFontSize = isValidUiFontSize(obj.uiFontSize)
    ? obj.uiFontSize
    : defaults.uiFontSize;
  const codeFontFamily =
    validateFontFamilyInput(obj.codeFontFamily) ?? defaults.codeFontFamily;
  const codeFontSize = isValidCodeFontSize(obj.codeFontSize)
    ? obj.codeFontSize
    : defaults.codeFontSize;
  return {
    theme,
    uiFontFamily,
    uiFontSize,
    codeFontFamily,
    codeFontSize,
  };
}

export function validateAppearanceSettings(
  input: AppearanceSettings,
): string | null {
  if (!isThemeMode(input.theme)) {
    return "Theme must be System, Light, or Dark.";
  }
  if (!validateFontFamilyInput(input.uiFontFamily)) {
    return `Interface font family must be 1–${MAX_FONT_FAMILY_CHARS} safe characters.`;
  }
  if (!isValidUiFontSize(input.uiFontSize)) {
    return `Interface font size must be an integer between ${MIN_UI_FONT_SIZE} and ${MAX_UI_FONT_SIZE}px.`;
  }
  if (!validateFontFamilyInput(input.codeFontFamily)) {
    return `Code font family must be 1–${MAX_FONT_FAMILY_CHARS} safe characters.`;
  }
  if (!isValidCodeFontSize(input.codeFontSize)) {
    return `Code font size must be an integer between ${MIN_CODE_FONT_SIZE} and ${MAX_CODE_FONT_SIZE}px.`;
  }
  return null;
}

export function normalizeAppSettings(raw: unknown): AppSettings {
  const defaults = defaultAppSettings();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const version =
    typeof obj.version === "number" &&
    Number.isInteger(obj.version) &&
    obj.version >= 1
      ? obj.version
      : APP_SETTINGS_VERSION;
  return {
    ...obj,
    version,
    appearance: normalizeAppearanceSettings(obj.appearance),
    language: normalizeLanguageSettings(obj.language),
    general: normalizeGeneralSettings(obj.general),
    git: normalizeGitSettings(obj.git),
    diff: normalizeDiffSettings(obj.diff),
    updates: normalizeUpdateSettings(obj.updates),
  };
}

export function appearanceEqual(
  a: AppearanceSettings,
  b: AppearanceSettings,
): boolean {
  return (
    a.theme === b.theme &&
    a.uiFontFamily === b.uiFontFamily &&
    a.uiFontSize === b.uiFontSize &&
    a.codeFontFamily === b.codeFontFamily &&
    a.codeFontSize === b.codeFontSize
  );
}

export function resolveUiFontStack(fontFamily: string): string {
  const valid = validateFontFamilyInput(fontFamily) ?? DEFAULT_UI_FONT_FAMILY;
  const preset = UI_FONT_PRESETS.find((item) => item.id === valid);
  if (preset) return preset.cssStack;
  return `"${valid}", ${UI_FALLBACK_STACK}`;
}

export function resolveCodeFontStack(fontFamily: string): string {
  const valid = validateFontFamilyInput(fontFamily) ?? DEFAULT_CODE_FONT_FAMILY;
  const preset = CODE_FONT_PRESETS.find((item) => item.id === valid);
  if (preset) return preset.cssStack;
  return `"${valid}", ${CODE_FALLBACK_STACK}`;
}

export function isUiFontPreset(id: string): boolean {
  return UI_FONT_PRESETS.some((item) => item.id === id);
}

export function defaultShortcutSettings(): ShortcutSettings {
  return {
    bindings: {},
  };
}

const VALID_COMMAND_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

export function isValidCommandIdFormat(id: unknown): id is string {
  return typeof id === "string" && VALID_COMMAND_ID_RE.test(id.trim());
}

export function normalizeShortcutSettings(raw: unknown): ShortcutSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaultShortcutSettings();
  }
  const obj = raw as Record<string, unknown>;
  const bindings: Record<string, string | null> = {};
  const rawBindings = obj.bindings;
  if (
    typeof rawBindings === "object" &&
    rawBindings !== null &&
    !Array.isArray(rawBindings)
  ) {
    for (const [rawId, rawVal] of Object.entries(
      rawBindings as Record<string, unknown>,
    )) {
      if (!isValidCommandIdFormat(rawId)) continue;
      const id = rawId.trim();
      if (rawVal === null) {
        bindings[id] = null;
      } else if (typeof rawVal === "string") {
        const canonical = normalizeShortcutString(rawVal);
        if (canonical) {
          bindings[id] = canonical;
        }
      }
    }
  }
  return { bindings };
}

export function validateShortcutBindings(
  bindings: Readonly<Record<string, string | null>>,
): string | null {
  const entries = Object.entries(bindings);
  if (entries.length > 512) {
    return "Too many shortcut bindings configured (maximum 512).";
  }
  for (const [id, value] of entries) {
    if (!isValidCommandIdFormat(id)) {
      return `Invalid command identifier '${id}'.`;
    }
    if (value !== null) {
      if (typeof value !== "string" || !normalizeShortcutString(value)) {
        return `Invalid shortcut '${String(value)}' for command '${id}'.`;
      }
    }
  }
  return null;
}

export function shortcutsEqual(
  a: Pick<ShortcutSettings, "bindings">,
  b: Pick<ShortcutSettings, "bindings">,
): boolean {
  const keysA = Object.keys(a.bindings);
  const keysB = Object.keys(b.bindings);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!(key in b.bindings)) return false;
    if (a.bindings[key] !== b.bindings[key]) return false;
  }
  return true;
}

/**
 * Compute the full effective shortcut map (`CommandId -> canonical chord | null`)
 * by layering user overrides on top of static command defaults.
 * - Absent key in `overrides.bindings`: uses `def.defaultShortcut`.
 * - Valid string in `overrides.bindings`: uses normalized user shortcut.
 * - Explicit `null` in `overrides.bindings`: unbound (`null`).
 */
export function computeEffectiveShortcuts(
  overrides: Pick<ShortcutSettings, "bindings">,
): Record<CommandId, string | null> {
  const effective = {} as Record<CommandId, string | null>;
  for (const def of COMMAND_DEFINITIONS) {
    if (Object.prototype.hasOwnProperty.call(overrides.bindings, def.id)) {
      const value = overrides.bindings[def.id];
      if (value === null) {
        effective[def.id] = null;
      } else {
        effective[def.id] = validateShortcutForCommand(value, def).status === "error"
          ? def.defaultShortcut
          : normalizeShortcutString(value);
      }
    } else {
      effective[def.id] = def.defaultShortcut;
    }
  }
  return effective;
}

export function hasCustomShortcutOverrides(
  overrides: Pick<ShortcutSettings, "bindings">,
): boolean {
  for (const def of COMMAND_DEFINITIONS) {
    if (Object.prototype.hasOwnProperty.call(overrides.bindings, def.id)) {
      const value = overrides.bindings[def.id];
      if (value !== def.defaultShortcut) return true;
    }
  }
  return false;
}

export function isCodeFontPreset(id: string): boolean {
  return CODE_FONT_PRESETS.some((item) => item.id === id);
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export function normalizeLanguageSettings(raw: unknown): LanguageSettings {
  const defaults = defaultLanguageSettings();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const locale = isAppLocale(obj.locale) ? obj.locale : defaults.locale;
  return { locale };
}

export function validateLanguageSettings(
  input: Pick<LanguageSettings, "locale">,
): string | null {
  if (!isAppLocale(input.locale)) {
    return "Language must be 'system', 'en', or 'zh-CN'.";
  }
  return null;
}

export function languageEqual(
  a: Pick<LanguageSettings, "locale">,
  b: Pick<LanguageSettings, "locale">,
): boolean {
  return a.locale === b.locale;
}

export function normalizeGeneralSettings(raw: unknown): GeneralSettings {
  const defaults = defaultGeneralSettings();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const confirmBeforeDiscard =
    typeof obj.confirmBeforeDiscard === "boolean"
      ? obj.confirmBeforeDiscard
      : defaults.confirmBeforeDiscard;
  return { confirmBeforeDiscard };
}

export function validateGeneralSettings(
  input: Pick<GeneralSettings, "confirmBeforeDiscard">,
): string | null {
  if (typeof input.confirmBeforeDiscard !== "boolean") {
    return "confirmBeforeDiscard must be a boolean.";
  }
  return null;
}

export function generalEqual(
  a: Pick<GeneralSettings, "confirmBeforeDiscard">,
  b: Pick<GeneralSettings, "confirmBeforeDiscard">,
): boolean {
  return a.confirmBeforeDiscard === b.confirmBeforeDiscard;
}

export function validateCustomGitPath(
  raw: string | null | undefined,
): { valid: boolean; value: string | null; error: string | null } {
  if (raw === null || raw === undefined) {
    return { valid: true, value: null, error: null };
  }
  if (typeof raw !== "string") {
    return {
      valid: false,
      value: null,
      error: "Custom Git path must be a string or null.",
    };
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    return {
      valid: false,
      value: null,
      error: "Custom Git path cannot contain control or NUL characters.",
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      value: null,
      error: "Git executable path cannot be empty.",
    };
  }
  if ([...trimmed].length > MAX_CUSTOM_GIT_PATH_CHARS) {
    return {
      valid: false,
      value: null,
      error: `Custom Git path exceeds maximum length of ${MAX_CUSTOM_GIT_PATH_CHARS} characters.`,
    };
  }
  return { valid: true, value: trimmed, error: null };
}

export function normalizeGitSettings(raw: unknown): GitSettings {
  const defaults = defaultGitSettings();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.customGitPath !== "string") {
    return defaults;
  }
  const checked = validateCustomGitPath(obj.customGitPath);
  return { customGitPath: checked.valid ? checked.value : null };
}

export function validateGitSettings(
  input: Pick<GitSettings, "customGitPath">,
): string | null {
  const checked = validateCustomGitPath(input.customGitPath);
  return checked.valid ? null : checked.error;
}

export function gitEqual(
  a: Pick<GitSettings, "customGitPath">,
  b: Pick<GitSettings, "customGitPath">,
): boolean {
  return a.customGitPath === b.customGitPath;
}

export function isValidDiffContextLines(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_DIFF_CONTEXT_LINES &&
    value <= MAX_DIFF_CONTEXT_LINES
  );
}

export function clampDiffContextLines(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_DIFF_CONTEXT_LINES;
  return Math.max(
    MIN_DIFF_CONTEXT_LINES,
    Math.min(MAX_DIFF_CONTEXT_LINES, Math.round(value)),
  );
}

export function normalizeDiffSettings(raw: unknown): DiffSettings {
  const defaults = defaultDiffSettings();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  return {
    contextLines: isValidDiffContextLines(obj.contextLines)
      ? obj.contextLines
      : defaults.contextLines,
    ignoreWhitespace:
      typeof obj.ignoreWhitespace === "boolean"
        ? obj.ignoreWhitespace
        : defaults.ignoreWhitespace,
    wordWrap:
      typeof obj.wordWrap === "boolean" ? obj.wordWrap : defaults.wordWrap,
  };
}

export function validateDiffSettings(
  input: Pick<DiffSettings, "contextLines" | "ignoreWhitespace" | "wordWrap">,
): string | null {
  if (!isValidDiffContextLines(input.contextLines)) {
    return `Diff context lines must be an integer between ${MIN_DIFF_CONTEXT_LINES} and ${MAX_DIFF_CONTEXT_LINES}.`;
  }
  if (typeof input.ignoreWhitespace !== "boolean") {
    return "ignoreWhitespace must be a boolean.";
  }
  if (typeof input.wordWrap !== "boolean") {
    return "wordWrap must be a boolean.";
  }
  return null;
}

export function diffEqual(
  a: Pick<DiffSettings, "contextLines" | "ignoreWhitespace" | "wordWrap">,
  b: Pick<DiffSettings, "contextLines" | "ignoreWhitespace" | "wordWrap">,
): boolean {
  return (
    a.contextLines === b.contextLines &&
    a.ignoreWhitespace === b.ignoreWhitespace &&
    a.wordWrap === b.wordWrap
  );
}

export function validateSkippedVersion(
  raw: string | null | undefined,
): { valid: boolean; value: string | null; error: string | null } {
  if (raw === null || raw === undefined) {
    return { valid: true, value: null, error: null };
  }
  if (typeof raw !== "string") {
    return {
      valid: false,
      value: null,
      error: "skippedVersion must be a semantic version string or null.",
    };
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    return {
      valid: false,
      value: null,
      error: "skippedVersion cannot contain control or NUL characters.",
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      value: null,
      error: "skippedVersion cannot be empty. Pass null to clear it.",
    };
  }
  if ([...trimmed].length > MAX_SKIPPED_VERSION_CHARS) {
    return {
      valid: false,
      value: null,
      error: `skippedVersion exceeds maximum length of ${MAX_SKIPPED_VERSION_CHARS} characters.`,
    };
  }
  const stripped =
    trimmed.startsWith("v") || trimmed.startsWith("V")
      ? trimmed.slice(1)
      : trimmed;
  if (!SEMVER_RE.test(stripped)) {
    return {
      valid: false,
      value: null,
      error: `Invalid skippedVersion '${trimmed}'. Expected a semantic version (e.g. 1.2.3).`,
    };
  }
  return { valid: true, value: stripped, error: null };
}

export function normalizeUpdateSettings(raw: unknown): UpdateSettings {
  const defaults = defaultUpdateSettings();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const autoCheck =
    typeof obj.autoCheck === "boolean" ? obj.autoCheck : defaults.autoCheck;
  const channel = isUpdateChannel(obj.channel) ? obj.channel : defaults.channel;
  const skippedCheck =
    typeof obj.skippedVersion === "string"
      ? validateSkippedVersion(obj.skippedVersion)
      : { valid: true, value: null, error: null };
  return {
    autoCheck,
    channel,
    skippedVersion: skippedCheck.valid ? skippedCheck.value : null,
  };
}

export function validateUpdateSettings(
  input: Pick<UpdateSettings, "autoCheck" | "channel" | "skippedVersion">,
): string | null {
  if (typeof input.autoCheck !== "boolean") {
    return "autoCheck must be a boolean.";
  }
  if (!isUpdateChannel(input.channel)) {
    return "Update channel must be 'stable' or 'prerelease'.";
  }
  const checked = validateSkippedVersion(input.skippedVersion);
  return checked.valid ? null : checked.error;
}

export function updatesEqual(
  a: Pick<UpdateSettings, "autoCheck" | "channel" | "skippedVersion">,
  b: Pick<UpdateSettings, "autoCheck" | "channel" | "skippedVersion">,
): boolean {
  return (
    a.autoCheck === b.autoCheck &&
    a.channel === b.channel &&
    a.skippedVersion === b.skippedVersion
  );
}
