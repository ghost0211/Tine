import { Check, Menu } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import {
  evaluateCommandAvailability,
  executeCommand,
} from "@/commands/commandRegistry";
import { useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { isMacShortcutPlatform } from "@/lib/shortcutModel";
import { isImeEvent } from "@/lib/shortcutParser";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import {
  APP_MENU_ORDER,
  buildAppMenus,
  nextEnabledIndex,
  nextMenuId,
  resolveOpenMenuKeyAction,
  runResolvedMenuItem,
  type AppMenuId,
  type OpenMenuState,
  type ResolvedMenuEntry,
  type ResolvedMenuItem,
} from "./menuModel";

interface AppMenuBarProps {
  onRequestExit: () => void;
  onOpenAbout: () => void;
  onBlocked?: (reason: string) => void;
  onError?: (error: unknown) => void;
  /** Optional initial open menu state (primarily for deterministic testing). */
  defaultOpenMenu?: OpenMenuState;
}

const MENU_ITEM_SELECTOR =
  '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)';

function useLiveStore<S, T>(
  store: { subscribe: (listener: () => void) => () => void; getState: () => S },
  selector: (state: S) => T,
): T {
  const getSnapshot = () => selector(store.getState());
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

export function AppMenuBar({
  onRequestExit,
  onOpenAbout,
  onBlocked,
  onError,
  defaultOpenMenu = null,
}: AppMenuBarProps) {
  const { t } = useI18n();
  const isDesktop = ipc.isDesktop();
  const mac = useMemo(() => isMacShortcutPlatform(), []);

  const activeRepoId = useLiveStore(useUiStore, (s) => s.activeRepoId);
  const workspaces = useLiveStore(useUiStore, (s) => s.workspaces);
  const commandLogOpen = useLiveStore(useUiStore, (s) => s.commandLogOpen);
  const effectiveShortcuts = useLiveStore(
    useSettingsStore,
    (s) => s.effectiveShortcuts,
  );
  const theme = useLiveStore(useSettingsStore, (s) => s.appearance.theme);
  const localePreference = useLiveStore(
    useSettingsStore,
    (s) => s.language.locale,
  );
  const canSaveSettings = useLiveStore(useSettingsStore, (s) => s.canSave);
  const saveDisabledReason = useLiveStore(
    useSettingsStore,
    (s) => s.saveDisabledReason,
  );

  const activeWorkspace = getWorkspaceOrDefault(workspaces, activeRepoId);

  const [openMenu, setOpenMenu] = useState<OpenMenuState>(defaultOpenMenu);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const triggerRefs = useRef<
    Partial<Record<Exclude<OpenMenuState, null>, HTMLButtonElement | null>>
  >({});
  const pendingFocusRef = useRef<"first" | "last" | "container" | null>(null);
  const openMenuRef = useRef<OpenMenuState>(openMenu);
  openMenuRef.current = openMenu;

  const reportError = useCallback(
    (err: unknown) => {
      if (onError) {
        onError(err);
        return;
      }
      const error = normalizeAppError(err);
      const ui = useUiStore.getState();
      if (ui.activeRepoId) ui.setRepoError(ui.activeRepoId, error);
      else ui.setLastError(error);
    },
    [onError],
  );

  // Re-evaluate live command availability whenever a menu opens or underlying
  // workspace/settings state changes while visible.
  const menus = useMemo(() => {
    void canSaveSettings;
    void saveDisabledReason;
    void openMenu;
    return buildAppMenus({
      t,
      isDesktop,
      hasActiveRepo: activeRepoId !== null,
      activeView: activeRepoId ? activeWorkspace.activeView : null,
      diffViewMode: activeRepoId ? activeWorkspace.diffViewMode : null,
      commandLogOpen,
      theme,
      localePreference,
      effectiveShortcuts,
      mac,
      getCommandAvailability: (id) => evaluateCommandAvailability(id),
    });
  }, [
    t,
    isDesktop,
    activeRepoId,
    activeWorkspace.activeView,
    activeWorkspace.diffViewMode,
    commandLogOpen,
    theme,
    localePreference,
    effectiveShortcuts,
    mac,
    canSaveSettings,
    saveDisabledReason,
    openMenu,
  ]);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    const previous = openMenuRef.current;
    pendingFocusRef.current = null;
    setOpenMenu(null);
    if (restoreFocus && previous) {
      window.requestAnimationFrame(() => {
        triggerRefs.current[previous]?.focus();
      });
    }
  }, []);

  const openMenuWithFocus = useCallback(
    (target: Exclude<OpenMenuState, null>, mode: "first" | "last" | "container") => {
      pendingFocusRef.current = mode;
      setOpenMenu(target);
    },
    [],
  );

  // Move focus into newly opened or switched dropdown panel.
  useEffect(() => {
    if (!openMenu) return;
    const panel = menuPanelRef.current;
    if (!panel) return;
    const mode = pendingFocusRef.current ?? "container";
    pendingFocusRef.current = null;
    if (mode === "container") {
      panel.focus({ preventScroll: true });
      return;
    }
    const items = Array.from(
      panel.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR),
    );
    if (items.length === 0) {
      panel.focus({ preventScroll: true });
      return;
    }
    const target = mode === "last" ? items[items.length - 1] : items[0];
    target?.focus();
  }, [openMenu]);

  // Outside click, keyboard navigation, window blur, and resize handling while open.
  useEffect(() => {
    if (!openMenu) return;

    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return;
      closeMenu(false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeEvent(event)) return;
      const current = openMenuRef.current;
      if (!current) return;
      const action = resolveOpenMenuKeyAction(event.key, current);
      if (!action) return;

      if (action.type === "close") {
        if (action.restoreFocus) {
          event.preventDefault();
          event.stopPropagation();
        }
        closeMenu(action.restoreFocus);
        return;
      }

      if (action.type === "switchMenu") {
        event.preventDefault();
        event.stopPropagation();
        openMenuWithFocus(action.target, "first");
        return;
      }

      const panel = menuPanelRef.current;
      if (!panel) return;
      const items = Array.from(
        panel.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR),
      );
      if (items.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const currentIndex = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      const nextIndex = nextEnabledIndex(
        items.length,
        currentIndex,
        action.direction,
      );
      items[nextIndex]?.focus();
    };

    const onBlur = () => closeMenu(false);
    const onResize = () => closeMenu(false);

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
    };
  }, [closeMenu, openMenu, openMenuWithFocus]);

  const handleRevealActiveRepo = useCallback(() => {
    const ui = useUiStore.getState();
    const repo = ui.openRepos.find((r) => r.repoId === ui.activeRepoId);
    if (!repo) return;
    void ipc
      .revealRepoPath({ repoId: repo.repoId, path: repo.info.rootPath })
      .catch(reportError);
  }, [reportError]);

  const handleOpenLogDirectory = useCallback(() => {
    void ipc.openLogDirectory().catch(reportError);
  }, [reportError]);

  const handleActivateItem = useCallback(
    (item: ResolvedMenuItem) => {
      if (!item.enabled) return;
      // Synchronously unmount [role="menu"] before executeCommand checks
      // hasBlockingModalOrMenu(), while still protecting against other open modals.
      flushSync(() => {
        pendingFocusRef.current = null;
        setOpenMenu(null);
      });
      runResolvedMenuItem(item, {
        executeCommand: (commandId) =>
          executeCommand(commandId, {
            onBlocked,
            onError: reportError,
          }),
        onRequestExit,
        onRevealActiveRepo: handleRevealActiveRepo,
        onOpenLogDirectory: handleOpenLogDirectory,
        onOpenAbout,
      });
    },
    [
      handleOpenLogDirectory,
      handleRevealActiveRepo,
      onBlocked,
      onOpenAbout,
      onRequestExit,
      reportError,
    ],
  );

  const handleTriggerKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    menuId: AppMenuId,
  ) => {
    if (isImeEvent(event)) return;
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      openMenuWithFocus(menuId, "first");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      openMenuWithFocus(menuId, "last");
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      const target = nextMenuId(menuId, 1);
      if (openMenu && openMenu !== "compact") {
        openMenuWithFocus(target, "first");
      } else {
        triggerRefs.current[target]?.focus();
      }
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      const target = nextMenuId(menuId, -1);
      if (openMenu && openMenu !== "compact") {
        openMenuWithFocus(target, "first");
      } else {
        triggerRefs.current[target]?.focus();
      }
    } else if (event.key === "Home") {
      event.preventDefault();
      triggerRefs.current[APP_MENU_ORDER[0]]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      triggerRefs.current[APP_MENU_ORDER[APP_MENU_ORDER.length - 1]]?.focus();
    }
  };

  const renderEntry = (entry: ResolvedMenuEntry) => {
    if (entry.kind === "separator") {
      return (
        <div
          key={entry.id}
          role="separator"
          className="my-1 border-t border-border"
        />
      );
    }
    if (entry.kind === "heading") {
      return (
        <div
          key={entry.id}
          role="presentation"
          className="px-3 pt-1 pb-0.5 text-micro font-semibold tracking-wider text-text-faint uppercase select-none"
        >
          {entry.label}
        </div>
      );
    }

    const role =
      entry.checkStyle === "radio"
        ? "menuitemradio"
        : entry.checkStyle === "checkbox"
          ? "menuitemcheckbox"
          : "menuitem";

    return (
      <button
        key={entry.id}
        type="button"
        role={role}
        aria-checked={entry.checkStyle ? Boolean(entry.checked) : undefined}
        disabled={!entry.enabled}
        aria-disabled={!entry.enabled}
        title={!entry.enabled && entry.disabledReason ? entry.disabledReason : undefined}
        data-testid={`menu-item-${entry.id}`}
        onClick={() => handleActivateItem(entry)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-text outline-none transition-colors hover:bg-hover hover:text-text-strong focus:bg-hover focus:text-text-strong focus:ring-1 focus:ring-focus-ring focus:ring-inset disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-text"
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {entry.checked && (
            <Check
              className="h-3.5 w-3.5 text-accent-icon"
              aria-hidden="true"
            />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate">{entry.label}</span>
        {entry.shortcutLabel && (
          <kbd className="ml-4 shrink-0 font-mono text-micro text-text-faint">
            {entry.shortcutLabel}
          </kbd>
        )}
      </button>
    );
  };

  return (
    <div
      ref={containerRef}
      data-tauri-drag-region="false"
      onDoubleClick={(event) => event.stopPropagation()}
      className="relative flex shrink-0 items-center"
    >
      {/* Wide windows (>= lg): 4 compact top-level dropdown menus */}
      <div
        role="menubar"
        aria-label={t("titlebar.menuBarAria")}
        data-testid="app-menubar"
        className="hidden items-center gap-0.5 lg:flex"
      >
        {menus.map((group) => {
          const isOpen = openMenu === group.id;
          return (
            <div key={group.id} className="relative">
              <button
                ref={(node) => {
                  triggerRefs.current[group.id] = node;
                }}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={isOpen}
                data-testid={`menu-trigger-${group.id}`}
                onClick={() => {
                  if (isOpen) {
                    closeMenu(false);
                  } else {
                    openMenuWithFocus(group.id, "container");
                  }
                }}
                onMouseEnter={() => {
                  if (
                    openMenu !== null &&
                    openMenu !== "compact" &&
                    openMenu !== group.id
                  ) {
                    openMenuWithFocus(group.id, "container");
                  }
                }}
                onKeyDown={(event) => handleTriggerKeyDown(event, group.id)}
                className={`rounded-md px-2 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  isOpen
                    ? "bg-active text-text-strong"
                    : "text-text-secondary hover:bg-hover hover:text-text-strong"
                }`}
              >
                {group.label}
              </button>

              {isOpen && (
                <div
                  ref={menuPanelRef}
                  role="menu"
                  aria-label={group.label}
                  data-tine-menu-open="true"
                  data-testid={`menu-panel-${group.id}`}
                  tabIndex={-1}
                  onContextMenu={(event) => event.preventDefault()}
                  className="absolute top-full left-0 z-[70] mt-1 max-h-[calc(100vh-52px)] min-w-[248px] max-w-[320px] overflow-y-auto rounded-lg border border-border-strong bg-popover py-1 text-xs text-text shadow-2xl outline-none"
                >
                  {group.entries.map(renderEntry)}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Narrow windows (< lg): single compact grouped menu button */}
      <div className="relative flex items-center lg:hidden">
        <button
          ref={(node) => {
            triggerRefs.current.compact = node;
          }}
          type="button"
          aria-haspopup="menu"
          aria-expanded={openMenu === "compact"}
          aria-label={t("titlebar.compactMenuAria")}
          title={t("titlebar.compactMenuTitle")}
          data-testid="menu-trigger-compact"
          onClick={() => {
            if (openMenu === "compact") {
              closeMenu(false);
            } else {
              openMenuWithFocus("compact", "container");
            }
          }}
          onKeyDown={(event) => {
            if (isImeEvent(event)) return;
            if (
              event.key === "ArrowDown" ||
              event.key === "Enter" ||
              event.key === " "
            ) {
              event.preventDefault();
              event.stopPropagation();
              openMenuWithFocus("compact", "first");
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              event.stopPropagation();
              openMenuWithFocus("compact", "last");
            }
          }}
          className={`inline-flex items-center justify-center rounded-md p-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            openMenu === "compact"
              ? "bg-active text-text-strong"
              : "text-text-secondary hover:bg-hover hover:text-text-strong"
          }`}
        >
          <Menu className="h-4 w-4" aria-hidden="true" />
        </button>

        {openMenu === "compact" && (
          <div
            ref={menuPanelRef}
            role="menu"
            aria-label={t("titlebar.menuBarAria")}
            data-tine-menu-open="true"
            data-testid="menu-panel-compact"
            tabIndex={-1}
            onContextMenu={(event) => event.preventDefault()}
            className="absolute top-full left-0 z-[70] mt-1 max-h-[calc(100vh-52px)] w-64 max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-border-strong bg-popover py-1 text-xs text-text shadow-2xl outline-none"
          >
            {menus.map((group, groupIndex) => (
              <div
                key={group.id}
                role="group"
                aria-label={group.label}
                className={groupIndex > 0 ? "mt-1 border-t border-border pt-1" : ""}
              >
                <div
                  role="presentation"
                  className="px-3 py-1 text-micro font-semibold tracking-wider text-text-muted uppercase select-none"
                >
                  {group.label}
                </div>
                {group.entries.map(renderEntry)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
