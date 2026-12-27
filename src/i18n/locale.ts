import type { LocalePreference, ResolvedLocale } from "./types";

const MILLISECOND_EPOCH_THRESHOLD = 1e11;

const DEFAULT_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
};

const DEFAULT_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
};

const DEFAULT_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
};

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === "system" || value === "en" || value === "zh-CN";
}

export function isResolvedLocale(value: unknown): value is ResolvedLocale {
  return value === "en" || value === "zh-CN";
}

export function normalizeLocalePreference(value: unknown): LocalePreference {
  return isLocalePreference(value) ? value : "system";
}

function readNavigatorLanguages(): readonly string[] {
  if (typeof window === "undefined" || !window.navigator) return [];
  const nav = window.navigator;
  if (Array.isArray(nav.languages) && nav.languages.length > 0) {
    return nav.languages;
  }
  return typeof nav.language === "string" && nav.language
    ? [nav.language]
    : [];
}

/**
 * Detect the best supported Tine locale from an ordered BCP-47 language preference list.
 * Maps `zh`, `zh-CN`, `zh-Hans`, `zh-Hans-CN`, `zh-SG`, `zh-TW`, `zh-HK`, etc. -> `"zh-CN"`.
 * Respects preference order so `["en-US", "zh-CN"]` resolves to `"en"`, while
 * `["fr-FR", "zh-Hans-CN"]` resolves to `"zh-CN"`. Falls back to `"en"`.
 */
export function detectSystemLocale(
  navigatorLanguages?: readonly string[],
): ResolvedLocale {
  const candidates =
    navigatorLanguages !== undefined
      ? navigatorLanguages
      : readNavigatorLanguages();

  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim().replace(/_/g, "-").toLowerCase();
    if (!tag || !/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/.test(tag)) continue;

    if (tag === "zh" || tag.startsWith("zh-")) {
      return "zh-CN";
    }
    if (tag === "en" || tag.startsWith("en-")) {
      return "en";
    }
  }

  return "en";
}

/**
 * Resolve a user `LocalePreference` (`"system" | "en" | "zh-CN"`) into a concrete
 * `ResolvedLocale` (`"en" | "zh-CN"`).
 */
export function resolveLocale(
  preference: LocalePreference,
  navigatorLanguages?: readonly string[],
): ResolvedLocale {
  if (preference === "en") return "en";
  if (preference === "zh-CN") return "zh-CN";
  return detectSystemLocale(navigatorLanguages);
}

/**
 * Map a `ResolvedLocale` to a canonical BCP-47 locale tag suitable for `Intl.*`.
 */
export function toBcp47Locale(locale: ResolvedLocale): string {
  return locale === "zh-CN" ? "zh-CN" : "en-US";
}

function toDate(input: number | Date): Date | null {
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? null : input;
  }
  if (!Number.isFinite(input) || input === 0) {
    return null;
  }
  const ms =
    Math.abs(input) >= MILLISECOND_EPOCH_THRESHOLD ? input : input * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Format a `Date`, epoch seconds, or epoch milliseconds into a locale-aware date/time string.
 * Numeric inputs below 1e11 are treated as Unix epoch seconds (e.g. Git commit timestamps);
 * inputs >= 1e11 are treated as epoch milliseconds (e.g. `Date.now()`, log timestamps).
 */
export function formatLocalizedDateTime(
  input: number | Date,
  locale: ResolvedLocale,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = toDate(input);
  if (!date) return "";
  try {
    return new Intl.DateTimeFormat(
      toBcp47Locale(locale),
      options ?? DEFAULT_DATE_TIME_OPTIONS,
    ).format(date);
  } catch {
    return date.toISOString();
  }
}

export function formatLocalizedDate(
  input: number | Date,
  locale: ResolvedLocale,
  options?: Intl.DateTimeFormatOptions,
): string {
  return formatLocalizedDateTime(input, locale, options ?? DEFAULT_DATE_OPTIONS);
}

