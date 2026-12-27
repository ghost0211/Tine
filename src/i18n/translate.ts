import { EN_MESSAGES, MESSAGES_BY_LOCALE } from "./locales";
import type {
  ResolvedLocale,
  TranslationKey,
  TranslationParams,
} from "./types";

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

/**
 * Safely interpolate `{param}` placeholders without interpreting `$` replacement
 * tokens in user-provided values (such as commit messages, branch names, or paths).
 */
export function interpolateMessage(
  template: string,
  params?: TranslationParams,
): string {
  if (!params) return template;
  return template.replace(PLACEHOLDER_RE, (fullMatch, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) {
      return fullMatch;
    }
    const value = params[name];
    return value === undefined ? fullMatch : String(value);
  });
}

/**
 * Look up a translation key for an explicit locale, gracefully falling back to
 * English (and finally to the key string itself) if a dynamic key is ever missing.
 */
export function tForLocale(
  locale: ResolvedLocale,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const dict = Object.prototype.hasOwnProperty.call(MESSAGES_BY_LOCALE, locale)
    ? MESSAGES_BY_LOCALE[locale]
    : EN_MESSAGES;
  let template: string | undefined;

  if (Object.prototype.hasOwnProperty.call(dict, key)) {
    template = dict[key];
  }
  if (!template && Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)) {
    template = EN_MESSAGES[key];
  }
  if (!template) {
    return String(key);
  }

  return interpolateMessage(template, params);
}

/**
 * Check whether a runtime string corresponds to an existing translation key.
 */
export function hasTranslationKey(key: string): key is TranslationKey {
  return Object.prototype.hasOwnProperty.call(EN_MESSAGES, key);
}
