import { describe, expect, it } from "vitest";
import { COMMAND_DEFINITIONS } from "@/commands/commandDefinitions";
import type { CommandId } from "@/commands/commandTypes";
import {
  computeEffectiveShortcuts,
  defaultShortcutSettings,
} from "@/lib/settingsModel";
import {
  buildCommandPaletteItems,
  filterAndSortCommandPaletteItems,
  initialPaletteIndex,
  nextPaletteIndex,
  pagePaletteIndex,
  shouldRestoreFocusAfterPalette,
} from "./commandPaletteModel";

function makeItems(options?: {
  enabledIds?: ReadonlySet<CommandId>;
  recentCommandIds?: readonly CommandId[];
  overrides?: Record<string, string | null>;
  mac?: boolean;
}) {
  const effective = computeEffectiveShortcuts({
    bindings: options?.overrides ?? defaultShortcutSettings().bindings,
  });
  return buildCommandPaletteItems({
    definitions: COMMAND_DEFINITIONS,
    effectiveShortcuts: effective,
    getAvailability: (id) =>
      !options?.enabledIds || options.enabledIds.has(id)
        ? { enabled: true, reason: null }
        : { enabled: false, reason: `Disabled: ${id}` },
    recentCommandIds: options?.recentCommandIds ?? [],
    mac: options?.mac ?? false,
  });
}

describe("commandPaletteModel", () => {
  it("prioritizes enabled and recently used commands on empty search with stable ordering", () => {
    const enabled = new Set<CommandId>([
      "app.openSettings",
      "repository.open",
      "view.commandLog",
    ]);
    const items = makeItems({
      enabledIds: enabled,
      recentCommandIds: ["view.commandLog", "app.openSettings"],
    });
    const sorted = filterAndSortCommandPaletteItems(items, "");

    expect(sorted[0].definition.id).toBe("view.commandLog");
    expect(sorted[1].definition.id).toBe("app.openSettings");
    expect(sorted[2].definition.id).toBe("repository.open");
    // Disabled items follow enabled items and carry their disabled reason
    expect(sorted[3].enabled).toBe(false);
    expect(sorted[3].disabledReason).toContain("Disabled:");
    expect(initialPaletteIndex(sorted)).toBe(0);
  });

  it("ranks exact > prefix > word-prefix > substring > fuzzy > keyword/shortcut deterministically", () => {
    const items = makeItems();

    // Exact match
    const exact = filterAndSortCommandPaletteItems(items, "Open Settings");
    expect(exact[0].definition.id).toBe("app.openSettings");

    // Prefix & word-prefix match
    const settingsResults = filterAndSortCommandPaletteItems(items, "settings");
    expect(settingsResults[0].definition.id).toBe("app.openSettings");

    // Multi-word query
    const lightTheme = filterAndSortCommandPaletteItems(items, "light theme");
    expect(lightTheme[0].definition.id).toBe("app.themeLight");

    const splitDiff = filterAndSortCommandPaletteItems(items, "side diff");
    expect(splitDiff[0].definition.id).toBe("diff.viewSplit");

    // Fuzzy subsequence ("opn sttngs" / "rfsh")
    const fuzzy = filterAndSortCommandPaletteItems(items, "rfsh");
    expect(fuzzy.some((item) => item.definition.id === "repository.refresh")).toBe(true);

    // Command ID & keyword search
    const byId = filterAndSortCommandPaletteItems(items, "view.commandLog");
    expect(byId[0].definition.id).toBe("view.commandLog");

    // Bound shortcut search reflects customized shortcuts!
    const customItems = makeItems({
      overrides: { "repository.refresh": "Mod+R" },
      mac: false,
    });
    const byShortcut = filterAndSortCommandPaletteItems(customItems, "Ctrl+R");
    expect(byShortcut[0].definition.id).toBe("repository.refresh");
    expect(byShortcut[0].formattedShortcut).toBe("Ctrl+R");

    // macOS shortcut search
    const macItems = makeItems({ mac: true });
    const byMacShortcut = filterAndSortCommandPaletteItems(macItems, "⌘,");
    expect(byMacShortcut[0].definition.id).toBe("app.openSettings");
  });

  it("returns empty array when nothing matches and exposes navigation & focus restoration rules", () => {
    const items = makeItems();
    expect(filterAndSortCommandPaletteItems(items, "zzzz-nonexistent-xyz")).toEqual([]);

    expect(nextPaletteIndex(0, 1, 5)).toBe(1);
    expect(nextPaletteIndex(0, -1, 5)).toBe(4);
    expect(nextPaletteIndex(4, 1, 5)).toBe(0);
    expect(nextPaletteIndex(0, 1, 0)).toBe(0);

    expect(pagePaletteIndex(0, 1, 8, 20)).toBe(8);
    expect(pagePaletteIndex(15, 1, 8, 20)).toBe(19);
    expect(pagePaletteIndex(3, -1, 8, 20)).toBe(0);

    // Focus restoration rules:
    // Cancelled palette restores focus
    expect(shouldRestoreFocusAfterPalette(null, false)).toBe(true);
    // Commands opening dialogs or moving focus do NOT restore old focus
    expect(shouldRestoreFocusAfterPalette("app.openSettings", true)).toBe(false);
    expect(shouldRestoreFocusAfterPalette("graph.focusSearch", true)).toBe(false);
    expect(shouldRestoreFocusAfterPalette("view.localChanges", true)).toBe(false);
    // In-place commands can safely restore focus if needed
    expect(shouldRestoreFocusAfterPalette("repository.refresh", true)).toBe(true);
    expect(shouldRestoreFocusAfterPalette("conflict.save", true)).toBe(true);
  });

  it("never preselects Unstage when the user searches for a disabled Stage command", () => {
    const items = makeItems({
      enabledIds: new Set<CommandId>(["changes.unstageSelected"]),
    });
    const results = filterAndSortCommandPaletteItems(items, "Stage Selected File");
    expect(results[1].definition.id).toBe("changes.unstageSelected");
    const selected = results[initialPaletteIndex(results)];
    expect(selected.definition.id).toBe("changes.stageSelected");
    expect(selected.enabled).toBe(false);
  });
});
