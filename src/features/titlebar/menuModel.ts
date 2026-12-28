import { evaluateCommandAvailability } from "@/commands/commandRegistry";
import type { CommandAvailability, CommandId } from "@/commands/commandTypes";
import type { TranslateFn } from "@/i18n";
import { formatShortcut } from "@/lib/shortcutParser";
import type { AppLocale, DiffViewMode, ThemeMode } from "@/lib/types";
import type { MainViewMode } from "@/stores/uiStore";

export type AppMenuId = "file" | "repository" | "view" | "help";
export type OpenMenuState = AppMenuId | "compact" | null;
export type CustomMenuActionId =
  | "exit"
  | "revealRepo"
  | "openLogDirectory"
  | "openAbout";
export type MenuCheckStyle = "radio" | "checkbox";

export const APP_MENU_ORDER: readonly AppMenuId[] = [
  "file",
  "repository",
  "view",
  "help",
];

export interface ResolvedMenuItem {
  readonly kind: "item";
  readonly id: string;
  readonly label: string;
  readonly commandId?: CommandId;
  readonly actionId?: CustomMenuActionId;
  readonly shortcutLabel: string | null;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
  readonly checked?: boolean;
  readonly checkStyle?: MenuCheckStyle;
}

export interface ResolvedMenuSeparator {
  readonly kind: "separator";
  readonly id: string;
}

export interface ResolvedMenuHeading {
  readonly kind: "heading";
  readonly id: string;
  readonly label: string;
}

export type ResolvedMenuEntry =
  | ResolvedMenuItem
  | ResolvedMenuSeparator
  | ResolvedMenuHeading;

export interface ResolvedMenuGroup {
  readonly id: AppMenuId;
  readonly label: string;
  readonly entries: readonly ResolvedMenuEntry[];
}

export interface BuildAppMenusContext {
  readonly t: TranslateFn;
  readonly isDesktop: boolean;
  readonly hasActiveRepo: boolean;
  readonly activeView: MainViewMode | null;
  readonly diffViewMode: DiffViewMode | null;
  readonly commandLogOpen: boolean;
  readonly theme: ThemeMode;
  readonly localePreference: AppLocale;
  readonly effectiveShortcuts: Readonly<Record<string, string | null>>;
  readonly mac: boolean;
  readonly getCommandAvailability?: (id: CommandId) => CommandAvailability;
}

export type OpenMenuKeyAction =
  | { readonly type: "close"; readonly restoreFocus: boolean }
  | {
      readonly type: "moveItem";
      readonly direction: "ArrowDown" | "ArrowUp" | "Home" | "End";
    }
  | { readonly type: "switchMenu"; readonly target: AppMenuId };

export interface MenuItemRunHandlers {
  readonly executeCommand: (commandId: CommandId) => void | Promise<unknown>;
  readonly onRequestExit: () => void;
  readonly onRevealActiveRepo: () => void;
  readonly onOpenLogDirectory: () => void;
  readonly onOpenAbout: () => void;
}

export function nextMenuId(current: AppMenuId, delta: 1 | -1): AppMenuId {
  const index = APP_MENU_ORDER.indexOf(current);
  const safeIndex = index < 0 ? 0 : index;
  return APP_MENU_ORDER[
    (safeIndex + delta + APP_MENU_ORDER.length) % APP_MENU_ORDER.length
  ];
}

export function nextEnabledIndex(
  enabledCount: number,
  currentIndex: number,
  direction: "ArrowDown" | "ArrowUp" | "Home" | "End",
): number {
  if (enabledCount <= 0) return -1;
  switch (direction) {
    case "Home":
      return 0;
    case "End":
      return enabledCount - 1;
    case "ArrowDown":
      return currentIndex < 0 ? 0 : (currentIndex + 1) % enabledCount;
    case "ArrowUp":
      return currentIndex < 0
        ? enabledCount - 1
        : (currentIndex - 1 + enabledCount) % enabledCount;
  }
}

