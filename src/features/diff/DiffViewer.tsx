import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangle,
  Columns2,
  FileCode2,
  FileWarning,
  History as HistoryIcon,
  Loader2,
  Rows3,
  User,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { statusBadgeMeta } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import { formatLfsBytes, formatLfsSizeDelta, formatShortLfsOid } from "@/lib/lfsModel";
import type { DiffLine, DiffTarget, FileDiff } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import { usePatchControls } from "./usePatchControls";
import { buildSplitRows, buildUnifiedRows } from "./diffRows";

export interface DiffViewerHistorySource {
  key?: string;
  diff: FileDiff | undefined;
  isLoading: boolean;
  error: unknown;
  forceLarge: boolean;
  onForceLarge: () => void;
  comparisonLabel?: string | null;
}

interface DiffViewerProps {
  repoId: string;
  target: DiffTarget | null;
  emptyMessage?: string;
  /** Read-only historical diff source. Disables fetching and all patch controls. */
  history?: DiffViewerHistorySource;
  onOpenFileHistory?: () => void;
  onOpenBlame?: () => void;
  historyDisabledReason?: string | null;
  blameDisabledReason?: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function lineBgClass(kind: DiffLine["kind"]): string {
  switch (kind) {
    case "addition":
      return "bg-emerald-500/12 text-emerald-100";
    case "deletion":
      return "bg-rose-500/12 text-rose-100";
    case "noNewline":
      return "bg-slate-900/80 text-slate-500 italic";
    default:
      return "text-slate-300";
  }
}

function lineSign(kind: DiffLine["kind"]): { char: string; cls: string } {
  switch (kind) {
    case "addition":
      return { char: "+", cls: "text-emerald-400" };
    case "deletion":
      return { char: "-", cls: "text-rose-400" };
    case "noNewline":
      return { char: "\\", cls: "text-slate-600" };
    default:
      return { char: " ", cls: "text-slate-600" };
  }
}

function targetKey(target: DiffTarget | null): string {
  if (!target) return "none";
  if (target.kind === "commitFile") {
    return `${target.kind}:${target.oid}:${target.path}:${target.oldPath ?? ""}:${target.parentIndex ?? 0}`;
  }
  return `${target.kind}:${target.path}`;
}

export function DiffViewer({
  repoId,
  target,
  emptyMessage = "Select a file to inspect its diff.",
  history,
  onOpenFileHistory,
  onOpenBlame,
  historyDisabledReason,
  blameDisabledReason,
}: DiffViewerProps) {
  const diffViewMode = useUiStore(
    (s) => s.workspaces[repoId]?.diffViewMode ?? "unified",
  );
  const setDiffViewMode = (mode: "unified" | "split") =>
    useUiStore.getState().updateWorkspace(repoId, { diffViewMode: mode });

  const keyStr = history?.key ?? targetKey(target);
  const [forceLargeForKey, setForceLargeForKey] = useState<string | null>(null);
  const [rawLfsDiffForKey, setRawLfsDiffForKey] = useState<string | null>(null);
  const showRawLfsDiff = rawLfsDiffForKey === keyStr;
  const internalForceLarge = forceLargeForKey === keyStr;
  const forceLarge = history ? history.forceLarge : internalForceLarge;
  const loadFull = () => {
    if (history) history.onForceLarge();
    else setForceLargeForKey(keyStr);
  };

  const query = useQuery({
    queryKey: ["repo", repoId, "diff", keyStr, forceLarge],
    queryFn: () => ipc.getFileDiff(repoId, target!, forceLarge),
    enabled: !history && Boolean(target) && ipc.isDesktop(),
    staleTime: 10_000,
  });
  const diff = history ? history.diff : query.data;
  const isLoading = history ? history.isLoading : query.isLoading;
  const error = history ? history.error : query.error;

  const patch = usePatchControls(
    repoId,
    history ? null : target,
    error ? undefined : diff,
    Boolean(history),
  );

  const unifiedRows = useMemo(
    () => (diff && diffViewMode === "unified" ? buildUnifiedRows(diff.hunks) : []),
    [diff, diffViewMode],
  );

  const splitRows = useMemo(
    () => (diff && diffViewMode === "split" ? buildSplitRows(diff.hunks) : []),
    [diff, diffViewMode],
  );

  const activeRows = diffViewMode === "unified" ? unifiedRows : splitRows;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [keyStr, diffViewMode]);

