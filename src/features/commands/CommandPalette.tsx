import {
  Activity,
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Columns2,
  Command,
  Copy,
  Download,
  FileDiff,
  FileText,
  FolderGit2,
  FolderKanban,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  HardDrive,
  History,
  Keyboard,
  Languages,
  Layers,
  Minus,
  Monitor,
  Moon,
  Network,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows3,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Terminal,
  Undo2,
  User,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { setCommandPaletteOpenState, trapCommandDialogTab } from "@/commands/commandContext";
import { COMMAND_DEFINITIONS } from "@/commands/commandDefinitions";
import {
  evaluateCommandAvailability,
  executeCommand,
  getRecentCommandIds,
} from "@/commands/commandRegistry";
import type {
  CommandExecutionSnapshot,
  CommandIconId,
  CommandId,
} from "@/commands/commandTypes";
import { useI18n } from "@/i18n";
import { isMacShortcutPlatform } from "@/lib/shortcutModel";
import { isImeEvent } from "@/lib/shortcutParser";
import { useSettingsStore } from "@/stores/settingsStore";
import {
  buildCommandPaletteItems,
  filterAndSortCommandPaletteItems,
  initialPaletteIndex,
  nextPaletteIndex,
  pagePaletteIndex,
  shouldRestoreFocusAfterPalette,
  type CommandPaletteItem,
} from "./commandPaletteModel";

interface CommandPaletteProps {
  snapshot: CommandExecutionSnapshot;
  onClose: () => void;
  onBlocked: (reason: string) => void;
  onError: (error: unknown) => void;
}

function CommandIcon({ icon, className }: { icon: CommandIconId; className?: string }) {
  const cls = className ?? "h-3.5 w-3.5 shrink-0";
  switch (icon) {
    case "command":
      return <Command className={cls} />;
    case "settings":
      return <Settings className={cls} />;
    case "keyboard":
      return <Keyboard className={cls} />;
    case "folderOpen":
      return <FolderOpen className={cls} />;
    case "folderKanban":
      return <FolderKanban className={cls} />;
    case "search":
      return <Search className={cls} />;
    case "terminal":
      return <Terminal className={cls} />;
    case "sun":
      return <Sun className={cls} />;
    case "moon":
      return <Moon className={cls} />;
    case "monitor":
      return <Monitor className={cls} />;
    case "languages":
      return <Languages className={cls} />;
    case "globe":
      return <Globe className={cls} />;
    case "activity":
      return <Activity className={cls} />;
    case "download":
      return <Download className={cls} />;
    case "refresh":
      return <RefreshCw className={cls} />;
    case "close":
      return <X className={cls} />;
    case "tabNext":
      return <ArrowRight className={cls} />;
    case "tabPrev":
      return <ArrowLeft className={cls} />;
    case "tab":
      return <Layers className={cls} />;
    case "changes":
      return <FileDiff className={cls} />;
    case "history":
      return <History className={cls} />;
    case "network":
      return <Network className={cls} />;
    case "clear":
      return <X className={cls} />;
    case "copy":
      return <Copy className={cls} />;
    case "details":
      return <FileText className={cls} />;
    case "cherryPick":
      return <Undo2 className={cls} />;
    case "revert":
      return <RotateCcw className={cls} />;
    case "rebase":
      return <Play className={cls} />;
    case "commit":
      return <GitCommitHorizontal className={cls} />;
    case "stage":
      return <Plus className={cls} />;
    case "unstage":
      return <Minus className={cls} />;
    case "blame":
      return <User className={cls} />;
    case "diffUnified":
      return <Rows3 className={cls} />;
    case "diffSplit":
      return <Columns2 className={cls} />;
    case "diffToggle":
      return <Columns2 className={cls} />;
    case "conflictNext":
      return <ChevronDown className={cls} />;
    case "conflictPrev":
      return <ChevronUp className={cls} />;
    case "save":
      return <Save className={cls} />;
    case "resolve":
      return <ShieldCheck className={cls} />;
    case "worktree":
      return <FolderGit2 className={cls} />;
    case "submodule":
      return <FolderGit2 className={cls} />;
    case "lfs":
      return <HardDrive className={cls} />;
    case "branch":
      return <GitBranch className={cls} />;
    case "stash":
      return <Archive className={cls} />;
    case "fetch":
      return <CloudDownload className={cls} />;
    case "pull":
      return <ArrowDown className={cls} />;
    case "push":
      return <ArrowUp className={cls} />;
  }
}

export function CommandPalette({
  snapshot,
  onClose,
  onBlocked,
  onError,
}: CommandPaletteProps) {
  const { t, locale } = useI18n();
  const effectiveShortcuts = useSettingsStore((s) => s.effectiveShortcuts);
  const mac = useMemo(() => isMacShortcutPlatform(), []);
  const [query, setQuery] = useState("");
  const [disabledFeedback, setDisabledFeedback] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const executedCommandRef = useRef<CommandId | null>(null);

  useEffect(() => {
    setCommandPaletteOpenState(true);
    return () => {
      setCommandPaletteOpenState(false);
    };
  }, []);

  const allItems = useMemo(
    () =>
      buildCommandPaletteItems({
        definitions: COMMAND_DEFINITIONS,
        effectiveShortcuts,
        getAvailability: (id) => evaluateCommandAvailability(id, snapshot),
        recentCommandIds: getRecentCommandIds(),
        mac,
        locale,
      }),
    [effectiveShortcuts, locale, mac, snapshot],
  );

  const items = useMemo(
    () => filterAndSortCommandPaletteItems(allItems, query),
    [allItems, query],
  );

  const [selectedIndex, setSelectedIndex] = useState(() =>
    initialPaletteIndex(items),
  );

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (composingRef.current || isImeEvent(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      trapCommandDialogTab(event, dialogRef.current);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // Safe focus restoration on unmount (without breaking CodeMirror selection/draft/scroll
  // or stealing focus from newly opened dialogs / views).
  useEffect(() => {
    return () => {
      const ran = executedCommandRef.current;
      if (!shouldRestoreFocusAfterPalette(ran, ran !== null)) {
        return;
      }
      const prev = snapshot.previousActiveElement;
      if (prev && prev.isConnected) {
        window.requestAnimationFrame(() => {
          if (!prev.isConnected) return;
          // Only restore if focus was not explicitly moved into another control or modal.
          const current = document.activeElement;
          if (!current || current === document.body || current === document.documentElement) {
            prev.focus({ preventScroll: true });
          }
        });
      }
    };
  }, [snapshot.previousActiveElement]);

  useEffect(() => {
    setSelectedIndex((current) => {
      if (items.length === 0) return 0;
      if (current >= items.length) return initialPaletteIndex(items);
      return current;
    });
  }, [items]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-index="${selectedIndex}"]`,
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, items.length]);

  const runItem = (item: CommandPaletteItem | undefined) => {
    if (!item || executedCommandRef.current) return;
    if (!item.enabled) {
      setDisabledFeedback(
        item.disabledReason ?? t("palette.defaultUnavailable"),
      );
      return;
    }
    executedCommandRef.current = item.definition.id;
    onClose();
    void executeCommand(item.definition.id, {
      snapshot,
      fromPalette: true,
      onBlocked,
      onError,
    });
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-overlay px-4 pt-[11vh]"
      role="presentation"
      data-tine-modal="true"
      data-tine-command-palette=""
      data-testid="command-palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("palette.ariaLabel")}
        data-tine-command-palette=""
        data-testid="command-palette"
        className="w-full max-w-2xl overflow-hidden rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl"
        onKeyDown={(event) => {
          if (composingRef.current || isImeEvent(event)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Command className="h-4 w-4 shrink-0 text-accent-icon" />
          <input
            ref={inputRef}
            value={query}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onChange={(event) => {
              const next = event.target.value;
              setQuery(next);
              setDisabledFeedback(null);
              const nextItems = filterAndSortCommandPaletteItems(allItems, next);
              setSelectedIndex(initialPaletteIndex(nextItems));
            }}
            onKeyDown={(event) => {
              if (composingRef.current || isImeEvent(event)) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setDisabledFeedback(null);
                setSelectedIndex((current) =>
                  nextPaletteIndex(current, 1, items.length),
                );
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setDisabledFeedback(null);
                setSelectedIndex((current) =>
                  nextPaletteIndex(current, -1, items.length),
                );
              } else if (event.key === "Home") {
                event.preventDefault();
                setDisabledFeedback(null);
                setSelectedIndex(0);
              } else if (event.key === "End") {
                event.preventDefault();
                setDisabledFeedback(null);
                setSelectedIndex(Math.max(0, items.length - 1));
              } else if (event.key === "PageDown") {
                event.preventDefault();
                setDisabledFeedback(null);
                setSelectedIndex((current) =>
                  pagePaletteIndex(current, 1, 8, items.length),
                );
              } else if (event.key === "PageUp") {
                event.preventDefault();
                setDisabledFeedback(null);
                setSelectedIndex((current) =>
                  pagePaletteIndex(current, -1, 8, items.length),
                );
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (!event.repeat) runItem(items[selectedIndex]);
              }
            }}
            placeholder={t("palette.placeholder")}
            aria-label={t("palette.searchAria")}
            data-testid="command-palette-input"
            className="min-w-0 flex-1 bg-transparent text-sm text-text-strong placeholder:text-text-faint outline-none"
          />
          {query && (
            <>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setDisabledFeedback(null);
                  setSelectedIndex(initialPaletteIndex(allItems));
                  inputRef.current?.focus();
                }}
                aria-label={t("palette.clearAria")}
                className="rounded border border-border bg-surface-subtle px-1.5 py-0.5 text-micro text-text-muted hover:bg-hover hover:text-text-strong"
              >
                {t("palette.clear")}
              </button>
              <span className="h-4 w-px bg-border" />
            </>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t("palette.closeAria")}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {disabledFeedback && (
          <div
            role="status"
            className="border-b border-warning-border bg-warning-soft px-3 py-1.5 text-caption text-warning-text"
          >
            {t("palette.unavailablePrefix", { reason: disabledFeedback })}
          </div>
        )}

        <div
          ref={listRef}
          role="listbox"
          aria-label={t("palette.listAria")}
          className="max-h-[54vh] overflow-y-auto p-1.5"
        >
          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center text-text-faint">
              <Search className="h-7 w-7 text-text-disabled" />
              <p className="font-medium text-text-secondary">
                {t("palette.emptyTitle")}
              </p>
              <p className="text-caption">
                {t("palette.emptyHint")}
              </p>
            </div>
          ) : (
            items.map((item, index) => {
              const selected = index === selectedIndex;
              return (
                <button
                  key={item.definition.id}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected}
                  aria-disabled={!item.enabled}
                  data-palette-index={index}
                  data-command-id={item.definition.id}
                  onMouseMove={() => setSelectedIndex(index)}
                  onClick={() => runItem(item)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition ${
                    selected
                      ? item.enabled
                        ? "bg-selected text-text-strong"
                        : "bg-surface-subtle text-text-muted"
                      : item.enabled
                        ? "text-text-secondary hover:bg-hover"
                        : "text-text-faint opacity-70 hover:bg-surface-subtle/60"
                  }`}
                >
                  <span
                    className={`shrink-0 ${
                      item.enabled
                        ? selected
                          ? "text-accent-icon"
                          : "text-text-muted"
                        : "text-text-disabled"
                    }`}
                  >
                    <CommandIcon icon={item.definition.icon} />
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 rounded border border-border bg-surface-subtle px-1 py-0.2 text-micro text-text-faint">
                        {item.categoryLabel}
                      </span>
                      <span
                        className={`truncate font-medium ${
                          item.enabled ? "text-text-strong" : "text-text-muted"
                        }`}
                      >
                        {item.title}
                      </span>
                      {!query.trim() && item.recentRank >= 0 && item.enabled && (
                        <span className="shrink-0 rounded border border-accent-border bg-accent-soft px-1 py-0.2 text-[9px] font-medium text-accent-text">
                          {t("palette.recentBadge")}
                        </span>
                      )}
                    </span>
                    <span
                      className={`mt-0.5 block truncate text-micro ${
                        item.enabled ? "text-text-muted" : "text-warning-text/90"
                      }`}
                    >
                      {item.enabled ? item.description : item.disabledReason}
                    </span>
                  </span>

                  {item.formattedShortcut && (
                    <kbd className="shrink-0 rounded border border-border-strong bg-surface px-1.5 py-0.5 font-mono text-micro text-text-secondary">
                      {item.formattedShortcut}
                    </kbd>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-chrome px-3 py-1.5 text-micro text-text-faint">
          <span>{t("palette.footerHint")}</span>
          <span>{t("palette.commandCount", { count: items.length })}</span>
        </div>
      </div>
    </div>
  );
}
