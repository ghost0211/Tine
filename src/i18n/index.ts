import { useCallback, useMemo, useSyncExternalStore } from "react";
import type {
  CommandCategoryId,
  CommandContextId,
  CommandId,
} from "@/commands/commandTypes";
import {
  formatLocalizedContextList,
  getCommandCategoryLabelForLocale,
  getCommandContextLabelForLocale,
  getCommandDescriptionForLocale,
  getCommandKeywordsForLocale,
  getCommandTitleForLocale,
  getCommandUnavailableReasonForLocale,
} from "./commands";
import { normalizeLocalePreference, resolveLocale } from "./locale";
import { tForLocale } from "./translate";
import type {
  I18nHookValue,
  LocalePreference,
  ResolvedLocale,
  TranslateFn,
  TranslationKey,
  TranslationParams,
} from "./types";

interface LocaleSnapshot {
  readonly preference: LocalePreference;
  readonly locale: ResolvedLocale;
}

const listeners = new Set<() => void>();
let navigatorLanguagesOverride: readonly string[] | undefined;
let systemLanguageListenerRefs = 0;
let detachSystemLanguageListener: (() => void) | null = null;

function computeResolved(
  preference: LocalePreference,
  navigatorLanguages?: readonly string[],
): ResolvedLocale {
  return resolveLocale(
    preference,
    navigatorLanguages !== undefined
      ? navigatorLanguages
      : navigatorLanguagesOverride,
  );
}

let currentSnapshot: LocaleSnapshot = {
  preference: "system",
  locale: computeResolved("system"),
};

/**
 * Synchronize `<html lang="...">` with the active resolved locale whenever a DOM is available.
 */
export function syncDocumentLang(
  locale: ResolvedLocale = currentSnapshot.locale,
  doc: Pick<Document, "documentElement"> | undefined = typeof document !==
  "undefined"
    ? document
    : undefined,
): void {
  if (!doc?.documentElement) return;
  if (doc.documentElement.lang !== locale) {
    doc.documentElement.lang = locale;
  }
}

// Keep <html lang> in sync immediately on boot when running in a browser / WebView.
syncDocumentLang(currentSnapshot.locale);

function emitLocaleChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getLocaleSnapshot(): LocaleSnapshot {
  return currentSnapshot;
}

/**
 * Subscribe to locale or locale-preference changes.
 * Compatible with React `useSyncExternalStore`.
 */
export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Return the active user locale preference (`"system" | "en" | "zh-CN"`).
 */
export function getLocalePreference(): LocalePreference {
  return currentSnapshot.preference;
}

/**
 * Return the active resolved locale (`"en" | "zh-CN"`).
 */
export function getResolvedLocale(): ResolvedLocale {
  return currentSnapshot.locale;
}

/**
 * Update the active locale preference, synchronize `document.documentElement.lang`,
 * and notify all React subscribers when the preference or resolved locale changes.
 */
export function setLocalePreference(
  preference: LocalePreference,
  navigatorLanguages?: readonly string[],
): ResolvedLocale {
  const normalized = normalizeLocalePreference(preference);
  const nextLocale = computeResolved(normalized, navigatorLanguages);

  if (
    currentSnapshot.preference === normalized &&
    currentSnapshot.locale === nextLocale
  ) {
    syncDocumentLang(nextLocale);
    return nextLocale;
  }

  currentSnapshot = {
    preference: normalized,
    locale: nextLocale,
  };
  syncDocumentLang(nextLocale);
  emitLocaleChange();
  return nextLocale;
}

/**
 * Re-evaluate the resolved locale against OS/browser languages when in `"system"` mode.
 */
export function refreshSystemLocale(
  navigatorLanguages?: readonly string[],
): ResolvedLocale {
  if (currentSnapshot.preference !== "system") {
    return currentSnapshot.locale;
  }
  const nextLocale = computeResolved("system", navigatorLanguages);
  if (currentSnapshot.locale === nextLocale) {
    syncDocumentLang(nextLocale);
    return nextLocale;
  }
  currentSnapshot = {
    preference: "system",
    locale: nextLocale,
  };
  syncDocumentLang(nextLocale);
  emitLocaleChange();
  return nextLocale;
}

/**
 * StrictMode-safe ref-counted listener for OS/WebView `languagechange` events.
 * Automatically updates the active locale when `preference === "system"`.
 */
export function attachSystemLanguageListener(): () => void {
  systemLanguageListenerRefs += 1;
  if (
    !detachSystemLanguageListener &&
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    const onLanguageChange = () => {
      refreshSystemLocale();
    };
    window.addEventListener("languagechange", onLanguageChange);
    detachSystemLanguageListener = () => {
      window.removeEventListener("languagechange", onLanguageChange);
    };
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    systemLanguageListenerRefs = Math.max(0, systemLanguageListenerRefs - 1);
    if (systemLanguageListenerRefs === 0 && detachSystemLanguageListener) {
      detachSystemLanguageListener();
      detachSystemLanguageListener = null;
    }
  };
}

