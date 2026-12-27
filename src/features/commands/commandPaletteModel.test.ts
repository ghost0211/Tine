import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMAND_DEFINITIONS } from "@/commands/commandDefinitions";
import type { CommandId } from "@/commands/commandTypes";
import {
  __resetI18nForTests,
  setLocalePreference,
  type ResolvedLocale,
} from "@/i18n";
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
  locale?: ResolvedLocale;
  useDefaultUnavailableReason?: boolean;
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
        : {
            enabled: false,
            reason: options?.useDefaultUnavailableReason
              ? null
              : `Disabled: ${id}`,
          },
    recentCommandIds: options?.recentCommandIds ?? [],
    mac: options?.mac ?? false,
    locale: options?.locale,
  });
}

describe("commandPaletteModel", () => {
  beforeEach(() => {
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

  afterEach(() => {
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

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

  it("supports bilingual Chinese + English search and localized metadata in zh-CN locale", () => {
    setLocalePreference("zh-CN");
    const items = makeItems({
      enabledIds: new Set<CommandId>(["app.openSettings", "app.themeLight", "diff.viewSplit", "repository.refresh", "changes.unstageSelected"]),
      useDefaultUnavailableReason: true,
    });

    // Localized metadata resolves from active zh-CN locale automatically
    const settingsItem = items.find((i) => i.definition.id === "app.openSettings")!;
    expect(settingsItem.title).toBe("打开设置");
    expect(settingsItem.categoryLabel).toBe("应用");
    expect(settingsItem.description).toBe("打开全局应用偏好设置");
    expect(settingsItem.contextLabels).toEqual(["全局"]);

    // Localized unavailable reason resolves for disabled commands
    const stageItem = items.find((i) => i.definition.id === "changes.stageSelected")!;
    expect(stageItem.enabled).toBe(false);
    expect(stageItem.disabledReason).toBe("请在本地变更中选择一个未暂存或未追踪的文件。");

    // 1. Chinese exact & substring search
    expect(filterAndSortCommandPaletteItems(items, "打开设置")[0].definition.id).toBe(
      "app.openSettings",
    );
    expect(filterAndSortCommandPaletteItems(items, "设置")[0].definition.id).toBe(
      "app.openSettings",
    );
    expect(
      filterAndSortCommandPaletteItems(items, "设置").some(
        (item) => item.definition.id === "app.openGitSettings",
      ),
    ).toBe(true);
    expect(
      filterAndSortCommandPaletteItems(items, "Git 设置")[0].definition.id,
    ).toBe("app.openGitSettings");
    expect(filterAndSortCommandPaletteItems(items, "浅色主题")[0].definition.id).toBe(
      "app.themeLight",
    );
    expect(filterAndSortCommandPaletteItems(items, "刷新仓库")[0].definition.id).toBe(
      "repository.refresh",
    );
    expect(filterAndSortCommandPaletteItems(items, "并排 差异")[0].definition.id).toBe(
      "diff.viewSplit",
    );

    // 2. English search works seamlessly in zh-CN mode (exact, word-prefix, multi-word, fuzzy)
    expect(filterAndSortCommandPaletteItems(items, "Open Settings")[0].definition.id).toBe(
      "app.openSettings",
    );
    expect(filterAndSortCommandPaletteItems(items, "settings")[0].definition.id).toBe(
      "app.openSettings",
    );
    expect(filterAndSortCommandPaletteItems(items, "light theme")[0].definition.id).toBe(
      "app.themeLight",
    );
    expect(filterAndSortCommandPaletteItems(items, "side diff")[0].definition.id).toBe(
      "diff.viewSplit",
    );
    expect(
      filterAndSortCommandPaletteItems(items, "rfsh").some(
        (item) => item.definition.id === "repository.refresh",
      ),
    ).toBe(true);

    // 3. Mixed Chinese + English query works seamlessly
    expect(filterAndSortCommandPaletteItems(items, "打开 settings")[0].definition.id).toBe(
      "app.openSettings",
    );
    expect(filterAndSortCommandPaletteItems(items, "切换 diff").some((item) => item.definition.id === "diff.viewSplit")).toBe(
      true,
    );

    // 4. Category & context label search in both Chinese and English
    expect(
      filterAndSortCommandPaletteItems(items, "冲突编辑器").some(
        (item) => item.definition.id === "conflict.save",
      ),
    ).toBe(true);
    expect(
      filterAndSortCommandPaletteItems(items, "Conflict Editor").some(
        (item) => item.definition.id === "conflict.save",
      ),
    ).toBe(true);

    // 5. Disabled Stage command is still ranked #1 over enabled Unstage in zh-CN for both languages
    const stageZh = filterAndSortCommandPaletteItems(items, "暂存选中文件");
    expect(stageZh[initialPaletteIndex(stageZh)].definition.id).toBe("changes.stageSelected");
    expect(stageZh[initialPaletteIndex(stageZh)].enabled).toBe(false);

    const stageEn = filterAndSortCommandPaletteItems(items, "Stage Selected File");
    expect(stageEn[initialPaletteIndex(stageEn)].definition.id).toBe("changes.stageSelected");
    expect(stageEn[initialPaletteIndex(stageEn)].enabled).toBe(false);
  });
});