export function resolveOpenMenuKeyAction(
  key: string,
  openMenu: Exclude<OpenMenuState, null>,
): OpenMenuKeyAction | null {
  switch (key) {
    case "Escape":
      return { type: "close", restoreFocus: true };
    case "Tab":
      return { type: "close", restoreFocus: false };
    case "ArrowDown":
    case "ArrowUp":
    case "Home":
    case "End":
      return { type: "moveItem", direction: key };
    case "ArrowRight":
      return openMenu === "compact"
        ? null
        : { type: "switchMenu", target: nextMenuId(openMenu, 1) };
    case "ArrowLeft":
      return openMenu === "compact"
        ? null
        : { type: "switchMenu", target: nextMenuId(openMenu, -1) };
    default:
      return null;
  }
}

export function runResolvedMenuItem(
  item: ResolvedMenuItem,
  handlers: MenuItemRunHandlers,
): boolean {
  if (!item.enabled) return false;
  if (item.commandId) {
    void handlers.executeCommand(item.commandId);
    return true;
  }
  switch (item.actionId) {
    case "exit":
      handlers.onRequestExit();
      return true;
    case "revealRepo":
      handlers.onRevealActiveRepo();
      return true;
    case "openLogDirectory":
      handlers.onOpenLogDirectory();
      return true;
    case "openAbout":
      handlers.onOpenAbout();
      return true;
    default:
      return false;
  }
}

