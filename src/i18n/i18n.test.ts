import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTEXT_LABELS } from "@/commands/commandContext";
import {
  COMMAND_CATEGORY_META,
  COMMAND_DEFINITIONS,
} from "@/commands/commandDefinitions";
import type { CommandCategoryId, CommandContextId, CommandId } from "@/commands/commandTypes";
import { SETTINGS_CATEGORY_REGISTRY } from "@/features/settings/settingsRegistry";
import {
  __resetI18nForTests,
  attachSystemLanguageListener,
  detectSystemLocale,
  EN_MESSAGES,
  formatContextListLocalized,
  formatLocalizedBytes,
  formatLocalizedDateTime,
  formatLocalizedNumber,
  formatLocalizedRelativeTime,
  getCommandCategoryLabel,
  getCommandContextLabel,
  getCommandDescription,
  getCommandKeywords,
  getCommandTitle,
  getCommandUnavailableReason,
  getLocalePreference,
  getResolvedLocale,
  hasTranslationKey,
  interpolateMessage,
  isLocalePreference,
  isResolvedLocale,
  NAMESPACED_MESSAGES,
  normalizeLocalePreference,
  refreshSystemLocale,
  resolveLocale,
  setLocalePreference,
  subscribeLocale,
  syncDocumentLang,
  t,
  tForLocale,
  toBcp47Locale,
  useI18n,
  useTranslation,
  ZH_CN_MESSAGES,
  type LocalePreference,
  type ResolvedLocale,
  type TranslationKey,
  type TranslationNamespace,
} from "./index";

const NAMESPACES: readonly TranslationNamespace[] = [
  "common",
  "core",
  "git",
  "commands",
  "settings",
];

function extractPlaceholders(value: string): string[] {
  const matches = new Set<string>();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) {
    matches.add(match[1]);
  }
  return [...matches].sort();
}

describe("i18n dictionary integrity & parity", () => {
  it("has 100% key parity between en and zh-CN across all 5 modular namespaces", () => {
    for (const ns of NAMESPACES) {
      const enKeys = Object.keys(NAMESPACED_MESSAGES.en[ns]).sort();
      const zhKeys = Object.keys(NAMESPACED_MESSAGES["zh-CN"][ns]).sort();

      expect(enKeys.length, `namespace "${ns}" should not be empty`).toBeGreaterThan(0);
      expect(zhKeys, `key parity mismatch in namespace "${ns}"`).toEqual(enKeys);
    }
  });

  it("has zero duplicate keys across modular namespaces", () => {
    const seen = new Map<string, TranslationNamespace>();
    for (const ns of NAMESPACES) {
      for (const key of Object.keys(NAMESPACED_MESSAGES.en[ns])) {
        expect(
          seen.has(key),
          `duplicate key "${key}" found in both "${seen.get(key)}" and "${ns}"`,
        ).toBe(false);
        seen.set(key, ns);
      }
    }
    expect(seen.size).toBe(Object.keys(EN_MESSAGES).length);
    expect(seen.size).toBe(Object.keys(ZH_CN_MESSAGES).length);
  });

  it("has 100% {placeholder} parameter parity between en and zh-CN for every key", () => {
    for (const key of Object.keys(EN_MESSAGES) as TranslationKey[]) {
      const enVal = EN_MESSAGES[key];
      const zhVal = ZH_CN_MESSAGES[key];

      expect(enVal, `empty placeholder "{}" in en.${key}`).not.toContain("{}");
      expect(zhVal, `empty placeholder "{}" in zh-CN.${key}`).not.toContain("{}");

      expect(
        extractPlaceholders(zhVal),
        `placeholder mismatch for key "${key}": en="${enVal}" vs zh-CN="${zhVal}"`,
      ).toEqual(extractPlaceholders(enVal));
    }
  });

  it("contains no empty or whitespace-only translation values in either locale", () => {
    for (const ns of NAMESPACES) {
      for (const [key, val] of Object.entries(NAMESPACED_MESSAGES.en[ns])) {
        expect(typeof val).toBe("string");
        expect(val.trim().length, `empty en value for "${key}"`).toBeGreaterThan(0);
      }
      for (const [key, val] of Object.entries(NAMESPACED_MESSAGES["zh-CN"][ns])) {
        expect(typeof val).toBe("string");
        expect(val.trim().length, `empty zh-CN value for "${key}"`).toBeGreaterThan(0);
      }
    }
  });

  it("covers all 9 Settings categories in both locales", () => {
    expect(SETTINGS_CATEGORY_REGISTRY.length).toBe(9);
    for (const category of SETTINGS_CATEGORY_REGISTRY) {
      const labelKey = `settings.category.${category.id}.label` as TranslationKey;
      const subtitleKey = `settings.category.${category.id}.subtitle` as TranslationKey;
      const descKey = `settings.category.${category.id}.description` as TranslationKey;

      expect(hasTranslationKey(labelKey)).toBe(true);
      expect(hasTranslationKey(subtitleKey)).toBe(true);
      expect(hasTranslationKey(descKey)).toBe(true);
      expect(tForLocale("en", labelKey).trim().length).toBeGreaterThan(0);
      expect(tForLocale("zh-CN", labelKey).trim().length).toBeGreaterThan(0);
    }
  });
});

