import type { SettingsTranslationKey } from "@/i18n";
import type { SettingsCategoryId } from "@/stores/settingsStore";

export interface SettingsCategoryMeta {
  id: SettingsCategoryId;
  label: string;
  description: string;
  labelKey: SettingsTranslationKey;
  subtitleKey: SettingsTranslationKey;
  descriptionKey: SettingsTranslationKey;
  enabled: boolean;
}

/**
 * Registry for Tine's global Settings Center covering all 9 categories.
 */
export const SETTINGS_CATEGORY_REGISTRY: readonly SettingsCategoryMeta[] = [
  {
    id: "appearance",
    label: "Appearance",
    description: "Theme mode and interface typography",
    labelKey: "settings.category.appearance.label",
    subtitleKey: "settings.category.appearance.subtitle",
    descriptionKey: "settings.category.appearance.description",
    enabled: true,
  },
  {
    id: "code",
    label: "Code & Diff",
    description:
      "Monospace font family and code size across diffs, blame, and editors",
    labelKey: "settings.category.code.label",
    subtitleKey: "settings.category.code.subtitle",
    descriptionKey: "settings.category.code.description",
    enabled: true,
  },
  {
    id: "general",
    label: "General",
    description: "Startup behavior and workspace safety preferences",
    labelKey: "settings.category.general.label",
    subtitleKey: "settings.category.general.subtitle",
    descriptionKey: "settings.category.general.description",
    enabled: true,
  },
  {
    id: "shortcuts",
    label: "Keyboard Shortcuts",
    description: "Global and view-specific key bindings",
    labelKey: "settings.category.shortcuts.label",
    subtitleKey: "settings.category.shortcuts.subtitle",
    descriptionKey: "settings.category.shortcuts.description",
    enabled: true,
  },
  {
    id: "language",
    label: "Language",
    description: "Display language and regional formatting",
    labelKey: "settings.category.language.label",
    subtitleKey: "settings.category.language.subtitle",
    descriptionKey: "settings.category.language.description",
    enabled: true,
  },
  {
    id: "git",
    label: "Git",
    description: "Git executable path and global author identity",
    labelKey: "settings.category.git.label",
    subtitleKey: "settings.category.git.subtitle",
    descriptionKey: "settings.category.git.description",
    enabled: true,
  },
  {
    id: "diff",
    label: "Diff",
    description: "Context lines, whitespace handling, and line wrapping",
    labelKey: "settings.category.diff.label",
    subtitleKey: "settings.category.diff.subtitle",
    descriptionKey: "settings.category.diff.description",
    enabled: true,
  },
  {
    id: "updates",
    label: "Updates",
    description: "Release channel and automatic update checks",
    labelKey: "settings.category.updates.label",
    subtitleKey: "settings.category.updates.subtitle",
    descriptionKey: "settings.category.updates.description",
    enabled: true,
  },
  {
    id: "diagnostics",
    label: "Diagnostics",
    description: "Local logs and sanitized diagnostic bundle export",
    labelKey: "settings.category.diagnostics.label",
    subtitleKey: "settings.category.diagnostics.subtitle",
    descriptionKey: "settings.category.diagnostics.description",
    enabled: true,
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