/**
 * Translate a key using the current active locale.
 * Safe to call outside React components (e.g. stores, utilities, error formatters).
 */
export function t(key: TranslationKey, params?: TranslationParams): string {
  return tForLocale(currentSnapshot.locale, key, params);
}

/**
 * Reactive React hook returning `{ locale, preference, setPreference, t }`.
 * Components automatically re-render when the active language changes.
 */
export function useI18n(): I18nHookValue {
  const snapshot = useSyncExternalStore(
    subscribeLocale,
    getLocaleSnapshot,
    getLocaleSnapshot,
  );

  const boundT = useCallback<TranslateFn>(
    (key, params) => tForLocale(snapshot.locale, key, params),
    [snapshot.locale],
  );

  return useMemo(
    () => ({
      locale: snapshot.locale,
      preference: snapshot.preference,
      setPreference: setLocalePreference,
      t: boundT,
    }),
    [snapshot.locale, snapshot.preference, boundT],
  );
}

/**
 * Convenience alias for `useI18n()`.
 */
export function useTranslation(): I18nHookValue {
  return useI18n();
}

// Convenience wrappers bound to current resolved locale when locale is omitted
export function getCommandTitle(
  id: CommandId,
  locale: ResolvedLocale = currentSnapshot.locale,
): string {
  return getCommandTitleForLocale(id, locale);
}

export function getCommandDescription(
  id: CommandId,
  locale: ResolvedLocale = currentSnapshot.locale,
): string {
  return getCommandDescriptionForLocale(id, locale);
}

export function getCommandKeywords(
  id: CommandId,
  locale: ResolvedLocale = currentSnapshot.locale,
): string[] {
  return getCommandKeywordsForLocale(id, locale);
}

export function getCommandUnavailableReason(
  id: CommandId,
  locale: ResolvedLocale = currentSnapshot.locale,
): string | undefined {
  return getCommandUnavailableReasonForLocale(id, locale);
}

export function getCommandCategoryLabel(
  category: CommandCategoryId,
  locale: ResolvedLocale = currentSnapshot.locale,
): string {
  return getCommandCategoryLabelForLocale(category, locale);
}

export function getCommandContextLabel(
  context: CommandContextId,
  locale: ResolvedLocale = currentSnapshot.locale,
): string {
  return getCommandContextLabelForLocale(context, locale);
}

export function formatContextListLocalized(
  contexts: readonly CommandContextId[],
  locale: ResolvedLocale = currentSnapshot.locale,
): string {
  return formatLocalizedContextList(contexts, locale);
}

/**
 * Reset internal i18n module state between unit tests.
 */
export function __resetI18nForTests(options?: {
  preference?: LocalePreference;
  navigatorLanguages?: readonly string[];
}): void {
  navigatorLanguagesOverride = options?.navigatorLanguages;
  const preference = normalizeLocalePreference(options?.preference ?? "system");
  const locale = computeResolved(preference, options?.navigatorLanguages);
  currentSnapshot = { preference, locale };
  listeners.clear();
  if (detachSystemLanguageListener) {
    detachSystemLanguageListener();
    detachSystemLanguageListener = null;
  }
  systemLanguageListenerRefs = 0;
  syncDocumentLang(locale);
}

export { tForLocale, interpolateMessage, hasTranslationKey } from "./translate";
export {
  detectSystemLocale,
  formatLocalizedBytes,
  formatLocalizedDate,
  formatLocalizedDateTime,
  formatLocalizedNumber,
  formatLocalizedRelativeTime,
  formatLocalizedTime,
  isLocalePreference,
  isResolvedLocale,
  normalizeLocalePreference,
  resolveLocale,
  toBcp47Locale,
} from "./locale";
export {
  formatLocalizedContextList,
  getCommandCategoryLabelForLocale,
  getCommandContextLabelForLocale,
  getCommandDescriptionForLocale,
  getCommandKeywordsForLocale,
  getCommandTitleForLocale,
  getCommandUnavailableReasonForLocale,
} from "./commands";
export {
  EN_MESSAGES,
  MESSAGES_BY_LOCALE,
  NAMESPACED_MESSAGES,
  ZH_CN_MESSAGES,
} from "./locales";
export type {
  CommandsTranslationKey,
  CommonTranslationKey,
  CoreTranslationKey,
  GitTranslationKey,
  I18nHookValue,
  LocalePreference,
  ResolvedLocale,
  SettingsTranslationKey,
  TranslateFn,
  TranslationDictionary,
  TranslationKey,
  TranslationNamespace,
  TranslationParams,
} from "./types";