describe("bilingual command palette & shortcut coverage", () => {
  it("covers all 59+ commands with title, description, unavailable reason, and bilingual zh-CN keywords", () => {
    expect(COMMAND_DEFINITIONS.length).toBeGreaterThanOrEqual(59);

    for (const def of COMMAND_DEFINITIONS) {
      const enTitle = getCommandTitle(def.id, "en");
      const zhTitle = getCommandTitle(def.id, "zh-CN");
      const enDesc = getCommandDescription(def.id, "en");
      const zhDesc = getCommandDescription(def.id, "zh-CN");
      const enKeywords = getCommandKeywords(def.id, "en");
      const zhKeywords = getCommandKeywords(def.id, "zh-CN");

      expect(enTitle, `missing en title for ${def.id}`).not.toContain("command.item.");
      expect(zhTitle, `missing zh-CN title for ${def.id}`).not.toContain("command.item.");
      expect(enDesc, `missing en description for ${def.id}`).not.toContain("command.item.");
      expect(zhDesc, `missing zh-CN description for ${def.id}`).not.toContain("command.item.");
      expect(enKeywords.length, `missing en keywords for ${def.id}`).toBeGreaterThan(0);
      expect(zhKeywords.length, `missing zh-CN keywords for ${def.id}`).toBeGreaterThan(0);

      // zh-CN keywords MUST contain BOTH Chinese terms and English aliases for bilingual search
      const zhCombined = zhKeywords.join(" ");
      expect(
        /[\u4e00-\u9fff]/.test(zhCombined),
        `zh-CN keywords for ${def.id} must include Chinese search terms: ${zhCombined}`,
      ).toBe(true);
      expect(
        /[a-zA-Z]{2,}/.test(zhCombined),
        `zh-CN keywords for ${def.id} must preserve English aliases: ${zhCombined}`,
      ).toBe(true);

      if (def.unavailableReason) {
        const enReason = getCommandUnavailableReason(def.id, "en");
        const zhReason = getCommandUnavailableReason(def.id, "zh-CN");
        expect(enReason, `missing en unavailable reason for ${def.id}`).toBeTruthy();
        expect(zhReason, `missing zh-CN unavailable reason for ${def.id}`).toBeTruthy();
      }
    }
  });

  it("covers all command categories and contexts in both locales", () => {
    const categories = Object.keys(COMMAND_CATEGORY_META) as CommandCategoryId[];
    expect(categories.length).toBe(7);
    for (const category of categories) {
      expect(getCommandCategoryLabel(category, "en")).not.toContain("command.category.");
      expect(getCommandCategoryLabel(category, "zh-CN")).not.toContain("command.category.");
    }

    const contexts = Object.keys(CONTEXT_LABELS) as CommandContextId[];
    expect(contexts.length).toBe(16);
    for (const ctx of contexts) {
      expect(getCommandContextLabel(ctx, "en")).not.toContain("command.context.");
      expect(getCommandContextLabel(ctx, "zh-CN")).not.toContain("command.context.");
    }

    expect(formatContextListLocalized(["localChanges", "commitMessage"], "en")).toBe(
      "Local Changes · Commit Message",
    );
    expect(formatContextListLocalized(["localChanges", "commitMessage"], "zh-CN")).toBe(
      "本地变更 · 提交信息",
    );
    expect(formatContextListLocalized([], "zh-CN")).toBe("全局");
  });
});