export function formatLocalizedTime(
  input: number | Date,
  locale: ResolvedLocale,
  options?: Intl.DateTimeFormatOptions,
): string {
  return formatLocalizedDateTime(input, locale, options ?? DEFAULT_TIME_OPTIONS);
}

/**
 * Format a `Date`, epoch seconds, or epoch milliseconds as a compact localized relative time
 * (e.g. `"just now"` / `"刚刚"`, `"5 min. ago"` / `"5分钟前"`), falling back to a localized
 * short date beyond 7 days.
 */
export function formatLocalizedRelativeTime(
  input: number | Date,
  locale: ResolvedLocale,
  nowMs: number = Date.now(),
): string {
  const date = toDate(input);
  if (!date || !Number.isFinite(nowMs)) return "";

  const diffSec = Math.round((nowMs - date.getTime()) / 1000);
  const absSec = Math.abs(diffSec);

  if (absSec < 60) {
    return locale === "zh-CN" ? "刚刚" : "just now";
  }

  if (absSec < 86400 * 7) {
    const sign = diffSec >= 0 ? -1 : 1;
    let value: number;
    let unit: Intl.RelativeTimeFormatUnit;

    if (absSec < 3600) {
      value = sign * Math.floor(absSec / 60);
      unit = "minute";
    } else if (absSec < 86400) {
      value = sign * Math.floor(absSec / 3600);
      unit = "hour";
    } else {
      value = sign * Math.floor(absSec / 86400);
      unit = "day";
    }

    try {
      const rtf = new Intl.RelativeTimeFormat(toBcp47Locale(locale), {
        numeric: "always",
        style: "short",
      });
      return rtf.format(value, unit);
    } catch {
      const absVal = Math.abs(value);
      if (locale === "zh-CN") {
        const suffix = sign < 0 ? "前" : "后";
        const zhUnit =
          unit === "minute" ? "分钟" : unit === "hour" ? "小时" : "天";
        return `${absVal}${zhUnit}${suffix}`;
      }
      const enUnit = unit === "minute" ? "m" : unit === "hour" ? "h" : "d";
      return sign < 0 ? `${absVal}${enUnit} ago` : `in ${absVal}${enUnit}`;
    }
  }

  return formatLocalizedDate(date, locale);
}

/**
 * Format a numeric value using locale-aware grouping and decimal separators.
 */
export function formatLocalizedNumber(
  value: number,
  locale: ResolvedLocale,
  options?: Intl.NumberFormatOptions,
): string {
  if (!Number.isFinite(value)) return "";
  try {
    return new Intl.NumberFormat(toBcp47Locale(locale), options).format(value);
  } catch {
    return String(value);
  }
}

/**
 * Format a byte count using IEC binary units (`B`, `KiB`, `MiB`, `GiB`, `TiB`)
 * with locale-aware number formatting.
 */
export function formatLocalizedBytes(
  bytes: number | null | undefined,
  locale: ResolvedLocale,
): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return locale === "zh-CN" ? "未知" : "Unknown";
  }

  const sign = bytes < 0 ? "-" : "";
  const abs = Math.abs(bytes);

  if (abs < 1024) {
    return `${sign}${formatLocalizedNumber(Math.round(abs), locale)} B`;
  }
  if (abs < 1024 * 1024) {
    return `${sign}${formatLocalizedNumber(abs / 1024, locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} KiB`;
  }
  if (abs < 1024 * 1024 * 1024) {
    return `${sign}${formatLocalizedNumber(abs / (1024 * 1024), locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} MiB`;
  }
  if (abs < 1024 * 1024 * 1024 * 1024) {
    return `${sign}${formatLocalizedNumber(abs / (1024 * 1024 * 1024), locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} GiB`;
  }
  return `${sign}${formatLocalizedNumber(abs / (1024 * 1024 * 1024 * 1024), locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} TiB`;
}
