import { describe, expect, it } from "vitest";
import {
  APP_SETTINGS_VERSION,
  CODE_FONT_PRESETS,
  DEFAULT_CODE_FONT_FAMILY,
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_DIFF_CONTEXT_LINES,
  DEFAULT_UI_FONT_FAMILY,
  DEFAULT_UI_FONT_SIZE,
  MAX_CODE_FONT_SIZE,
  MAX_CUSTOM_GIT_PATH_CHARS,
  MAX_DIFF_CONTEXT_LINES,
  MAX_FONT_FAMILY_CHARS,
  MAX_SKIPPED_VERSION_CHARS,
  MAX_UI_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_DIFF_CONTEXT_LINES,
  MIN_UI_FONT_SIZE,
  UI_FONT_PRESETS,
  appearanceEqual,
  clampCodeFontSize,
  clampDiffContextLines,
  clampUiFontSize,
  computeEffectiveShortcuts,
  defaultAppSettings,
  defaultAppearanceSettings,
  defaultDiffSettings,
  defaultGeneralSettings,
  defaultGitSettings,
  defaultLanguageSettings,
  defaultShortcutSettings,
  defaultUpdateSettings,
  diffEqual,
  generalEqual,
  gitEqual,
  hasCustomShortcutOverrides,
  isAppLocale,
  isCodeFontPreset,
  isThemeMode,
  isUiFontPreset,
  isUpdateChannel,
  isValidCodeFontSize,
  isValidDiffContextLines,
  isValidUiFontSize,
  languageEqual,
  normalizeAppSettings,
  normalizeAppearanceSettings,
  normalizeDiffSettings,
  normalizeGeneralSettings,
  normalizeGitSettings,
  normalizeLanguageSettings,
  normalizeShortcutSettings,
  normalizeUpdateSettings,
  resolveCodeFontStack,
  resolveUiFontStack,
  shortcutsEqual,
  updatesEqual,
  validateAppearanceSettings,
  validateCustomGitPath,
  validateDiffSettings,
  validateFontFamilyInput,
  validateGeneralSettings,
  validateGitSettings,
  validateLanguageSettings,
  validateShortcutBindings,
  validateSkippedVersion,
  validateUpdateSettings,
} from "./settingsModel";

