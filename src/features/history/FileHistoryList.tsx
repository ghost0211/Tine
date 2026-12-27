import { useVirtualRowLayout } from "@/lib/useVirtualRowLayout";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Copy,
  ExternalLink,
  FileDiff,
  FileText,
  History as HistoryIcon,
  User,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useI18n } from "@/i18n";
import { formatCommitTime, formatExactDate, statusBadgeMeta } from "@/lib/format";
import { historyListRowHeight } from "@/lib/layoutMetrics";
import type { FileHistoryEntry } from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";
import { FileContextMenu, type FileContextMenuItem } from "./FileContextMenu";
import {
  historyEntryKey,
  historyEntryPathLabel,
  historyEntryStatusLabel,
  type HistoryTab,
} from "./historyModel";

export const HISTORY_ROW_HEIGHT = 58;

interface FileHistoryListProps {
  entries: FileHistoryEntry[];
  selectedOid: string | null;
  selectedPath: string | null;
  isLoading: boolean;
  error: unknown;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  onSelect: (entry: FileHistoryEntry) => void;
  onSetTab: (entry: FileHistoryEntry, tab: HistoryTab) => void;
  onShowCommit: (oid: string) => void;
  onCopySha: (oid: string) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  onScrollTop?: (scrollTop: number) => void;
  emptyMessage?: string;
}

