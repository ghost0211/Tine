import {
  detectAllBindingConflicts,
  formatContextList,
} from "@/commands/commandContext";
import { COMMAND_CATEGORY_META } from "@/commands/commandDefinitions";
import type { CommandDefinition, CommandId } from "@/commands/commandTypes";
import { isMacShortcutPlatform } from "@/lib/shortcutModel";
import { formatShortcut } from "@/lib/shortcutParser";

export type ShortcutFilterMode = "all" | "customized" | "unbound" | "conflicts";

export interface ShortcutRowViewModel {
  definition: CommandDefinition;
  categoryLabel: string;
  contextLabel: string;
  effectiveShortcut: string | null;
  formattedShortcut: string | null;
  formattedDefault: string | null;
  isCustomized: boolean;
  isUnbound: boolean;
  conflictingIds: readonly CommandId[];
}

export interface FilteredShortcutsResult {
  rows: ShortcutRowViewModel[];
  counts: Record<ShortcutFilterMode, number>;
  totalConflicts: number;
}

export function buildShortcutRows(
  definitions: readonly CommandDefinition[],
  effectiveBindings: Readonly<Record<string, string | null>>,
  mac = isMacShortcutPlatform(),
): {
  allRows: ShortcutRowViewModel[];
  conflicts: Map<CommandId, CommandId[]>;
} {
  const customizable = definitions.filter((def) => def.allowCustomShortcut);
  const conflicts = detectAllBindingConflicts(customizable, effectiveBindings, mac);

  const allRows: ShortcutRowViewModel[] = customizable.map((def) => {
    const effective = effectiveBindings[def.id] ?? null;
    const isCustomized = effective !== def.defaultShortcut;
    return {
      definition: def,
      categoryLabel: COMMAND_CATEGORY_META[def.category].label,
      contextLabel: formatContextList(def.contexts),
      effectiveShortcut: effective,
      formattedShortcut: formatShortcut(effective, mac),
      formattedDefault: formatShortcut(def.defaultShortcut, mac),
      isCustomized,
      isUnbound: effective === null,
      conflictingIds: conflicts.get(def.id) ?? [],
    };
  });

  return { allRows, conflicts };
}

function rowMatchesQuery(row: ShortcutRowViewModel, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const haystack = [
    row.definition.title,
    row.definition.id,
    row.definition.description,
    row.categoryLabel,
    row.contextLabel,
    ...row.definition.keywords,
    row.effectiveShortcut ?? "",
    row.formattedShortcut ?? "",
    row.definition.defaultShortcut ?? "",
    row.formattedDefault ?? "",
    row.isUnbound ? "unbound" : "",
    row.isCustomized ? "customized modified" : "default",
    row.conflictingIds.length > 0 ? "conflict" : "",
  ]
    .join(" ")
    .toLowerCase();

  return tokens.every((token) => haystack.includes(token));
}

export function filterShortcutRows(
  definitions: readonly CommandDefinition[],
  effectiveBindings: Readonly<Record<string, string | null>>,
  query: string,
  filter: ShortcutFilterMode,
  mac = isMacShortcutPlatform(),
): FilteredShortcutsResult {
  const { allRows, conflicts } = buildShortcutRows(
    definitions,
    effectiveBindings,
    mac,
  );

  const counts: Record<ShortcutFilterMode, number> = {
    all: allRows.length,
    customized: 0,
    unbound: 0,
    conflicts: 0,
  };
  for (const row of allRows) {
    if (row.isCustomized) counts.customized += 1;
    if (row.isUnbound) counts.unbound += 1;
    if (row.conflictingIds.length > 0) counts.conflicts += 1;
  }

  const rows = allRows.filter((row) => {
    if (filter === "customized" && !row.isCustomized) return false;
    if (filter === "unbound" && !row.isUnbound) return false;
    if (filter === "conflicts" && row.conflictingIds.length === 0) return false;
    return rowMatchesQuery(row, query);
  });

  return {
    rows,
    counts,
    totalConflicts: conflicts.size,
  };
}