  const virtualizer = useVirtualizer({
    count: activeRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (idx) => (activeRows[idx]?.kind === "hunk" ? 28 : 21),
    overscan: 24,
  });

  if (!target && !history) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-[var(--tine-bg)] text-xs text-slate-500">
        <FileCode2 className="h-8 w-8 text-slate-700" />
        <p>{emptyMessage}</p>
      </div>
    );
  }

  const displayPath =
    diff?.oldPath && diff?.newPath && diff.oldPath !== diff.newPath
      ? `${diff.oldPath} → ${diff.newPath}`
      : (diff?.newPath ?? diff?.oldPath ?? target?.path ?? history?.key ?? "");

  const badge = diff ? statusBadgeMeta(diff.status) : null;
  const hasFileActions = Boolean(onOpenFileHistory || onOpenBlame);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--tine-bg)]">
      {/* Diff file header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[var(--tine-panel)] px-3 py-1.5 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {badge && (
            <span
              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-bold ${badge.className}`}
            >
              {badge.label}
            </span>
          )}
          <span
            className="truncate font-mono text-[12px] text-slate-200"
            title={displayPath}
          >
            {displayPath}
          </span>
          {diff && !diff.isBinary && !diff.isTruncated && (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
              <span className="text-emerald-400">+{diff.additions}</span>
              <span className="text-rose-400">-{diff.deletions}</span>
            </span>
          )}
          {history?.comparisonLabel && (
            <span
              className="hidden min-w-0 truncate rounded border border-slate-700/70 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400 sm:inline"
              title={history.comparisonLabel}
            >
              {history.comparisonLabel}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {hasFileActions && (
            <div className="flex items-center gap-0.5 rounded border border-slate-700/80 bg-slate-900 p-0.5">
              {onOpenFileHistory && (
                <button
                  type="button"
                  onClick={onOpenFileHistory}
                  disabled={Boolean(historyDisabledReason)}
                  title={historyDisabledReason ?? "Open File History"}
                  aria-label="Open File History"
                  className="rounded p-1 text-slate-300 transition hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <HistoryIcon className="h-3.5 w-3.5" />
                </button>
              )}
              {onOpenBlame && (
                <button
                  type="button"
                  onClick={onOpenBlame}
                  disabled={Boolean(blameDisabledReason)}
                  title={blameDisabledReason ?? "Blame this file"}
                  aria-label="Blame this file"
                  className="rounded p-1 text-slate-300 transition hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <User className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
          <div className="flex items-center gap-1 rounded border border-slate-700/80 bg-slate-900 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setDiffViewMode("unified")}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                diffViewMode === "unified"
                  ? "bg-slate-700 font-medium text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Unified diff view"
            >
              <Rows3 className="h-3 w-3" />
              Unified
            </button>
            <button
              type="button"
              onClick={() => setDiffViewMode("split")}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                diffViewMode === "split"
                  ? "bg-slate-700 font-medium text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Side-by-side diff view"
            >
              <Columns2 className="h-3 w-3" />
              Split
            </button>
          </div>
        </div>
      </div>

      {!history && !diff?.lfsDiff && patch.toolbar}
      {!history && !diff?.lfsDiff && patch.dialog}
      {!history &&
        target &&
        target.kind !== "commitFile" &&
        diff &&
        !diff.lfsDiff &&
        !diff.patchId &&
        !diff.isTruncated &&
        diff.hunks.length > 0 && (
          <p className="px-3 py-1 text-[11px] text-slate-400">
            Line actions are unavailable for this file. Use the file list instead.
          </p>
        )}

      {/* LFS pointer metadata card */}
      {diff?.lfsDiff && (
        <div className="shrink-0 border-b border-sky-500/30 bg-sky-950/20 px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                Git LFS Pointer Diff
              </span>
              {diff.lfsDiff.sizeDelta !== null && (
                <span className="font-mono text-slate-300">
                  Delta: {formatLfsSizeDelta(diff.lfsDiff.sizeDelta)}
                </span>
              )}
              {diff.lfsDiff.currentCached !== null &&
                diff.lfsDiff.currentCached !== undefined && (
                  <span
                    className={
                      diff.lfsDiff.currentCached
                        ? "text-emerald-300"
                        : "text-amber-300"
                    }
                  >
                    {diff.lfsDiff.currentCached
                      ? "Current object cached"
                      : "Current object missing locally"}
                  </span>
                )}
            </div>
            <button
              type="button"
              onClick={() =>
                setRawLfsDiffForKey((prev) => (prev === keyStr ? null : keyStr))
              }
              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:text-white"
            >
              {showRawLfsDiff ? "Hide Raw Pointer Diff" : "Show Raw Pointer Diff"}
            </button>
          </div>
          <dl className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-1 font-mono text-[10px] sm:grid-cols-2">
            <div>
              <dt className="text-slate-500">Previous</dt>
              <dd className="text-slate-300">
                {formatShortLfsOid(diff.lfsDiff.previousOid, 16)} ·{" "}
                {formatLfsBytes(diff.lfsDiff.previousSize)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Current</dt>
              <dd className="text-emerald-200">
                {formatShortLfsOid(diff.lfsDiff.currentOid, 16)} ·{" "}
                {formatLfsBytes(diff.lfsDiff.currentSize)}
              </dd>
            </div>
          </dl>
          {diff.lfsDiff.note && (
            <p className="mt-1 text-[10px] text-amber-200">{diff.lfsDiff.note}</p>
          )}
        </div>
      )}

      {/* Diff body */}
      <div
        ref={scrollRef}
        className={
          diff?.lfsDiff && !showRawLfsDiff
            ? "hidden"
            : "min-h-0 flex-1 overflow-auto font-mono text-[12px]"
        }
      >
        {isLoading ? (
          <div className="flex h-full items-center justify-center gap-2 font-sans text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            Loading diff...
          </div>
        ) : error ? (
          <div className="p-4 font-sans text-xs text-rose-300">
            Failed to load diff:{" "}
            {String((error as { message?: string }).message ?? error)}
          </div>
        ) : !diff ? null : diff.isBinary ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 font-sans text-xs text-slate-400">
            <FileWarning className="h-8 w-8 text-slate-600" />
            <p className="font-medium text-slate-200">Binary file</p>
            <p className="text-slate-500">
              {diff.totalBytes > 0
                ? `Size: ${formatBytes(diff.totalBytes)} · Preview unavailable`
                : "Binary file differs — text preview unavailable"}
            </p>
          </div>
        ) : diff.isTruncated && activeRows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 font-sans text-xs text-slate-400">
            <AlertTriangle className="h-8 w-8 text-amber-400" />
            <p className="font-medium text-slate-200">
              Large diff ({formatBytes(diff.totalBytes)}) folded to keep the UI
              responsive
            </p>
            <button
              type="button"
              onClick={loadFull}
              disabled={history?.forceLarge}
              className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {history?.forceLarge ? "Loaded at safety limit" : "Load Full Diff Anyway"}
            </button>
          </div>
        ) : activeRows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 font-sans text-xs text-slate-500">
            <p>No textual line changes.</p>
            {diff.rawHeaders.length > 0 && (
              <pre className="mt-1 max-w-xl overflow-x-auto rounded border border-slate-800 bg-slate-900/70 p-2 font-mono text-[11px] text-slate-400">
                {diff.rawHeaders.join("\n")}
              </pre>
            )}
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              minWidth: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vRow) => {
              const item = activeRows[vRow.index];
              if (item.kind === "hunk") {
                return (
                  <div
                    key={item.key}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className="flex items-center border-y border-slate-800/90 bg-sky-950/35 px-3 text-[11px] text-sky-300/90 select-none"
                  >
                    <span className="mr-auto truncate">{item.header}</span>
                    {!history && patch.hunk(item.hunkIndex)}
                  </div>
                );
              }

              if (item.kind === "line") {
                const { line } = item;
                const sign = lineSign(line.kind);
                return (
                  <div
                    key={item.key}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className={`flex items-center leading-[21px] ${lineBgClass(line.kind)} ${patch.selected(item.hunkIndex, item.lineIndex) ? "ring-1 ring-inset ring-sky-400/60 bg-sky-500/20" : ""}`}
                  >
                    {!history && patch.gutter(item.hunkIndex, item.lineIndex, line)}
                    <span className="w-11 shrink-0 pr-2 text-right text-[11px] text-slate-600 select-none">
                      {line.oldLineNo ?? ""}
                    </span>
                    <span className="w-11 shrink-0 border-r border-slate-800/70 pr-2 text-right text-[11px] text-slate-600 select-none">
                      {line.newLineNo ?? ""}
                    </span>
                    <span className={`w-5 shrink-0 text-center select-none ${sign.cls}`}>
                      {sign.char}
                    </span>
                    <span className="min-w-0 flex-1 pr-4 whitespace-pre">{line.content}</span>
                  </div>
                );
              }

              // Side-by-side split pair
              const left = item.left;
              const right = item.right;
              return (
                <div
                  key={item.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className="grid grid-cols-2 leading-[21px]"
                >
                  <div
                    className={`flex min-w-0 items-center border-r border-slate-800 ${
                      left ? lineBgClass(left.kind) : "bg-slate-950/60"
                    } ${patch.selected(item.hunkIndex, item.leftIndex) ? "ring-1 ring-inset ring-sky-400/60 bg-sky-500/20" : ""}`}
                  >
                    {!history && patch.gutter(item.hunkIndex, item.leftIndex, left)}
                    <span className="w-10 shrink-0 border-r border-slate-800/60 pr-2 text-right text-[11px] text-slate-600 select-none">
                      {left?.oldLineNo ?? ""}
                    </span>
                    <span className="w-4 shrink-0 text-center text-[11px] select-none">
                      {left ? (
                        <span className={lineSign(left.kind).cls}>
                          {lineSign(left.kind).char}
                        </span>
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate pr-2 whitespace-pre">
                      {left?.content ?? ""}
                    </span>
                  </div>

                  <div
                    className={`flex min-w-0 items-center ${
                      right ? lineBgClass(right.kind) : "bg-slate-950/60"
                    } ${patch.selected(item.hunkIndex, item.rightIndex) ? "ring-1 ring-inset ring-sky-400/60 bg-sky-500/20" : ""}`}
                  >
                    {!history && patch.gutter(item.hunkIndex, item.rightIndex, right)}
                    <span className="w-10 shrink-0 border-r border-slate-800/60 pr-2 text-right text-[11px] text-slate-600 select-none">
                      {right?.newLineNo ?? ""}
                    </span>
                    <span className="w-4 shrink-0 text-center text-[11px] select-none">
                      {right ? (
                        <span className={lineSign(right.kind).cls}>
                          {lineSign(right.kind).char}
                        </span>
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate pr-2 whitespace-pre">
                      {right?.content ?? ""}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {diff?.isTruncated && activeRows.length > 0 && (
        <div className="flex shrink-0 items-center justify-between border-t border-amber-500/30 bg-amber-950/30 px-3 py-1.5 font-sans text-xs text-amber-200">
          <span>
            {history
              ? "Historical diff is truncated at the configured safety limit."
              : "Output truncated at 20,000 lines for responsiveness."}
          </span>
          <button
            type="button"
            onClick={loadFull}
            disabled={history?.forceLarge}
            className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {history?.forceLarge ? "Loaded" : "Load Full Diff"}
          </button>
        </div>
      )}
    </div>
  );
}