export function FileHistoryList({
  entries,
  selectedOid,
  selectedPath,
  isLoading,
  error,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  onSelect,
  onSetTab,
  onShowCommit,
  onCopySha,
  scrollRef,
  onScrollTop,
  emptyMessage,
}: FileHistoryListProps) {
  const { t } = useI18n();
  const resolvedEmptyMessage = emptyMessage ?? t("history.emptyDefault");
  const [menu, setMenu] = useState<{
    entry: FileHistoryEntry;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    setMenu(null);
  }, [entries]);

  const uiFontSize = useSettingsStore((s) => s.appearance.uiFontSize);
  const rowHeight = historyListRowHeight(uiFontSize);

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  });

  useVirtualRowLayout(virtualizer, rowHeight);
  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1];
    if (!last) return;
    if (last.index >= entries.length - 6 && hasNextPage && !isFetchingNextPage) {
      onLoadMore();
    }
  }, [virtualItems, entries.length, hasNextPage, isFetchingNextPage, onLoadMore]);

  const selectedIndex = useMemo(
    () =>
      entries.findIndex(
        (entry) => entry.oid === selectedOid && entry.path === selectedPath,
      ),
    [entries, selectedOid, selectedPath],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (entries.length === 0) return;
    let next = selectedIndex;
    if (event.key === "ArrowDown") next = selectedIndex < 0 ? 0 : Math.min(entries.length - 1, selectedIndex + 1);
    else if (event.key === "ArrowUp") next = selectedIndex < 0 ? entries.length - 1 : Math.max(0, selectedIndex - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = entries.length - 1;
    else return;
    event.preventDefault();
    const entry = entries[next];
    onSelect(entry);
    virtualizer.scrollToIndex(next, { align: "auto" });
  };

  const menuItems: FileContextMenuItem[] = useMemo(() => {
    if (!menu) return [];
    const entry = menu.entry;
    return [
      {
        id: "copy-sha",
        label: t("history.menu.copyFullSha"),
        description: entry.oid,
        icon: <Copy className="h-3.5 w-3.5" />,
        onSelect: () => onCopySha(entry.oid),
      },
      {
        id: "show-commit",
        label: t("history.menu.showCommit"),
        description: `${entry.shortOid} · ${entry.subject || t("common.noSubject")}`,
        icon: <ExternalLink className="h-3.5 w-3.5" />,
        onSelect: () => onShowCommit(entry.oid),
      },
      {
        id: "changes",
        label: t("history.menu.viewChanges"),
        description: t("history.menu.viewChangesDesc", {
          path: historyEntryPathLabel(entry),
        }),
        icon: <FileDiff className="h-3.5 w-3.5" />,
        onSelect: () => onSetTab(entry, "changes"),
      },
      {
        id: "file",
        label: entry.fileExists
          ? t("history.menu.viewFullFile")
          : t("history.menu.fileDeleted"),
        description: historyEntryPathLabel(entry),
        icon: <FileText className="h-3.5 w-3.5" />,
        disabledReason: entry.fileExists
          ? null
          : t("history.menu.fileDeletedReason"),
        onSelect: () => {
          onSelect(entry);
          onSetTab(entry, "file");
        },
      },
      {
        id: "blame",
        label: t("history.menu.blameVersion"),
        description: `${entry.shortOid} · ${entry.path}`,
        icon: <User className="h-3.5 w-3.5" />,
        disabledReason: entry.fileExists
          ? null
          : t("history.menu.blameDeletedReason"),
        onSelect: () => onSetTab(entry, "blame"),
      },
    ];
  }, [menu, onCopySha, onSelect, onSetTab, onShowCommit, t]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div
        ref={scrollRef}
        role="listbox"
        aria-label={t("history.listAria")}
        aria-activedescendant={
          selectedIndex >= 0 ? `history-entry-${selectedIndex}` : undefined
        }
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onScroll={(event) => onScrollTop?.(event.currentTarget.scrollTop)}
        className="min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-focus-ring focus-visible:ring-inset"
      >
        {isLoading ? (
          <div className="flex h-full items-center justify-center gap-2 px-3 text-xs text-text-muted">
            {t("history.loading")}
          </div>
        ) : error ? (
          <div className="p-3 text-xs text-danger-text">
            {t("history.loadFailed", {
              message: String((error as { message?: string }).message ?? error),
            })}
          </div>
        ) : entries.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-text-faint">
            <HistoryIcon className="h-7 w-7 text-text-disabled" />
            <p>{resolvedEmptyMessage}</p>
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualItems.map((vRow) => {
              const entry = entries[vRow.index];
              const selected = vRow.index === selectedIndex;
              const badge = statusBadgeMeta(entry.status);
              const pathLabel = historyEntryPathLabel(entry);
              const statusLabel = historyEntryStatusLabel(entry.status, t);
              return (
                <div
                  key={`${historyEntryKey(entry)}-${vRow.index}`}
                  id={`history-entry-${vRow.index}`}
                  role="option"
                  aria-selected={selected}
                  title={`${entry.shortOid} · ${entry.subject}\n${entry.authorName} · ${formatExactDate(entry.commitTime)}\n${statusLabel} · ${pathLabel}`}
                  onClick={() => {
                    scrollRef.current?.focus({ preventScroll: true });
                    onSelect(entry);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setMenu({ entry, x: event.clientX, y: event.clientY });
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${rowHeight}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`flex cursor-pointer flex-col justify-center gap-0.5 border-b border-l-2 border-border-subtle px-2.5 text-xs transition-colors select-none ${
                    selected
                      ? "border-l-accent bg-selected text-text-strong"
                      : "border-l-transparent text-text-secondary hover:bg-hover"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 font-mono text-caption font-semibold text-accent-text">
                      {entry.shortOid}
                    </span>
                    <span
                      title={statusLabel}
                      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-micro font-bold ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-text-strong">
                      {entry.subject || t("common.noCommitMessage")}
                    </span>
                    <span
                      className="shrink-0 text-micro text-text-faint"
                      title={formatExactDate(entry.commitTime)}
                    >
                      {formatCommitTime(entry.commitTime)}
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-2 text-caption text-text-muted">
                    <span className="max-w-[45%] truncate" title={`${entry.authorName} <${entry.authorEmail}>`}>
                      {entry.authorName}
                    </span>
                    {entry.isBinary ? (
                      <span className="ml-auto shrink-0 font-mono text-micro text-text-faint">
                        {t("common.binaryShort")}
                      </span>
                    ) : (
                      <span className="ml-auto flex shrink-0 items-center gap-1 font-mono text-micro">
                        {entry.additions ? (
                          <span className="text-diff-add-sign">+{entry.additions}</span>
                        ) : null}
                        {entry.deletions ? (
                          <span className="text-diff-del-sign">-{entry.deletions}</span>
                        ) : null}
                      </span>
                    )}
                  </div>
                  <div
                    className="truncate font-mono text-micro text-text-faint"
                    title={pathLabel}
                  >
                    {entry.origPath && entry.origPath !== entry.path
                      ? `${entry.origPath} → ${entry.path}`
                      : entry.path}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {(isFetchingNextPage || hasNextPage) && entries.length > 0 && (
        <div className="flex shrink-0 items-center justify-center border-t border-border-subtle py-1 text-caption text-text-faint">
          {isFetchingNextPage ? (
            t("history.loadingMore")
          ) : (
            <button
              type="button"
              onClick={onLoadMore}
              className="rounded px-2 py-0.5 hover:bg-hover hover:text-text-strong"
            >
              {t("common.loadMore")}
            </button>
          )}
        </div>
      )}
      {menu && (
        <FileContextMenu
          title={`${menu.entry.shortOid} · ${menu.entry.subject || t("common.noSubject")}`}
          subtitle={historyEntryPathLabel(menu.entry)}
          items={menuItems}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
