import type { SettingsCategoryId } from "@/stores/settingsStore";

export interface SettingsCategoryMeta {
  id: SettingsCategoryId;
  label: string;
  description: string;
  enabled: boolean;
}

/**
 * Extensible registry for Tine's global Settings Center.
 * Future categories (general, shortcuts, language, git, diff, updates, diagnostics)
 * remain typed extension points and are omitted from navigation until implemented.
 */
export const SETTINGS_CATEGORY_REGISTRY: readonly SettingsCategoryMeta[] = [
  {
    id: "appearance",
    label: "Appearance",
    description: "Theme mode and interface typography",
    enabled: true,
  },
  {
    id: "code",
    label: "Code & Diff",
    description: "Monospace font family and code size across diffs, blame, and editors",
    enabled: true,
  },
  {
    id: "general",
    label: "General",
    description: "Startup behavior and workspace preferences",
    enabled: false,
  },
  {
    id: "shortcuts",
    label: "Keyboard Shortcuts",
    description: "Global and view-specific key bindings",
    enabled: true,
  },
  {
    id: "language",
    label: "Language",
    description: "Display language and localization",
    enabled: false,
  },
  {
    id: "git",
    label: "Git",
    description: "Git executable path and identity preferences",
    enabled: false,
  },
  {
    id: "diff",
    label: "Diff",
    description: "Context lines, whitespace, and external diff tools",
    enabled: false,
  },
  {
    id: "updates",
    label: "Updates",
    description: "Release channel and update checks",
    enabled: false,
  },
  {
    id: "diagnostics",
    label: "Diagnostics",
    description: "Logs and diagnostic bundle export",
    enabled: false,
  },
];

export const ACTIVE_SETTINGS_CATEGORIES: readonly SettingsCategoryMeta[] =
  SETTINGS_CATEGORY_REGISTRY.filter((category) => category.enabled);

export const SETTINGS_COPY = {
  dialogTitle: "Settings",
  dialogSubtitle: "Global application preferences saved in settings.json",
  resetAppearanceLabel: "Reset Appearance Defaults",
  resetShortcutsLabel: "Reset All Shortcuts",
  closeLabel: "Done",
  savedLabel: "Saved",
  savingLabel: "Saving…",
  readOnlyLabel: "Read-only",
  saveFailedLabel: "Save failed",
  retryLabel: "Retry Save",
  revertLabel: "Revert",
} as const;