describe("locale detection, resolution, and Intl formatters", () => {
  it("validates and normalizes locale preferences", () => {
    expect(isLocalePreference("system")).toBe(true);
    expect(isLocalePreference("en")).toBe(true);
    expect(isLocalePreference("zh-CN")).toBe(true);
    expect(isLocalePreference("fr-FR")).toBe(false);
    expect(isLocalePreference(null)).toBe(false);

    expect(isResolvedLocale("en")).toBe(true);
    expect(isResolvedLocale("zh-CN")).toBe(true);
    expect(isResolvedLocale("system")).toBe(false);

    expect(normalizeLocalePreference("zh-CN")).toBe("zh-CN");
    expect(normalizeLocalePreference("en")).toBe("en");
    expect(normalizeLocalePreference("invalid")).toBe("system");
    expect(normalizeLocalePreference(42)).toBe("system");
  });

  it("resolves system and explicit locales across Chinese, English, empty, and invalid tags", () => {
    // Explicit overrides ignore navigator languages
    expect(resolveLocale("en", ["zh-CN"])).toBe("en");
    expect(resolveLocale("zh-CN", ["en-US"])).toBe("zh-CN");

    // All Chinese variants map to zh-CN
    for (const tag of [
      "zh",
      "zh-CN",
      "zh-Hans",
      "zh-Hans-CN",
      "zh-SG",
      "zh-TW",
      "zh-HK",
      "zh_CN",
      "ZH-HANS-SG",
    ]) {
      expect(resolveLocale("system", [tag]), `tag=${tag}`).toBe("zh-CN");
    }

    // English and unsupported fallbacks
    expect(resolveLocale("system", ["en-GB"])).toBe("en");
    expect(resolveLocale("system", ["en-US", "zh-CN"])).toBe("en");
    expect(resolveLocale("system", ["fr-FR", "zh-Hans-CN"])).toBe("zh-CN");
    expect(resolveLocale("system", ["ja-JP", "de-DE"])).toBe("en");
    expect(resolveLocale("system", [])).toBe("en");
    expect(resolveLocale("system", ["", "   ", "invalid!!!", "1234"])).toBe("en");

    // Invalid runtime preference safely falls back to system detection
    expect(resolveLocale("broken" as LocalePreference, ["zh-CN"])).toBe("zh-CN");
    expect(detectSystemLocale(["zh-TW"])).toBe("zh-CN");
    expect(toBcp47Locale("en")).toBe("en-US");
    expect(toBcp47Locale("zh-CN")).toBe("zh-CN");
  });

  it("formats dates, relative times, numbers, and byte sizes per locale", () => {
    const epochSec = 1_700_000_000; // 2023-11-14T22:13:20Z
    const epochMs = epochSec * 1000;

    // Both seconds and ms resolve to the exact same formatted date/time
    expect(formatLocalizedDateTime(epochSec, "en")).toBe(
      formatLocalizedDateTime(epochMs, "en"),
    );
    expect(formatLocalizedDateTime(epochSec, "zh-CN")).toBe(
      formatLocalizedDateTime(new Date(epochMs), "zh-CN"),
    );
    expect(formatLocalizedDateTime(0, "en")).toBe("");
    expect(formatLocalizedDateTime(Number.NaN, "en")).toBe("");
    expect(formatLocalizedDateTime(new Date("invalid"), "zh-CN")).toBe("");

    // Relative time
    const nowMs = epochMs;
    expect(formatLocalizedRelativeTime(epochSec - 15, "en", nowMs)).toBe("just now");
    expect(formatLocalizedRelativeTime(epochSec - 15, "zh-CN", nowMs)).toBe("刚刚");

    const fiveMinAgoEn = formatLocalizedRelativeTime(epochSec - 300, "en", nowMs);
    const fiveMinAgoZh = formatLocalizedRelativeTime(epochSec - 300, "zh-CN", nowMs);
    expect(fiveMinAgoEn).toContain("5");
    expect(fiveMinAgoZh).toContain("5");
    expect(fiveMinAgoZh).toContain("前");

    const threeHoursAgoZh = formatLocalizedRelativeTime(epochSec - 3 * 3600, "zh-CN", nowMs);
    expect(threeHoursAgoZh).toContain("3");

    const twoDaysAgoEn = formatLocalizedRelativeTime(epochSec - 2 * 86400, "en", nowMs);
    expect(twoDaysAgoEn).toContain("2");

    // Beyond 7 days falls back to formatted date
    const oldDate = formatLocalizedRelativeTime(epochSec - 30 * 86400, "zh-CN", nowMs);
    expect(oldDate).toMatch(/2023/);
    expect(formatLocalizedRelativeTime(0, "en", nowMs)).toBe("");

    // Numbers & bytes
    expect(formatLocalizedNumber(123456, "en")).toBe("123,456");
    expect(formatLocalizedNumber(123456, "zh-CN")).toBe("123,456");
    expect(formatLocalizedNumber(Number.NaN, "en")).toBe("");

    expect(formatLocalizedBytes(512, "en")).toBe("512 B");
    expect(formatLocalizedBytes(1536, "en")).toBe("1.5 KiB");
    expect(formatLocalizedBytes(1024 * 1024 * 2.5, "zh-CN")).toBe("2.50 MiB");
    expect(formatLocalizedBytes(-2048, "en")).toBe("-2.0 KiB");
    expect(formatLocalizedBytes(null, "en")).toBe("Unknown");
    expect(formatLocalizedBytes(undefined, "zh-CN")).toBe("未知");
  });
});

