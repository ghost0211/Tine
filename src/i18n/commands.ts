import type {
  CommandCategoryId,
  CommandContextId,
  CommandId,
} from "@/commands/commandTypes";
import { hasTranslationKey, tForLocale } from "./translate";
import type { ResolvedLocale, TranslationKey } from "./types";

/**
 * Resolve the localized display title for a command ID.
 */
export function getCommandTitleForLocale(
  id: CommandId,
  locale: ResolvedLocale,
): string {
  const key = `command.item.${id}.title` as TranslationKey;
  return tForLocale(locale, key);
}

/**
 * Resolve the localized description for a command ID.
 */
export function getCommandDescriptionForLocale(
  id: CommandId,
  locale: ResolvedLocale,
): string {
  const key = `command.item.${id}.description` as TranslationKey;
  return tForLocale(locale, key);
}

/**
 * Resolve the localized search keywords for a command ID.
 * In `zh-CN`, keywords include both Chinese terms and English aliases so users
 * can search commands seamlessly in either English or Chinese.
 */
export function getCommandKeywordsForLocale(
  id: CommandId,
  locale: ResolvedLocale,
): string[] {
  const key = `command.item.${id}.keywords`;
  if (!hasTranslationKey(key)) return [];
  const raw = tForLocale(locale, key);
  const seen = new Set<string>();
  const result: string[] = [];

  for (const part of raw.split(/[,，]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const dedupeKey = trimmed.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(trimmed);
  }
  return result;
}

/**
 * Resolve the localized default unavailable reason for a command ID, if defined.
 */
export function getCommandUnavailableReasonForLocale(
  id: CommandId,
  locale: ResolvedLocale,
): string | undefined {
  const key = `command.item.${id}.unavailable`;
  if (!hasTranslationKey(key)) return undefined;
  return tForLocale(locale, key);
}

/**
 * Resolve the localized label for a Command Palette / Shortcuts category.
 */
export function getCommandCategoryLabelForLocale(
  category: CommandCategoryId,
  locale: ResolvedLocale,
): string {
  const key = `command.category.${category}` as TranslationKey;
  return tForLocale(locale, key);
}

/**
 * Resolve the localized label for a shortcut context ID.
 */
export function getCommandContextLabelForLocale(
  context: CommandContextId,
  locale: ResolvedLocale,
): string {
  const key = `command.context.${context}` as TranslationKey;
  return tForLocale(locale, key);
}

/**
 * Format a list of command contexts into a localized dot-separated label.
 */
export function formatLocalizedContextList(
  contexts: readonly CommandContextId[],
  locale: ResolvedLocale,
): string {
  if (contexts.length === 0) {
    return getCommandContextLabelForLocale("global", locale);
  }
  return contexts
    .map((ctx) => getCommandContextLabelForLocale(ctx, locale))
    .join(" · ");
}
