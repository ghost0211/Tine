import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Clock,
  FolderGit2,
  Search,
  Star,
  X,
} from "lucide-react";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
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
  const openRepos = useUiStore((s) => s.openRepos);
  const activeRepoId = useUiStore((s) => s.activeRepoId);
  const config = useRepoConfigStore((s) => s.config);
  const missingPaths = useRepoConfigStore((s) => s.missingPaths);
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
      className="fixed inset-0 z-[65] flex items-start justify-center bg-black/55 px-4 pt-[12vh]"
      role="presentation"
      data-tine-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick repository switcher"
        className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-700 bg-[var(--tine-panel)] text-xs text-slate-200 shadow-2xl"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-emerald-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(event) => {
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
            placeholder="Search repositories by name, path or group..."
            aria-label="Search repositories"
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 placeholder-slate-500 outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick switcher"
            className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          ref={listRef}
          role="listbox"
          aria-label="Repositories"
          className="max-h-[52vh] overflow-y-auto p-1.5"
        >
          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center text-slate-500">
              <FolderGit2 className="h-7 w-7 text-slate-700" />
              <p className="font-medium text-slate-300">
                {allItems.length === 0
                  ? "No repositories yet"
                  : "No matching repositories"}
              </p>
              <p className="text-[11px]">
                {allItems.length === 0
                  ? "Open a repository first, then use Ctrl+K to switch quickly."
                  : "Try a repository name or part of its path."}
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
                      ? "bg-emerald-500/15 text-white"
                      : "text-slate-300 hover:bg-slate-800/70"
                  }`}
                >
                  <span className="mt-0.5 shrink-0">
                    {item.kind === "favorite" ? (
                      <Star className="h-3.5 w-3.5 text-amber-400" />
                    ) : item.kind === "recent" ? (
                      <Clock className="h-3.5 w-3.5 text-slate-500" />
                    ) : (
                      <FolderGit2
                        className={`h-3.5 w-3.5 ${item.isCurrent ? "text-emerald-400" : "text-slate-400"}`}
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium text-slate-100">
                        {item.name}
                      </span>
                      {item.isCurrent && (
                        <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold tracking-wide text-emerald-200 uppercase">
                          Current
                        </span>
                      )}
                      {item.kind === "open" && !item.isCurrent && (
                        <span className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[9px] text-slate-400">
                          Open
                        </span>
                      )}
                      {item.kind === "favorite" && (
                        <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1 py-0.5 text-[9px] text-amber-200">
                          Favorite
                        </span>
                      )}
                      {item.groupName && (
                        <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1 py-0.5 text-[9px] text-sky-200">
                          {item.groupName}
                        </span>
                      )}
                      {item.missing && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-rose-500/35 bg-rose-500/10 px-1 py-0.5 text-[9px] text-rose-200">
                          <AlertTriangle className="h-2.5 w-2.5" />
                          Unavailable
                        </span>
                      )}
                    </span>
                    <span
                      className="mt-0.5 block truncate font-mono text-[10px] text-slate-500"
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

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-800 bg-slate-950/50 px-3 py-1.5 text-[10px] text-slate-500">
          <span>↑↓ Navigate · Enter Open / Activate · Esc Close</span>
          <span>{items.length} result{items.length === 1 ? "" : "s"}</span>
        </div>
      </div>
    </div>
  );
}
