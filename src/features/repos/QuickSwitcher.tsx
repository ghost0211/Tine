import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Clock,
  FolderGit2,
  Search,
  Star,
  X,
} from "lucide-react";
import { useI18n } from "@/i18n";
import { isImeEvent } from "@/lib/shortcutParser";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import { useCommandShortcutLabel } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import {
  buildQuickSwitcherItems,
  filterQuickSwitcherItems,
  nextQuickSwitcherIndex,
  type QuickSwitcherItem,
} from "./quickSwitcherModel";

interface QuickSwitcherProps {
  onClose: () => void;
  onChoose: (item: QuickSwitcherItem) => void;
}

export function QuickSwitcher({ onClose, onChoose }: QuickSwitcherProps) {
  const { t } = useI18n();
  const openRepos = useUiStore((s) => s.openRepos);
  const activeRepoId = useUiStore((s) => s.activeRepoId);
  const config = useRepoConfigStore((s) => s.config);
  const missingPaths = useRepoConfigStore((s) => s.missingPaths);
  const quickSwitchShortcut = useCommandShortcutLabel("repository.quickSwitch");
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const allItems = useMemo(
    () =>
      buildQuickSwitcherItems({
        openRepos,
        activeRepoId,
        config,
        missingPaths,
      }),
    [openRepos, activeRepoId, config, missingPaths],
  );
  const items = useMemo(
    () => filterQuickSwitcherItems(allItems, query),
    [allItems, query],
  );

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setSelectedIndex((current) => {
      if (items.length === 0) return 0;
      return Math.min(current, items.length - 1);
    });
  }, [items.length]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-quick-index="${selectedIndex}"]`,
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, items.length]);

  const choose = (item: QuickSwitcherItem | undefined) => {
    if (!item) return;
    onChoose(item);
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-start justify-center bg-overlay px-4 pt-[12vh]"
      role="presentation"
      data-tine-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("quickSwitcher.ariaLabel")}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl"
        onKeyDown={(event) => {
          if (isImeEvent(event)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-accent-icon" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(event) => {
              if (isImeEvent(event)) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelectedIndex((current) =>
                  nextQuickSwitcherIndex(current, 1, items.length),
                );
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelectedIndex((current) =>
                  nextQuickSwitcherIndex(current, -1, items.length),
                );
              } else if (event.key === "Home") {
                event.preventDefault();
                setSelectedIndex(0);
              } else if (event.key === "End") {
                event.preventDefault();
                setSelectedIndex(Math.max(0, items.length - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                choose(items[selectedIndex]);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              }
            }}
            placeholder={t("quickSwitcher.placeholder")}
            aria-label={t("quickSwitcher.searchAria")}
            className="min-w-0 flex-1 bg-transparent text-sm text-text-strong placeholder:text-text-faint outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={t("quickSwitcher.closeAria")}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          ref={listRef}
          role="listbox"
          aria-label={t("quickSwitcher.listAria")}
          className="max-h-[52vh] overflow-y-auto p-1.5"
        >
          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center text-text-faint">
              <FolderGit2 className="h-7 w-7 text-text-disabled" />
              <p className="font-medium text-text-secondary">
                {allItems.length === 0
                  ? t("quickSwitcher.emptyTitle")
                  : t("quickSwitcher.noMatchTitle")}
              </p>
              <p className="text-caption">
                {allItems.length === 0
                  ? quickSwitchShortcut
                    ? t("quickSwitcher.emptyHintWithShortcut", {
                        shortcut: quickSwitchShortcut,
                      })
                    : t("quickSwitcher.emptyHint")
                  : t("quickSwitcher.noMatchHint")}
              </p>
            </div>
          ) : (
            items.map((item, index) => {
              const selected = index === selectedIndex;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-quick-index={index}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => choose(item)}
                  className={`flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition ${
                    selected
                      ? "bg-selected text-text-strong"
                      : "text-text-secondary hover:bg-hover"
                  }`}
                >
                  <span className="mt-0.5 shrink-0">
                    {item.kind === "favorite" ? (
                      <Star className="h-3.5 w-3.5 text-warning-icon" />
                    ) : item.kind === "recent" ? (
                      <Clock className="h-3.5 w-3.5 text-text-faint" />
                    ) : (
                      <FolderGit2
                        className={`h-3.5 w-3.5 ${item.isCurrent ? "text-accent-icon" : "text-text-muted"}`}
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium text-text-strong">
                        {item.name}
                      </span>
                      {item.isCurrent && (
                        <span className="rounded border border-accent-border bg-accent-soft px-1 py-0.5 text-[9px] font-semibold tracking-wide text-accent-text uppercase">
                          {t("quickSwitcher.badgeCurrent")}
                        </span>
                      )}
                      {item.kind === "open" && !item.isCurrent && (
                        <span className="rounded border border-border bg-surface px-1 py-0.5 text-[9px] text-text-muted">
                          {t("quickSwitcher.badgeOpen")}
                        </span>
                      )}
                      {item.kind === "favorite" && (
                        <span className="rounded border border-warning-border bg-warning-soft px-1 py-0.5 text-[9px] text-warning-text">
                          {t("quickSwitcher.badgeFavorite")}
                        </span>
                      )}
                      {item.groupName && (
                        <span className="rounded border border-info-border bg-info-soft px-1 py-0.5 text-[9px] text-info-text">
                          {item.groupName}
                        </span>
                      )}
                      {item.missing && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-danger-border bg-danger-soft px-1 py-0.5 text-[9px] text-danger-text">
                          <AlertTriangle className="h-2.5 w-2.5" />
                          {t("quickSwitcher.badgeUnavailable")}
                        </span>
                      )}
                    </span>
                    <span
                      className="mt-0.5 block truncate font-mono text-micro text-text-faint"
                      title={item.path}
                    >
                      {item.path}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-chrome px-3 py-1.5 text-micro text-text-faint">
          <span>{t("quickSwitcher.footerHint")}</span>
          <span>{t("quickSwitcher.resultsCount", { count: items.length })}</span>
        </div>
      </div>
    </div>
  );
}
