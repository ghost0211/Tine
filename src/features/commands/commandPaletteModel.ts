import { COMMAND_DEFINITION_MAP } from "@/commands/commandDefinitions";
import type {
  CommandAvailability,
  CommandDefinition,
  CommandId,
} from "@/commands/commandTypes";
import {
  getCommandCategoryLabel,
  getCommandContextLabel,
  getCommandDescription,
  getCommandKeywords,
  getCommandTitle,
  getCommandUnavailableReason,
  getResolvedLocale,
  tForLocale,
  type ResolvedLocale,
} from "@/i18n";
import { isMacShortcutPlatform } from "@/lib/shortcutModel";
import { formatShortcut } from "@/lib/shortcutParser";

export interface CommandPaletteItem {
  definition: CommandDefinition;
  title: string;
  description: string;
  keywords: readonly string[];
  categoryLabel: string;
  contextLabels: readonly string[];
  englishTitle: string | null;
  englishDescription: string | null;
  englishCategoryLabel: string | null;
  englishContextLabels: readonly string[];
  effectiveShortcut: string | null;
  formattedShortcut: string | null;
  enabled: boolean;
  disabledReason: string | null;
  recentRank: number;
  index: number;
}

function mergeUniqueStrings(lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

export function buildCommandPaletteItems(input: {
  definitions: readonly CommandDefinition[];
  effectiveShortcuts: Readonly<Record<string, string | null>>;
  getAvailability: (id: CommandId) => CommandAvailability;
  recentCommandIds?: readonly CommandId[];
  mac?: boolean;
  locale?: ResolvedLocale;
}): CommandPaletteItem[] {
  const mac = input.mac ?? isMacShortcutPlatform();
  const locale = input.locale ?? getResolvedLocale();
  const includeEnglishAliases = locale !== "en";
  const recentIndex = new Map<CommandId, number>();
  (input.recentCommandIds ?? []).forEach((id, idx) => {
    if (!recentIndex.has(id)) recentIndex.set(id, idx);
  });

  const items: CommandPaletteItem[] = [];
  let index = 0;
  for (const def of input.definitions) {
    if (!def.showInPalette) continue;
    const effective = input.effectiveShortcuts[def.id] ?? null;
    const availability = input.getAvailability(def.id);
    const title = getCommandTitle(def.id, locale);
    const description = getCommandDescription(def.id, locale);
    const categoryLabel = getCommandCategoryLabel(def.category, locale);
    const contextLabels = def.contexts.map((ctx) =>
      getCommandContextLabel(ctx, locale),
    );
    const localizedKeywords = getCommandKeywords(def.id, locale);
    const keywords = includeEnglishAliases
      ? mergeUniqueStrings([localizedKeywords, getCommandKeywords(def.id, "en")])
      : localizedKeywords;
    const unavailableReason =
      getCommandUnavailableReason(def.id, locale) ??
      def.unavailableReason ??
      tForLocale(locale, "command.reason.unavailableInContext");

    items.push({
      definition: def,
      title,
      description,
      keywords,
      categoryLabel,
      contextLabels,
      englishTitle: includeEnglishAliases ? getCommandTitle(def.id, "en") : null,
      englishDescription: includeEnglishAliases
        ? getCommandDescription(def.id, "en")
        : null,
      englishCategoryLabel: includeEnglishAliases
        ? getCommandCategoryLabel(def.category, "en")
        : null,
      englishContextLabels: includeEnglishAliases
        ? def.contexts.map((ctx) => getCommandContextLabel(ctx, "en"))
        : [],
      effectiveShortcut: effective,
      formattedShortcut: formatShortcut(effective, mac),
      enabled: availability.enabled,
      disabledReason: availability.enabled
        ? null
        : (availability.reason ?? unavailableReason),
      recentRank: recentIndex.get(def.id) ?? -1,
      index: index++,
    });
  }
  return items;
}

/**
 * Compute fuzzy subsequence score against a normalized target string.
 * Rewards consecutive matches and word-boundary matches; returns `null` if not a subsequence.
 */
export function fuzzySubsequenceScore(query: string, target: string): number | null {
  if (!query) return 0;
  if (query.length > target.length) return null;

  let qIdx = 0;
  let score = 0;
  let consecutive = 0;
  let lastMatch = -2;

  for (let tIdx = 0; tIdx < target.length && qIdx < query.length; tIdx += 1) {
    if (target[tIdx] === query[qIdx]) {
      if (tIdx === lastMatch + 1) {
        consecutive += 1;
        score += 12 + consecutive * 4;
      } else {
        consecutive = 0;
        score += 4;
      }
      if (
        tIdx === 0 ||
        target[tIdx - 1] === " " ||
        target[tIdx - 1] === "-" ||
        target[tIdx - 1] === "/" ||
        target[tIdx - 1] === "."
      ) {
        score += 10;
      }
      lastMatch = tIdx;
      qIdx += 1;
    }
  }

  if (qIdx < query.length) return null;
  // Prefer shorter/tighter matches when fuzzy scores tie.
  return Math.max(1, score - Math.floor((target.length - query.length) * 0.25));
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function hasWordPrefix(text: string, query: string): boolean {
  // CJK scripts do not delimit words with spaces; avoid letting accidental
  // CJK-ASCII spacing (e.g. "打开 Git 设置") outrank tighter matches ("打开设置").
  if (CJK_RE.test(query)) return false;
  const words = text.split(/[\s/\-_.…]+/).filter(Boolean);
  return words.some((word) => word.startsWith(query));
}

function normalizeShortcutSearchText(raw: string | null): string {
  if (!raw) return "";
  return raw.toLowerCase().replace(/\s+/g, "");
}

/**
 * Score a command palette entry against a search query.
 * Supports localized matching alongside bilingual English aliases in non-EN locales.
 * Ranking priority:
 * 1. Exact title match (tier 6)
 * 2. Title prefix match (tier 5)
 * 3. Title word-prefix match (tier 4)
 * 4. Title substring match (tier 3)
 * 5. Title fuzzy subsequence match (tier 2)
 * 6. Keywords / aliases / category / contexts / ID / description / bound shortcut match (tier 1)
 */
export function scoreCommandPaletteItem(
  item: CommandPaletteItem,
  query: string,
): number | null {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return 0;

  const title = item.title.toLowerCase();
  if (title === normalized) return Number.MAX_SAFE_INTEGER;
  const aliasTitle = item.englishTitle?.toLowerCase() ?? "";
  if (aliasTitle && aliasTitle === normalized) return Number.MAX_SAFE_INTEGER - 1;

  const category = item.categoryLabel.toLowerCase();
  const aliasCategory = item.englishCategoryLabel?.toLowerCase() ?? "";
  const contexts = item.contextLabels.map((ctx) => ctx.toLowerCase());
  const aliasContexts = item.englishContextLabels.map((ctx) => ctx.toLowerCase());
  const id = item.definition.id.toLowerCase();
  const description = item.description.toLowerCase();
  const aliasDescription = item.englishDescription?.toLowerCase() ?? "";
  const keywords = item.keywords.map((kw) => kw.toLowerCase());
  const shortcutFormatted = normalizeShortcutSearchText(item.formattedShortcut);
  const shortcutCanonical = normalizeShortcutSearchText(item.effectiveShortcut);
  const compactQuery = normalized.replace(/\s+/g, "");

  // Direct shortcut match (e.g., "ctrl+r", "f5", "⌘k", "mod+shift+p")
  const exactShortcut =
    Boolean(compactQuery) &&
    ((shortcutFormatted !== "" && shortcutFormatted === compactQuery) ||
      (shortcutCanonical !== "" && shortcutCanonical === compactQuery));
  const partialShortcut =
    Boolean(compactQuery) &&
    ((shortcutFormatted !== "" && shortcutFormatted.includes(compactQuery)) ||
      (shortcutCanonical !== "" && shortcutCanonical.includes(compactQuery)));

  const tokens = normalized.split(/\s+/).filter(Boolean);

  if (tokens.length === 1) {
    const token = tokens[0];
    if (title.startsWith(token)) return 5000 + Math.max(0, 100 - title.length);
    if (aliasTitle && aliasTitle.startsWith(token)) {
      return 4800 + Math.max(0, 100 - aliasTitle.length);
    }
    if (hasWordPrefix(title, token)) {
      return 4000 + Math.max(0, 100 - title.indexOf(token));
    }
    if (aliasTitle && hasWordPrefix(aliasTitle, token)) {
      return 3800 + Math.max(0, 100 - aliasTitle.indexOf(token));
    }
    const titleIdx = title.indexOf(token);
    if (titleIdx >= 0) {
      return (
        3000 +
        Math.max(
          0,
          CJK_RE.test(token)
            ? 500 - title.length * 4 - titleIdx
            : 100 - titleIdx,
        )
      );
    }
    const aliasTitleIdx = aliasTitle ? aliasTitle.indexOf(token) : -1;
    if (aliasTitleIdx >= 0) {
      return 2800 + Math.max(0, 100 - aliasTitleIdx);
    }
    const fuzzy = fuzzySubsequenceScore(token, title);
    if (fuzzy !== null) {
      return 2000 + fuzzy;
    }
    const aliasFuzzy = aliasTitle
      ? fuzzySubsequenceScore(token, aliasTitle)
      : null;
    if (aliasFuzzy !== null) {
      return 1950 + aliasFuzzy;
    }
    if (exactShortcut) return 1900;
    if (keywords.some((kw) => kw === token)) return 1700;
    if (keywords.some((kw) => kw.startsWith(token))) return 1550;
    if (category.startsWith(token)) return 1450;
    if (aliasCategory && aliasCategory.startsWith(token)) return 1420;
    if (contexts.some((ctx) => ctx.startsWith(token))) return 1400;
    if (aliasContexts.some((ctx) => ctx.startsWith(token))) return 1380;
    if (id === token || id.includes(token)) return 1350;
    if (partialShortcut) return 1300;
    if (keywords.some((kw) => kw.includes(token))) return 1200;
    if (category.includes(token)) return 1150;
    if (aliasCategory && aliasCategory.includes(token)) return 1130;
    if (contexts.some((ctx) => ctx.includes(token))) return 1100;
    if (aliasContexts.some((ctx) => ctx.includes(token))) return 1080;
    if (description.includes(token)) return 1050;
    if (aliasDescription && aliasDescription.includes(token)) return 1020;
    return null;
  }

  // Multi-word query: every token must match at least one searchable field.
  const fullCategoryAndTitle = `${category} ${title}`;
  const fullAliasCategoryAndTitle =
    aliasCategory && aliasTitle ? `${aliasCategory} ${aliasTitle}` : "";
  let totalScore = 0;
  let allInTitle = true;

  for (const token of tokens) {
    if (hasWordPrefix(title, token)) {
      totalScore += 420;
    } else if (title.includes(token)) {
      totalScore += 320;
    } else if (aliasTitle && hasWordPrefix(aliasTitle, token)) {
      totalScore += 390;
    } else if (aliasTitle && aliasTitle.includes(token)) {
      totalScore += 300;
    } else {
      allInTitle = false;
      if (keywords.some((kw) => kw === token || kw.startsWith(token))) {
        totalScore += 210;
      } else if (
        category.includes(token) ||
        (aliasCategory && aliasCategory.includes(token))
      ) {
        totalScore += 190;
      } else if (
        contexts.some((ctx) => ctx.includes(token)) ||
        aliasContexts.some((ctx) => ctx.includes(token))
      ) {
        totalScore += 185;
      } else if (
        (shortcutFormatted && shortcutFormatted.includes(token)) ||
        (shortcutCanonical && shortcutCanonical.includes(token))
      ) {
        totalScore += 180;
      } else if (keywords.some((kw) => kw.includes(token))) {
        totalScore += 150;
      } else if (id.includes(token)) {
        totalScore += 140;
      } else if (
        description.includes(token) ||
        (aliasDescription && aliasDescription.includes(token))
      ) {
        totalScore += 110;
      } else {
        const fuzzy = fuzzySubsequenceScore(token, title);
        if (fuzzy !== null) {
          totalScore += 90 + Math.min(40, fuzzy);
        } else {
          const aliasFuzzy = aliasTitle
            ? fuzzySubsequenceScore(token, aliasTitle)
            : null;
          if (aliasFuzzy !== null) {
            totalScore += 85 + Math.min(40, aliasFuzzy);
          } else {
            return null;
          }
        }
      }
    }
  }

  if (title.startsWith(normalized)) return 5200 + totalScore;
  if (aliasTitle && aliasTitle.startsWith(normalized)) return 5000 + totalScore;
  if (title.includes(normalized)) return 3600 + totalScore;
  if (aliasTitle && aliasTitle.includes(normalized)) return 3400 + totalScore;
  if (fullCategoryAndTitle.includes(normalized)) return 3100 + totalScore;
  if (
    fullAliasCategoryAndTitle &&
    fullAliasCategoryAndTitle.includes(normalized)
  ) {
    return 2950 + totalScore;
  }
  if (allInTitle) return 2600 + totalScore;
  return 1000 + totalScore;
}

export function filterAndSortCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
): CommandPaletteItem[] {
  const trimmed = query.trim();

  if (!trimmed) {
    return [...items].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const aRecent = a.recentRank >= 0;
      const bRecent = b.recentRank >= 0;
      if (a.enabled && b.enabled && aRecent !== bRecent) {
        return aRecent ? -1 : 1;
      }
      if (aRecent && bRecent && a.recentRank !== b.recentRank) {
        return a.recentRank - b.recentRank;
      }
      return a.index - b.index;
    });
  }

  const scored: Array<{ item: CommandPaletteItem; score: number }> = [];
  for (const item of items) {
    const score = scoreCommandPaletteItem(item, trimmed);
    if (score !== null) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.item.enabled !== b.item.enabled) return a.item.enabled ? -1 : 1;
    const aRecent = a.item.recentRank >= 0;
    const bRecent = b.item.recentRank >= 0;
    if (aRecent !== bRecent) return aRecent ? -1 : 1;
    if (aRecent && bRecent && a.item.recentRank !== b.item.recentRank) {
      return a.item.recentRank - b.item.recentRank;
    }
    return a.item.index - b.item.index;
  });

  return scored.map((entry) => entry.item);
}

