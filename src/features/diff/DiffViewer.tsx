import { useVirtualRowLayout } from "@/lib/useVirtualRowLayout";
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
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { updateRepoRuntimeSurface } from "@/commands/commandContext";
import { useCommandHandlers } from "@/commands/commandRegistry";
import { statusBadgeMeta } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import {
  diffHunkRowHeight,
  diffLineNumberWidth,
  diffLineRowHeight,
} from "@/lib/layoutMetrics";
import { formatLfsBytes, formatLfsSizeDelta, formatShortLfsOid } from "@/lib/lfsModel";
import { isImeEvent } from "@/lib/shortcutParser";
import type { DiffLine, DiffTarget, FileDiff } from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import { usePatchControls } from "./usePatchControls";
import { selectable } from "./selection";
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
      return "bg-diff-add-bg text-diff-add-text";
    case "deletion":
      return "bg-diff-del-bg text-diff-del-text";
    case "noNewline":
      return "bg-surface-subtle text-text-faint italic";
    default:
      return "text-diff-context-text";
  }
}

function lineSign(kind: DiffLine["kind"]): { char: string; cls: string } {
  switch (kind) {
    case "addition":
      return { char: "+", cls: "text-diff-add-sign" };
    case "deletion":
      return { char: "-", cls: "text-diff-del-sign" };
    case "noNewline":
      return { char: "\\", cls: "text-diff-lineno" };
    default:
      return { char: " ", cls: "text-diff-lineno" };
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
  const codeFontSize = useSettingsStore((s) => s.appearance.codeFontSize);
  const uiFontSize = useSettingsStore((s) => s.appearance.uiFontSize);
  const lineHeight = diffLineRowHeight(codeFontSize);
  const hunkHeight = diffHunkRowHeight(codeFontSize, uiFontSize);
  const unifiedGutterWidth = diffLineNumberWidth(codeFontSize, false);
  const splitGutterWidth = diffLineNumberWidth(codeFontSize, true);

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
  const [focusedRowIndex, setFocusedRowIndex] = useState<number | null>(null);
  const [diffFocused, setDiffFocused] = useState(false);

  useEffect(() => {
    setFocusedRowIndex(null);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [keyStr, diffViewMode]);

  // Publish live diff snapshot metadata for Command Palette validation and context detection.
  useEffect(() => {
    updateRepoRuntimeSurface(repoId, {
      diffTargetKey: keyStr,
      diffPatchId: patch.patchId,
      diffSelectedLineCount: patch.count,
      diffSelection: patch.selection,
      diffIsStaged: patch.staged,
      diffEditable: patch.enabled,
    });
  }, [keyStr, patch.count, patch.selection, patch.enabled, patch.patchId, patch.staged, repoId]);

  useEffect(() => {
    return () => {
      updateRepoRuntimeSurface(repoId, {
        diffTargetKey: null,
        diffPatchId: null,
        diffSelectedLineCount: 0,
        diffSelection: null,
        diffIsStaged: false,
        diffEditable: false,
      });
    };
  }, [repoId]);

  const virtualizer = useVirtualizer({
    count: activeRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (idx) =>
      activeRows[idx]?.kind === "hunk" ? hunkHeight : lineHeight,
    overscan: 24,
  });

  useVirtualRowLayout(virtualizer, lineHeight, hunkHeight, activeRows);

  const handleDiffKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeEvent(event) || activeRows.length === 0) return;
    const el = event.target as HTMLElement | null;
    if (el && el.closest("button, input, textarea, select")) return;

    const current = focusedRowIndex ?? -1;
    const pageRows = Math.max(
      1,
      Math.floor((scrollRef.current?.clientHeight ?? 300) / lineHeight) - 1,
    );

    let next = -1;
    if (event.key === "ArrowDown") {
      next = current < 0 ? 0 : Math.min(activeRows.length - 1, current + 1);
    } else if (event.key === "ArrowUp") {
      next = current < 0 ? activeRows.length - 1 : Math.max(0, current - 1);
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = activeRows.length - 1;
    } else if (event.key === "PageDown") {
      next = Math.min(activeRows.length - 1, Math.max(0, current) + pageRows);
    } else if (event.key === "PageUp") {
      next = Math.max(0, (current < 0 ? 0 : current) - pageRows);
    } else if (
      (event.key === " " || event.code === "Space") &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      if (!patch.enabled) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const row = activeRows[current >= 0 ? current : 0];
      if (!row || row.kind === "hunk") return;
      if (row.kind === "line") {
        if (selectable(row.line)) {
          patch.toggle(row.hunkIndex, row.lineIndex, event.shiftKey);
        }
      } else {
        if (row.left && row.leftIndex !== null && selectable(row.left)) {
          patch.toggle(row.hunkIndex, row.leftIndex, event.shiftKey);
        }
        if (row.right && row.rightIndex !== null && selectable(row.right)) {
          patch.toggle(row.hunkIndex, row.rightIndex, event.shiftKey);
        }
      }
      return;
    }

    if (next < 0) return;
    event.preventDefault();
    setFocusedRowIndex(next);
    virtualizer.scrollToIndex(next, { align: "auto" });
  };

  const lineActionUnavailableReason = (action: "stage" | "unstage"): string => {
    if (history) return "Historical diffs are read-only.";
    if (!target || target.kind === "commitFile") {
      return "Open a working-tree file diff in Local Changes.";
    }
    if (diff?.lfsDiff) return "Line-level staging is unavailable for Git LFS pointer files.";
    if (diff?.isBinary) return "Line-level staging is unavailable for binary files.";
    if (!patch.enabled) return "Line actions are unavailable for this diff.";
    if (action === "stage" && patch.staged) {
      return "This diff is staged; use Unstage Selected Lines instead.";
    }
    if (action === "unstage" && !patch.staged) {
      return "This diff is unstaged; use Stage Selected Lines instead.";
    }
    if (patch.busy) return "A patch operation is already in progress.";
    if (patch.count === 0) {
      return "Select one or more changed lines in the diff first.";
    }
    return "Unavailable.";
  };

  useCommandHandlers(repoId, {
    "diff.viewUnified": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => setDiffViewMode("unified"),
    },
    "diff.viewSplit": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => setDiffViewMode("split"),
    },
    "diff.toggleViewMode": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () =>
        setDiffViewMode(diffViewMode === "unified" ? "split" : "unified"),
    },
    "diff.stageSelectedLines": {
      getAvailability: () =>
        !history && patch.enabled && !patch.staged && patch.count > 0 && !patch.busy
          ? { enabled: true, reason: null }
          : { enabled: false, reason: lineActionUnavailableReason("stage") },
      validateSnapshot: (snapshot) => {
        if (
          snapshot.diffPatchId !== patch.patchId ||
          snapshot.diffTargetKey !== keyStr ||
          patch.count === 0
        ) {
          return "The diff or line selection changed before staging could run.";
        }
        return null;
      },
      execute: () => patch.applySelected(),
    },
    "diff.unstageSelectedLines": {
      getAvailability: () =>
        !history && patch.enabled && patch.staged && patch.count > 0 && !patch.busy
          ? { enabled: true, reason: null }
          : { enabled: false, reason: lineActionUnavailableReason("unstage") },
      validateSnapshot: (snapshot) => {
        if (
          snapshot.diffPatchId !== patch.patchId ||
          snapshot.diffTargetKey !== keyStr ||
          patch.count === 0
        ) {
          return "The diff or line selection changed before unstaging could run.";
        }
        return null;
      },
      execute: () => patch.applySelected(),
    },
  });

  if (!target && !history) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-bg text-xs text-text-faint">
        <FileCode2 className="h-8 w-8 text-text-disabled" />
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
  const lineNumFontSize = `${Math.max(10, codeFontSize - 1)}px`;

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {/* Diff file header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-panel px-3 py-1.5 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {badge && (
            <span
              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-micro font-bold ${badge.className}`}
            >
              {badge.label}
            </span>
          )}
          <span
            className="truncate font-mono text-xs text-text"
            title={displayPath}
          >
            {displayPath}
          </span>
          {diff && !diff.isBinary && !diff.isTruncated && (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-caption">
              <span className="text-diff-add-sign">+{diff.additions}</span>
              <span className="text-diff-del-sign">-{diff.deletions}</span>
            </span>
          )}
          {history?.comparisonLabel && (
            <span
              className="hidden min-w-0 truncate rounded border border-border bg-surface px-1.5 py-0.5 text-micro text-text-muted sm:inline"
              title={history.comparisonLabel}
            >
              {history.comparisonLabel}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {hasFileActions && (
            <div className="flex items-center gap-0.5 rounded border border-border bg-surface-subtle p-0.5">
              {onOpenFileHistory && (
                <button
                  type="button"
                  onClick={onOpenFileHistory}
                  disabled={Boolean(historyDisabledReason)}
                  title={historyDisabledReason ?? "Open File History"}
                  aria-label="Open File History"
                  className="rounded p-1 text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-35"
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
                  className="rounded p-1 text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <User className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
          <div className="flex items-center gap-1 rounded border border-border bg-surface-subtle p-0.5 text-caption">
            <button
              type="button"
              onClick={() => setDiffViewMode("unified")}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                diffViewMode === "unified"
                  ? "bg-segment-active font-medium text-text-strong shadow-xs"
                  : "text-text-muted hover:text-text-strong"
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
                  ? "bg-segment-active font-medium text-text-strong shadow-xs"
                  : "text-text-muted hover:text-text-strong"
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
          <p className="px-3 py-1 text-caption text-text-muted">
            Line actions are unavailable for this file. Use the file list instead.
          </p>
        )}

      {/* LFS pointer metadata card */}
      {diff?.lfsDiff && (
        <div className="shrink-0 border-b border-info-border bg-info-soft px-3 py-2 text-caption">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-micro font-semibold text-info-text">
                Git LFS Pointer Diff
              </span>
              {diff.lfsDiff.sizeDelta !== null && (
                <span className="font-mono text-text-secondary">
                  Delta: {formatLfsSizeDelta(diff.lfsDiff.sizeDelta)}
                </span>
              )}
              {diff.lfsDiff.currentCached !== null &&
                diff.lfsDiff.currentCached !== undefined && (
                  <span
                    className={
                      diff.lfsDiff.currentCached
                        ? "text-success-text"
                        : "text-warning-text"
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
              className="rounded border border-border-strong bg-control-bg px-2 py-0.5 text-micro text-text-secondary hover:bg-control-hover hover:text-text-strong"
            >
              {showRawLfsDiff ? "Hide Raw Pointer Diff" : "Show Raw Pointer Diff"}
            </button>
          </div>
          <dl className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-1 font-mono text-micro sm:grid-cols-2">
            <div>
              <dt className="text-text-faint">Previous</dt>
              <dd className="text-text-secondary">
                {formatShortLfsOid(diff.lfsDiff.previousOid, 16)} ·{" "}
                {formatLfsBytes(diff.lfsDiff.previousSize)}
              </dd>
            </div>
            <div>
              <dt className="text-text-faint">Current</dt>
              <dd className="text-success-text">
                {formatShortLfsOid(diff.lfsDiff.currentOid, 16)} ·{" "}
                {formatLfsBytes(diff.lfsDiff.currentSize)}
              </dd>
            </div>
          </dl>
          {diff.lfsDiff.note && (
            <p className="mt-1 text-micro text-warning-text">{diff.lfsDiff.note}</p>
          )}
        </div>
      )}

      {/* Diff body */}
      <div
        ref={scrollRef}
        tabIndex={0}
        data-tine-context="diff-viewer"
        onFocus={() => setDiffFocused(true)}
        onBlur={() => setDiffFocused(false)}
        onKeyDown={handleDiffKeyDown}
        style={{ fontSize: "var(--tine-code-font-size)" }}
        className={
          diff?.lfsDiff && !showRawLfsDiff
            ? "hidden"
            : "min-h-0 flex-1 overflow-auto font-mono outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring"
        }
      >
        {isLoading ? (
          <div className="flex h-full items-center justify-center gap-2 font-sans text-xs text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
            Loading diff...
          </div>
        ) : error ? (
          <div className="p-4 font-sans text-xs text-danger-text">
            Failed to load diff:{" "}
            {String((error as { message?: string }).message ?? error)}
          </div>
        ) : !diff ? null : diff.isBinary ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 font-sans text-xs text-text-muted">
            <FileWarning className="h-8 w-8 text-text-disabled" />
            <p className="font-medium text-text">Binary file</p>
            <p className="text-text-faint">
              {diff.totalBytes > 0
                ? `Size: ${formatBytes(diff.totalBytes)} · Preview unavailable`
                : "Binary file differs — text preview unavailable"}
            </p>
          </div>
        ) : diff.isTruncated && activeRows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 font-sans text-xs text-text-muted">
            <AlertTriangle className="h-8 w-8 text-warning-icon" />
            <p className="font-medium text-text">
              Large diff ({formatBytes(diff.totalBytes)}) folded to keep the UI
              responsive
            </p>
            <button
              type="button"
              onClick={loadFull}
              disabled={history?.forceLarge}
              className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text-strong hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {history?.forceLarge ? "Loaded at safety limit" : "Load Full Diff Anyway"}
            </button>
          </div>
        ) : activeRows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 font-sans text-xs text-text-faint">
            <p>No textual line changes.</p>
            {diff.rawHeaders.length > 0 && (
              <pre className="mt-1 max-w-xl overflow-x-auto rounded border border-border bg-surface-subtle p-2 font-mono text-caption text-text-muted">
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
                      fontSize: lineNumFontSize,
                    }}
                    className="flex items-center border-y border-border bg-diff-hunk-bg px-3 text-diff-hunk-text select-none"
                  >
                    <span className="mr-auto truncate">{item.header}</span>
                    {!history && patch.hunk(item.hunkIndex)}
                  </div>
                );
              }

              if (item.kind === "line") {
                const { line } = item;
                const sign = lineSign(line.kind);
                const isCursor = diffFocused && focusedRowIndex === vRow.index;
                return (
                  <div
                    key={item.key}
                    data-tine-diff-row={vRow.index}
                    onClick={() => setFocusedRowIndex(vRow.index)}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      lineHeight: `${lineHeight}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className={`flex items-center ${lineBgClass(line.kind)} ${patch.selected(item.hunkIndex, item.lineIndex) ? "ring-1 ring-inset ring-diff-selected-ring bg-diff-selected-bg" : ""} ${isCursor ? "outline outline-1 -outline-offset-1 outline-accent" : ""}`}
                  >
                    {!history && patch.gutter(item.hunkIndex, item.lineIndex, line)}
                    <span
                      style={{ width: unifiedGutterWidth, fontSize: lineNumFontSize }}
                      className="shrink-0 pr-2 text-right text-diff-lineno select-none"
                    >
                      {line.oldLineNo ?? ""}
                    </span>
                    <span
                      style={{ width: unifiedGutterWidth, fontSize: lineNumFontSize }}
                      className="shrink-0 border-r border-border-subtle pr-2 text-right text-diff-lineno select-none"
                    >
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
              const isCursor = diffFocused && focusedRowIndex === vRow.index;
              return (
                <div
                  key={item.key}
                  data-tine-diff-row={vRow.index}
                  onClick={() => setFocusedRowIndex(vRow.index)}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    lineHeight: `${lineHeight}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`grid grid-cols-2 ${isCursor ? "outline outline-1 -outline-offset-1 outline-accent" : ""}`}
                >
                  <div
                    className={`flex min-w-0 items-center border-r border-border ${
                      left ? lineBgClass(left.kind) : "bg-diff-empty-bg"
                    } ${patch.selected(item.hunkIndex, item.leftIndex) ? "ring-1 ring-inset ring-diff-selected-ring bg-diff-selected-bg" : ""}`}
                  >
                    {!history && patch.gutter(item.hunkIndex, item.leftIndex, left)}
                    <span
                      style={{ width: splitGutterWidth, fontSize: lineNumFontSize }}
                      className="shrink-0 border-r border-border-subtle pr-2 text-right text-diff-lineno select-none"
                    >
                      {left?.oldLineNo ?? ""}
                    </span>
                    <span
                      style={{ fontSize: lineNumFontSize }}
                      className="w-4 shrink-0 text-center select-none"
                    >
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
                      right ? lineBgClass(right.kind) : "bg-diff-empty-bg"
                    } ${patch.selected(item.hunkIndex, item.rightIndex) ? "ring-1 ring-inset ring-diff-selected-ring bg-diff-selected-bg" : ""}`}
                  >
                    {!history && patch.gutter(item.hunkIndex, item.rightIndex, right)}
                    <span
                      style={{ width: splitGutterWidth, fontSize: lineNumFontSize }}
                      className="shrink-0 border-r border-border-subtle pr-2 text-right text-diff-lineno select-none"
                    >
                      {right?.newLineNo ?? ""}
                    </span>
                    <span
                      style={{ fontSize: lineNumFontSize }}
                      className="w-4 shrink-0 text-center select-none"
                    >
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
        <div className="flex shrink-0 items-center justify-between border-t border-warning-border bg-warning-soft px-3 py-1.5 font-sans text-xs text-warning-text">
          <span>
            {history
              ? "Historical diff is truncated at the configured safety limit."
              : "Output truncated at 20,000 lines for responsiveness."}
          </span>
          <button
            type="button"
            onClick={loadFull}
            disabled={history?.forceLarge}
            className="rounded border border-warning-border bg-surface px-2 py-0.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {history?.forceLarge ? "Loaded" : "Load Full Diff"}
          </button>
        </div>
      )}
    </div>
  );
}
