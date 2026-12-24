import { describe, expect, it } from "vitest";
import {
  APP_SETTINGS_VERSION,
  CODE_FONT_PRESETS,
  DEFAULT_CODE_FONT_FAMILY,
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_UI_FONT_FAMILY,
  DEFAULT_UI_FONT_SIZE,
  MAX_CODE_FONT_SIZE,
  MAX_FONT_FAMILY_CHARS,
  MAX_UI_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_UI_FONT_SIZE,
  UI_FONT_PRESETS,
  appearanceEqual,
  clampCodeFontSize,
  clampUiFontSize,
  defaultAppSettings,
  defaultAppearanceSettings,
  isCodeFontPreset,
  isThemeMode,
  isUiFontPreset,
  isValidCodeFontSize,
  isValidUiFontSize,
  normalizeAppSettings,
  normalizeAppearanceSettings,
  resolveCodeFontStack,
  resolveUiFontStack,
  validateAppearanceSettings,
  validateFontFamilyInput,
} from "./settingsModel";

describe("settingsModel", () => {
  it("provides compact desktop defaults", () => {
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
    expect(clampCodeFontSize(Number.POSITIVE_INFINITY)).toBe(DEFAULT_CODE_FONT_SIZE);

    expect(validateFontFamilyInput("  JetBrains Mono  ")).toBe("JetBrains Mono");
    expect(validateFontFamilyInput("Noto Sans CJK SC")).toBe("Noto Sans CJK SC");
    expect(validateFontFamilyInput("")).toBeNull();
    expect(validateFontFamilyInput("   ")).toBeNull();
    expect(validateFontFamilyInput("a".repeat(MAX_FONT_FAMILY_CHARS + 1))).toBeNull();
    expect(validateFontFamilyInput("Inter; background: red")).toBeNull();
    expect(validateFontFamilyInput('Inter"')).toBeNull();
    expect(validateFontFamilyInput("Inter\nHack")).toBeNull();
    expect(validateFontFamilyInput("Inter{}")).toBeNull();
  });

  it("normalizes partial or invalid settings gracefully while preserving unknown top-level keys", () => {
    expect(normalizeAppearanceSettings(null)).toEqual(defaultAppearanceSettings());
    expect(normalizeAppearanceSettings([])).toEqual(defaultAppearanceSettings());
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
      git: { executablePath: "/usr/bin/git" },
      language: "zh-CN",
    });
    expect(normalized.version).toBe(1);
    expect(normalized.appearance.theme).toBe("light");
    expect(normalized.appearance.uiFontSize).toBe(15);
    expect(normalized.appearance.codeFontSize).toBe(12);
    expect(normalized.git).toEqual({ executablePath: "/usr/bin/git" });
    expect(normalized.language).toBe("zh-CN");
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
    expect(resolveUiFontStack("Custom Sans")).toMatch(/^"Custom Sans", .+, sans-serif$/);
    expect(resolveCodeFontStack("Hack Nerd Font")).toMatch(/^"Hack Nerd Font", .+, monospace$/);
    // Unsafe font string falls back safely to default stack
    expect(resolveUiFontStack("Evil;color:red")).toBe(resolveUiFontStack("system"));
    expect(resolveCodeFontStack("Evil{}font")).toBe(resolveCodeFontStack("default"));
  });

  it("validates complete appearance objects and compares equality", () => {
    const base = defaultAppearanceSettings();
    expect(validateAppearanceSettings(base)).toBeNull();
    expect(appearanceEqual(base, { ...base })).toBe(true);
    expect(appearanceEqual(base, { ...base, theme: "dark" })).toBe(false);
    expect(
      validateAppearanceSettings({ ...base, uiFontSize: 99 }),
    ).toMatch(/11.*18/);
    expect(
      validateAppearanceSettings({ ...base, codeFontSize: 6 }),
    ).toMatch(/10.*24/);
    expect(
      validateAppearanceSettings({ ...base, uiFontFamily: "bad;css" }),
    ).toMatch(/safe characters/);
  });
});