describe("settingsModel", () => {
  it("provides compact desktop defaults across all sections", () => {
    const defaults = defaultAppSettings();
    expect(defaults).toEqual({
      version: APP_SETTINGS_VERSION,
      appearance: {
        theme: "system",
        uiFontFamily: DEFAULT_UI_FONT_FAMILY,
        uiFontSize: DEFAULT_UI_FONT_SIZE,
        codeFontFamily: DEFAULT_CODE_FONT_FAMILY,
        codeFontSize: DEFAULT_CODE_FONT_SIZE,
      },
      language: {
        locale: "system",
      },
      general: {
        confirmBeforeDiscard: true,
      },
      git: {
        customGitPath: null,
      },
      diff: {
        contextLines: DEFAULT_DIFF_CONTEXT_LINES,
        ignoreWhitespace: false,
        wordWrap: false,
      },
      updates: {
        autoCheck: true,
        channel: "stable",
        skippedVersion: null,
      },
    });
  });

  it("validates theme modes, font sizes, and safe font family strings", () => {
    expect(isThemeMode("system")).toBe(true);
    expect(isThemeMode("light")).toBe(true);
    expect(isThemeMode("dark")).toBe(true);
    expect(isThemeMode("high-contrast")).toBe(false);
    expect(isThemeMode(null)).toBe(false);

    expect(isValidUiFontSize(MIN_UI_FONT_SIZE)).toBe(true);
    expect(isValidUiFontSize(MAX_UI_FONT_SIZE)).toBe(true);
    expect(isValidUiFontSize(MIN_UI_FONT_SIZE - 1)).toBe(false);
    expect(isValidUiFontSize(MAX_UI_FONT_SIZE + 1)).toBe(false);
    expect(isValidUiFontSize(13.5)).toBe(false);
    expect(isValidUiFontSize("13")).toBe(false);

    expect(isValidCodeFontSize(MIN_CODE_FONT_SIZE)).toBe(true);
    expect(isValidCodeFontSize(MAX_CODE_FONT_SIZE)).toBe(true);
    expect(isValidCodeFontSize(MIN_CODE_FONT_SIZE - 1)).toBe(false);
    expect(isValidCodeFontSize(MAX_CODE_FONT_SIZE + 1)).toBe(false);
    expect(isValidCodeFontSize(12.2)).toBe(false);

    expect(clampUiFontSize(5)).toBe(MIN_UI_FONT_SIZE);
    expect(clampUiFontSize(99)).toBe(MAX_UI_FONT_SIZE);
    expect(clampUiFontSize(Number.NaN)).toBe(DEFAULT_UI_FONT_SIZE);
    expect(clampCodeFontSize(2)).toBe(MIN_CODE_FONT_SIZE);
    expect(clampCodeFontSize(99)).toBe(MAX_CODE_FONT_SIZE);
    expect(clampCodeFontSize(Number.POSITIVE_INFINITY)).toBe(
      DEFAULT_CODE_FONT_SIZE,
    );

    expect(validateFontFamilyInput("  JetBrains Mono  ")).toBe(
      "JetBrains Mono",
    );
    expect(validateFontFamilyInput("Noto Sans CJK SC")).toBe(
      "Noto Sans CJK SC",
    );
    expect(validateFontFamilyInput("")).toBeNull();
    expect(validateFontFamilyInput("   ")).toBeNull();
    expect(
      validateFontFamilyInput("a".repeat(MAX_FONT_FAMILY_CHARS + 1)),
    ).toBeNull();
    expect(validateFontFamilyInput("Inter; background: red")).toBeNull();
    expect(validateFontFamilyInput('Inter"')).toBeNull();
    expect(validateFontFamilyInput("Inter\nHack")).toBeNull();
    expect(validateFontFamilyInput("Inter{}")).toBeNull();
  });

  it("normalizes partial or invalid settings gracefully while preserving unknown top-level keys", () => {
    expect(normalizeAppearanceSettings(null)).toEqual(
      defaultAppearanceSettings(),
    );
    expect(normalizeAppearanceSettings([])).toEqual(
      defaultAppearanceSettings(),
    );
    expect(
      normalizeAppearanceSettings({
        theme: "sepia",
        uiFontFamily: "bad;font",
        uiFontSize: 42,
        codeFontFamily: "fira-code",
        codeFontSize: 14,
      }),
    ).toEqual({
      theme: "system",
      uiFontFamily: "system",
      uiFontSize: 13,
      codeFontFamily: "fira-code",
      codeFontSize: 14,
    });

    const normalized = normalizeAppSettings({
      version: 1,
      appearance: { theme: "light", uiFontSize: 15 },
      language: { locale: "zh-CN" },
      general: { confirmBeforeDiscard: false },
      git: { customGitPath: "  /usr/local/bin/git  " },
      diff: { contextLines: 8, ignoreWhitespace: true, wordWrap: true },
      updates: {
        autoCheck: false,
        channel: "prerelease",
        skippedVersion: "v1.2.3-rc.1",
      },
      futureSection: { enabled: true },
    });
    expect(normalized.version).toBe(1);
    expect(normalized.appearance.theme).toBe("light");
    expect(normalized.appearance.uiFontSize).toBe(15);
    expect(normalized.appearance.codeFontSize).toBe(12);
    expect(normalized.language).toEqual({ locale: "zh-CN" });
    expect(normalized.general).toEqual({ confirmBeforeDiscard: false });
    expect(normalized.git).toEqual({ customGitPath: "/usr/local/bin/git" });
    expect(normalized.diff).toEqual({
      contextLines: 8,
      ignoreWhitespace: true,
      wordWrap: true,
    });
    expect(normalized.updates).toEqual({
      autoCheck: false,
      channel: "prerelease",
      skippedVersion: "1.2.3-rc.1",
    });
    expect(normalized.futureSection).toEqual({ enabled: true });
  });

  it("validates and normalizes language, general, git, diff, and updates sections", () => {
    // Language
    expect(isAppLocale("system")).toBe(true);
    expect(isAppLocale("en")).toBe(true);
    expect(isAppLocale("zh-CN")).toBe(true);
    expect(isAppLocale("fr-FR")).toBe(false);
    expect(normalizeLanguageSettings(null)).toEqual(defaultLanguageSettings());
    expect(normalizeLanguageSettings({ locale: "invalid" })).toEqual({
      locale: "system",
    });
    expect(validateLanguageSettings({ locale: "zh-CN" })).toBeNull();
    expect(
      validateLanguageSettings({ locale: "de" as "en" }),
    ).toMatch(/system.*en.*zh-CN/);
    expect(languageEqual({ locale: "en" }, { locale: "en" })).toBe(true);
    expect(languageEqual({ locale: "en" }, { locale: "zh-CN" })).toBe(false);

    // General
    expect(normalizeGeneralSettings(null)).toEqual(defaultGeneralSettings());
    expect(normalizeGeneralSettings({ confirmBeforeDiscard: "yes" })).toEqual({
      confirmBeforeDiscard: true,
    });
    expect(validateGeneralSettings({ confirmBeforeDiscard: false })).toBeNull();
    expect(
      generalEqual(
        { confirmBeforeDiscard: true },
        { confirmBeforeDiscard: false },
      ),
    ).toBe(false);

    // Git
    expect(normalizeGitSettings(null)).toEqual(defaultGitSettings());
    expect(normalizeGitSettings({ customGitPath: "   " })).toEqual({
      customGitPath: null,
    });
    expect(normalizeGitSettings({ customGitPath: "/opt/git\n--evil" })).toEqual(
      { customGitPath: null },
    );
    expect(validateCustomGitPath(null)).toEqual({
      valid: true,
      value: null,
      error: null,
    });
    expect(validateCustomGitPath("  /usr/bin/git  ")).toEqual({
      valid: true,
      value: "/usr/bin/git",
      error: null,
    });
    expect(validateCustomGitPath("   ").valid).toBe(false);
    expect(validateCustomGitPath("/bin/git\0").valid).toBe(false);
    expect(
      validateCustomGitPath("a".repeat(MAX_CUSTOM_GIT_PATH_CHARS + 1)).valid,
    ).toBe(false);
    expect(validateGitSettings({ customGitPath: null })).toBeNull();
    expect(validateGitSettings({ customGitPath: "" })).toMatch(/empty/i);
    expect(
      gitEqual({ customGitPath: "/usr/bin/git" }, { customGitPath: null }),
    ).toBe(false);

    // Diff
    expect(isValidDiffContextLines(MIN_DIFF_CONTEXT_LINES)).toBe(true);
    expect(isValidDiffContextLines(MAX_DIFF_CONTEXT_LINES)).toBe(true);
    expect(isValidDiffContextLines(0)).toBe(false);
    expect(isValidDiffContextLines(21)).toBe(false);
    expect(isValidDiffContextLines(3.5)).toBe(false);
    expect(clampDiffContextLines(0)).toBe(MIN_DIFF_CONTEXT_LINES);
    expect(clampDiffContextLines(99)).toBe(MAX_DIFF_CONTEXT_LINES);
    expect(clampDiffContextLines(Number.NaN)).toBe(DEFAULT_DIFF_CONTEXT_LINES);
    expect(
      normalizeDiffSettings({
        contextLines: 99,
        ignoreWhitespace: "yes",
        wordWrap: true,
      }),
    ).toEqual({
      contextLines: DEFAULT_DIFF_CONTEXT_LINES,
      ignoreWhitespace: false,
      wordWrap: true,
    });
    expect(validateDiffSettings(defaultDiffSettings())).toBeNull();
    expect(
      validateDiffSettings({
        ...defaultDiffSettings(),
        contextLines: 25,
      }),
    ).toMatch(/1.*20/);
    expect(
      diffEqual(defaultDiffSettings(), {
        ...defaultDiffSettings(),
        wordWrap: true,
      }),
    ).toBe(false);

    // Updates
    expect(isUpdateChannel("stable")).toBe(true);
    expect(isUpdateChannel("prerelease")).toBe(true);
    expect(isUpdateChannel("nightly")).toBe(false);
    expect(validateSkippedVersion(null)).toEqual({
      valid: true,
      value: null,
      error: null,
    });
    expect(validateSkippedVersion("v2.3.4-beta.1")).toEqual({
      valid: true,
      value: "2.3.4-beta.1",
      error: null,
    });
    expect(validateSkippedVersion("  ").valid).toBe(false);
    expect(validateSkippedVersion("1.2.3\n4").valid).toBe(false);
    expect(validateSkippedVersion("not-a-semver").valid).toBe(false);
    expect(
      validateSkippedVersion("1.0.0-" + "a".repeat(MAX_SKIPPED_VERSION_CHARS))
        .valid,
    ).toBe(false);
    expect(
      normalizeUpdateSettings({
        autoCheck: "bad",
        channel: "nightly",
        skippedVersion: "invalid",
      }),
    ).toEqual(defaultUpdateSettings());
    expect(validateUpdateSettings(defaultUpdateSettings())).toBeNull();
    expect(
      validateUpdateSettings({
        ...defaultUpdateSettings(),
        channel: "beta" as "stable",
      }),
    ).toMatch(/stable.*prerelease/);
    expect(
      updatesEqual(defaultUpdateSettings(), {
        ...defaultUpdateSettings(),
        skippedVersion: "1.0.0",
      }),
    ).toBe(false);
  });

  it("resolves font presets and custom fonts with CJK & cross-platform fallbacks", () => {
    for (const preset of UI_FONT_PRESETS) {
      expect(isUiFontPreset(preset.id)).toBe(true);
      const stack = resolveUiFontStack(preset.id);
      expect(stack).toContain("sans-serif");
      expect(stack).toMatch(/PingFang SC|Noto Sans CJK SC/);
    }
    for (const preset of CODE_FONT_PRESETS) {
      expect(isCodeFontPreset(preset.id)).toBe(true);
      const stack = resolveCodeFontStack(preset.id);
      expect(stack).toContain("monospace");
      expect(stack).toMatch(/PingFang SC|Sarasa Mono SC/);
    }

    expect(isUiFontPreset("Custom Sans")).toBe(false);
    expect(resolveUiFontStack("Custom Sans")).toMatch(
      /^"Custom Sans", .+, sans-serif$/,
    );
    expect(resolveCodeFontStack("Hack Nerd Font")).toMatch(
      /^"Hack Nerd Font", .+, monospace$/,
    );
    // Unsafe font string falls back safely to default stack
    expect(resolveUiFontStack("Evil;color:red")).toBe(
      resolveUiFontStack("system"),
    );
    expect(resolveCodeFontStack("Evil{}font")).toBe(
      resolveCodeFontStack("default"),
    );
  });

  it("validates complete appearance objects and compares equality", () => {
    const base = defaultAppearanceSettings();
    expect(validateAppearanceSettings(base)).toBeNull();
    expect(appearanceEqual(base, { ...base })).toBe(true);
    expect(appearanceEqual(base, { ...base, theme: "dark" })).toBe(false);
    expect(validateAppearanceSettings({ ...base, uiFontSize: 99 })).toMatch(
      /11.*18/,
    );
    expect(validateAppearanceSettings({ ...base, codeFontSize: 6 })).toMatch(
      /10.*24/,
    );
    expect(
      validateAppearanceSettings({ ...base, uiFontFamily: "bad;css" }),
    ).toMatch(/safe characters/);
  });

  it("normalizes, validates, and resolves shortcut overrides while keeping defaults intact", () => {
    expect(normalizeShortcutSettings(null)).toEqual(defaultShortcutSettings());
    expect(normalizeShortcutSettings({ bindings: "not-an-object" })).toEqual(
      defaultShortcutSettings(),
    );

    const normalized = normalizeShortcutSettings({
      openSettings: "Ctrl+,", // legacy unknown field inside shortcuts
      bindings: {
        "repository.refresh": "shift+mod+r",
        "changes.stageSelected": null,
        "future.command": "Mod+J",
        "bad.chord": "not++a++key",
        "bad id!": "Mod+K",
        "bad.type": 42,
      },
    });
    expect(normalized.bindings).toEqual({
      "repository.refresh": "Mod+Shift+R",
      "changes.stageSelected": null,
      "future.command": "Mod+J",
    });

    const effective = computeEffectiveShortcuts(normalized);
    expect(effective["repository.refresh"]).toBe("Mod+Shift+R");
    expect(effective["changes.stageSelected"]).toBeNull();
    expect(effective["app.openCommandPalette"]).toBe("Mod+Shift+P");

    expect(hasCustomShortcutOverrides(defaultShortcutSettings())).toBe(false);
    expect(hasCustomShortcutOverrides(normalized)).toBe(true);
    expect(
      shortcutsEqual(normalized, { bindings: { ...normalized.bindings } }),
    ).toBe(true);
    expect(validateShortcutBindings(normalized.bindings)).toBeNull();
    expect(validateShortcutBindings({ "bad id!": "Mod+K" })).toMatch(
      /Invalid command/,
    );
    expect(
      validateShortcutBindings({ "repository.refresh": "Ctrl+Shift" }),
    ).toMatch(/Invalid shortcut/);
  });

  it("applies recorder restrictions to disk bindings while respecting explicit unbinds", () => {
    const effective = computeEffectiveShortcuts({
      bindings: {
        "changes.commit": "Mod+Shift+Z",
        "repository.refresh": "Tab",
        "conflict.save": "Mod+Y",
        "changes.stageSelected": null,
      },
    });
    expect(effective["changes.commit"]).toBe("Mod+Enter");
    expect(effective["repository.refresh"]).toBe("F5");
    expect(effective["conflict.save"]).toBe("Mod+S");
    expect(effective["changes.stageSelected"]).toBeNull();
  });
});