export function buildAppMenus(ctx: BuildAppMenusContext): ResolvedMenuGroup[] {
  const {
    t,
    isDesktop,
    hasActiveRepo,
    activeView,
    diffViewMode,
    commandLogOpen,
    theme,
    localePreference,
    effectiveShortcuts,
    mac,
  } = ctx;
  const getAvailability =
    ctx.getCommandAvailability ?? ((id: CommandId) => evaluateCommandAvailability(id));

  const cmd = (
    commandId: CommandId,
    label: string,
    options?: { checked?: boolean; checkStyle?: MenuCheckStyle },
  ): ResolvedMenuItem => {
    const availability = getAvailability(commandId);
    const canonical = effectiveShortcuts[commandId] ?? null;
    return {
      kind: "item",
      id: commandId,
      label,
      commandId,
      shortcutLabel: formatShortcut(canonical, mac),
      enabled: availability.enabled,
      disabledReason: availability.reason,
      checked: options?.checked,
      checkStyle: options?.checkStyle,
    };
  };

  const action = (
    actionId: CustomMenuActionId,
    label: string,
    availability: CommandAvailability,
  ): ResolvedMenuItem => ({
    kind: "item",
    id: `action.${actionId}`,
    label,
    actionId,
    shortcutLabel: null,
    enabled: availability.enabled,
    disabledReason: availability.reason,
  });

  const sep = (id: string): ResolvedMenuSeparator => ({ kind: "separator", id });
  const heading = (id: string, label: string): ResolvedMenuHeading => ({
    kind: "heading",
    id,
    label,
  });

  const desktopOnlyReason = t("command.reason.desktopOnly");
  const openRepoFirstReason = t("command.reason.openRepoFirst");

  return [
    {
      id: "file",
      label: t("menu.file"),
      entries: [
        cmd("repository.open", t("menu.file.openRepo")),
        cmd("repository.quickSwitch", t("menu.file.quickSwitch")),
        cmd("app.manageRepositories", t("menu.file.manageRepos")),
        sep("file.sep1"),
        cmd("repository.close", t("menu.file.closeRepo")),
        sep("file.sep2"),
        cmd("app.openSettings", t("menu.file.settings")),
        action(
          "exit",
          t("menu.file.exit"),
          isDesktop
            ? { enabled: true, reason: null }
            : { enabled: false, reason: desktopOnlyReason },
        ),
      ],
    },
    {
      id: "repository",
      label: t("menu.repository"),
      entries: [
        cmd("repository.refresh", t("menu.repository.refresh")),
        sep("repo.sep1"),
        cmd("repo.openFetchDialog", t("menu.repository.fetch")),
        cmd("repo.openPullDialog", t("menu.repository.pull")),
        cmd("repo.openPushDialog", t("menu.repository.push")),
        sep("repo.sep2"),
        cmd("repo.createBranch", t("menu.repository.createBranch")),
        cmd("repo.saveStash", t("menu.repository.saveStash")),
        sep("repo.sep3"),
        action(
          "revealRepo",
          t("menu.repository.openInExplorer"),
          !isDesktop
            ? { enabled: false, reason: desktopOnlyReason }
            : !hasActiveRepo
              ? { enabled: false, reason: openRepoFirstReason }
              : { enabled: true, reason: null },
        ),
        cmd("repository.openNetworkSettings", t("menu.repository.networkSettings")),
        cmd("repo.openLfsManagement", t("menu.repository.lfsManagement")),
        cmd("repo.openSubmodules", t("menu.repository.submodules")),
        cmd("repo.openWorktrees", t("menu.repository.worktrees")),
      ],
    },
    {
      id: "view",
      label: t("menu.view"),
      entries: [
        cmd("view.localChanges", t("menu.view.localChanges"), {
          checkStyle: "radio",
          checked: hasActiveRepo && activeView === "changes",
        }),
        cmd("view.commitHistory", t("menu.view.commitHistory"), {
          checkStyle: "radio",
          checked: hasActiveRepo && activeView === "graph",
        }),
        sep("view.sep1"),
        cmd("diff.viewUnified", t("menu.view.unifiedDiff"), {
          checkStyle: "radio",
          checked: hasActiveRepo && diffViewMode === "unified",
        }),
        cmd("diff.viewSplit", t("menu.view.splitDiff"), {
          checkStyle: "radio",
          checked: hasActiveRepo && diffViewMode === "split",
        }),
        sep("view.sep2"),
        heading("view.themeHeading", t("menu.view.themeHeading")),
        cmd("app.themeSystem", t("menu.view.themeSystem"), {
          checkStyle: "radio",
          checked: theme === "system",
        }),
        cmd("app.themeLight", t("menu.view.themeLight"), {
          checkStyle: "radio",
          checked: theme === "light",
        }),
        cmd("app.themeDark", t("menu.view.themeDark"), {
          checkStyle: "radio",
          checked: theme === "dark",
        }),
        sep("view.sep3"),
        heading("view.languageHeading", t("menu.view.languageHeading")),
        cmd("app.languageSystem", t("menu.view.languageSystem"), {
          checkStyle: "radio",
          checked: localePreference === "system",
        }),
        cmd("app.languageEnglish", t("menu.view.languageEnglish"), {
          checkStyle: "radio",
          checked: localePreference === "en",
        }),
        cmd("app.languageZhCn", t("menu.view.languageZhCn"), {
          checkStyle: "radio",
          checked: localePreference === "zh-CN",
        }),
        sep("view.sep4"),
        cmd("app.openCommandPalette", t("menu.view.commandPalette")),
        cmd("view.commandLog", t("menu.view.commandLog"), {
          checkStyle: "checkbox",
          checked: commandLogOpen,
        }),
      ],
    },
    {
      id: "help",
      label: t("menu.help"),
      entries: [
        cmd("app.openKeyboardShortcuts", t("menu.help.keyboardShortcuts")),
        sep("help.sep1"),
        action(
          "openLogDirectory",
          t("menu.help.openLogDir"),
          isDesktop
            ? { enabled: true, reason: null }
            : { enabled: false, reason: desktopOnlyReason },
        ),
        cmd("app.openDiagnostics", t("menu.help.diagnostics")),
        cmd("app.checkForUpdates", t("menu.help.checkForUpdates")),
        sep("help.sep2"),
        action("openAbout", t("menu.help.about"), { enabled: true, reason: null }),
      ],
    },
  ];
}