export function initialPaletteIndex(items: readonly CommandPaletteItem[]): number {
  // A disabled "Stage" must never silently select "Unstage" (or vice versa).
  // Empty searches already sort available commands first.
  return items.length ? 0 : -1;
}

export function nextPaletteIndex(
  current: number,
  delta: number,
  length: number,
): number {
  if (length <= 0) return 0;
  return (current + delta + length) % length;
}

export function pagePaletteIndex(
  current: number,
  delta: number,
  pageSize: number,
  length: number,
): number {
  if (length <= 0) return 0;
  const target = current + delta * Math.max(1, pageSize);
  return Math.max(0, Math.min(length - 1, target));
}

/**
 * Determine whether closing the Command Palette should restore focus back to the
 * element that held focus before the palette opened.
 * - Cancelling (Escape/backdrop) always attempts to restore focus safely (`preventScroll`).
 * - Executing a command that opens a dialog, focuses a target, or switches views/tabs
 *   must NOT yank focus back to the old element.
 */
export function shouldRestoreFocusAfterPalette(
  commandId: CommandId | null,
  executed: boolean,
): boolean {
  if (!executed || !commandId) return true;
  const def = COMMAND_DEFINITION_MAP.get(commandId);
  if (!def) return false;
  return !def.managesFocus;
}