describe("interpolation, fallback, reactivity, and document.lang sync", () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  beforeEach(() => {
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "document", {
      value: originalDocument,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

  it("interpolates {param} safely including special $ characters and missing params", () => {
    expect(tForLocale("en", "changes.stagedCount", { count: 3 })).toBe("3 staged");
    expect(tForLocale("zh-CN", "changes.stagedCount", { count: 3 })).toBe("3 个已暂存");
    expect(
      tForLocale("en", "changes.summaryCounts", { staged: 2, unstaged: 5 }),
    ).toBe("2 staged · 5 unstaged");

    // Missing params are left intact instead of rendering "undefined"
    expect(tForLocale("en", "changes.stagedCount")).toBe("{count} staged");
    expect(tForLocale("en", "changes.stagedCount", {})).toBe("{count} staged");

    // Values containing regex replacement tokens ($&, $1, $$) are inserted verbatim
    expect(
      interpolateMessage("Path: {path}", { path: "src/$1/$&/$$/file.ts" }),
    ).toBe("Path: src/$1/$&/$$/file.ts");
  });

  it("gracefully falls back to key for unknown dynamic keys and ignores prototype keys", () => {
    expect(tForLocale("zh-CN", "nonexistent.dynamic.key" as TranslationKey)).toBe(
      "nonexistent.dynamic.key",
    );
    expect(tForLocale("en", "toString" as TranslationKey)).toBe("toString");
    expect(tForLocale("zh-CN", "constructor" as TranslationKey)).toBe("constructor");
    expect(tForLocale("toString" as ResolvedLocale, "common.save")).toBe("Save");
    expect(getCommandKeywords("unknown.dynamic.command" as CommandId, "en")).toEqual([]);
    expect(getCommandKeywords("unknown.dynamic.command" as CommandId, "zh-CN")).toEqual([]);
  });

  it("defaults to en in Node/SSR environments without window even when globalThis.navigator exists", () => {
    Object.defineProperty(globalThis, "window", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(detectSystemLocale()).toBe("en");
    expect(resolveLocale("system")).toBe("en");
    __resetI18nForTests({ preference: "system" });
    expect(getResolvedLocale()).toBe("en");
  });

  it("switches locales reactively, notifies subscribers, and syncs document.documentElement.lang", () => {
    const fakeRoot = { lang: "en" };
    Object.defineProperty(globalThis, "document", {
      value: { documentElement: fakeRoot },
      configurable: true,
      writable: true,
    });

    const listener = vi.fn();
    const unsubscribe = subscribeLocale(listener);

    expect(getLocalePreference()).toBe("en");
    expect(getResolvedLocale()).toBe("en");
    expect(t("common.save")).toBe("Save");

    // Switching to zh-CN updates state, DOM lang, and notifies once
    setLocalePreference("zh-CN");
    expect(getLocalePreference()).toBe("zh-CN");
    expect(getResolvedLocale()).toBe("zh-CN");
    expect(fakeRoot.lang).toBe("zh-CN");
    expect(t("common.save")).toBe("保存");
    expect(listener).toHaveBeenCalledTimes(1);

    // Setting identical preference does not redundantly notify
    setLocalePreference("zh-CN");
    expect(listener).toHaveBeenCalledTimes(1);

    // Switching to system resolves against provided navigator languages
    setLocalePreference("system", ["en-GB"]);
    expect(getLocalePreference()).toBe("system");
    expect(getResolvedLocale()).toBe("en");
    expect(fakeRoot.lang).toBe("en");
    expect(listener).toHaveBeenCalledTimes(2);

    // refreshSystemLocale updates when OS languages change in system mode
    refreshSystemLocale(["zh-Hans-CN"]);
    expect(getResolvedLocale()).toBe("zh-CN");
    expect(fakeRoot.lang).toBe("zh-CN");
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribe();
    setLocalePreference("en");
    expect(listener).toHaveBeenCalledTimes(3);
    expect(fakeRoot.lang).toBe("en");

    // Direct syncDocumentLang helper works with explicit mock document
    const otherDoc = { documentElement: { lang: "" } };
    syncDocumentLang("zh-CN", otherDoc as unknown as Document);
    expect(otherDoc.documentElement.lang).toBe("zh-CN");
  });

  it("supports StrictMode-safe system languagechange listener", () => {
    const handlers = new Map<string, Set<() => void>>();
    Object.defineProperty(globalThis, "window", {
      value: {
        addEventListener: (name: string, fn: () => void) => {
          const set = handlers.get(name) ?? new Set();
          set.add(fn);
          handlers.set(name, set);
        },
        removeEventListener: (name: string, fn: () => void) => {
          handlers.get(name)?.delete(fn);
        },
      },
      configurable: true,
      writable: true,
    });

    const release1 = attachSystemLanguageListener();
    const release2 = attachSystemLanguageListener();
    expect(handlers.get("languagechange")?.size).toBe(1);

    release1();
    // Still held by second mount
    expect(handlers.get("languagechange")?.size).toBe(1);

    release2();
    // Detached cleanly when last mount releases
    expect(handlers.get("languagechange")?.size).toBe(0);

    // An SSR call (window undefined) followed by a DOM call still attaches cleanly
    Object.defineProperty(globalThis, "window", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    const ssrRelease = attachSystemLanguageListener();
    Object.defineProperty(globalThis, "window", {
      value: {
        addEventListener: (name: string, fn: () => void) => {
          const set = handlers.get(name) ?? new Set();
          set.add(fn);
          handlers.set(name, set);
        },
        removeEventListener: (name: string, fn: () => void) => {
          handlers.get(name)?.delete(fn);
        },
      },
      configurable: true,
      writable: true,
    });
    const domRelease = attachSystemLanguageListener();
    expect(handlers.get("languagechange")?.size).toBe(1);
    ssrRelease();
    expect(handlers.get("languagechange")?.size).toBe(1);
    domRelease();
    expect(handlers.get("languagechange")?.size).toBe(0);
  });

  it("renders React components with useI18n and useTranslation across locale switches", () => {
    function SampleConsumer() {
      const { locale, preference, t: tr } = useI18n();
      const { t: trAlias } = useTranslation();
      return createElement(
        "div",
        null,
        `${preference}|${locale}|${tr("settings.title")}|${trAlias("changes.stagedCount", { count: 4 })}`,
      );
    }

    setLocalePreference("en");
    expect(renderToStaticMarkup(createElement(SampleConsumer))).toBe(
      "<div>en|en|Settings|4 staged</div>",
    );

    setLocalePreference("zh-CN");
    expect(renderToStaticMarkup(createElement(SampleConsumer))).toBe(
      "<div>zh-CN|zh-CN|设置|4 个已暂存</div>",
    );
  });
});
