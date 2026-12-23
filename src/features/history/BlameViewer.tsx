import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangle,
  ChevronLeft,
  Loader2,
  RotateCcw,
  User,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeAppError } from "@/lib/ipc";
import { ipc } from "@/lib/ipc";
import type { BlameOptions } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import { BlameCommitPopover } from "./BlameCommitPopover";
import {
  blameOptionsKey,
  blameQueryKey,
  blameRowPalette,
  blameTargetKey,
  buildBlameRows,
  buildPreviousBlameRequest,
  describeBlameStatus,
  formatBytes,
  formatRevisionLabel,
  sameBlameCommit,
  shouldApplyAsyncResult,
  type BlameRow,
  type BlameTrailEntry,
  type BlameTarget,
  type HistoryWorkspace,
} from "./historyModel";
import { useHistoryStore } from "./historyStore";

const ROW_HEIGHT = 22;
const COL_AUTHOR = 86;
const COL_DATE = 68;
const COL_COMMIT = 60;
const COL_LINE = 36;
const META_WIDTH = COL_AUTHOR + COL_DATE + COL_COMMIT + COL_LINE;

const OPTION_LABELS: { key: keyof BlameOptions; label: string; title: string }[] = [
  {
    key: "ignoreWhitespace",
    label: "-w",
    title: "Ignore whitespace-only changes (git blame -w)",
  },
  {
    key: "detectMoved",
    label: "-M",
    title: "Detect moved lines within the file (git blame -M); slower on large histories",
  },
  {
    key: "detectCopied",
    label: "-C",
    title: "Detect copied lines across files (git blame -C); can be expensive, disabled by default",
  },
];

function targetDescription(target: BlameTarget): { label: string; title: string } {
  if (target.mode === "worktree") {
    return { label: `Working tree · ${target.path}`, title: `Working tree blame for ${target.path}` };
  }
  return {
    label: `Blame at ${target.oid.slice(0, 7)} · ${target.path}`,
    title: `Blame of ${target.path} in commit ${target.oid}`,
  };
}

interface BlameViewerProps {
  repoId: string;
  workspace: HistoryWorkspace;
  worktreeHeadOid: string | null;
  onShowCommit: (oid: string) => void;
  onShowFileHistory: (row: BlameRow) => void;
  onShowChanges: (row: BlameRow) => void;
  onResetToSelected: () => void;
}

export function BlameViewer({
  repoId,
  workspace,
  worktreeHeadOid,
  onShowCommit,
  onShowFileHistory,
  onShowChanges,
  onResetToSelected,
}: BlameViewerProps) {
  const target = workspace.blameTarget;
  const targetKey = blameTargetKey(target);
  const [hoverCommitKey, setHoverCommitKey] = useState<string | null>(null);
  const [popover, setPopover] = useState<{
    rowIndex: number;
    x: number;
    y: number;
  } | null>(null);
  const [previousBusy, setPreviousBusy] = useState(false);
  const previousSeqRef = useRef(0);
  const restoreKeyRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const latestBlameScrollRef = useRef(workspace.blameScrollTop);

  const patch = (updater: Partial<HistoryWorkspace>) => {
    useHistoryStore.getState().patch(repoId, workspace.id, updater);
  };

  const {
    data: result,
    isLoading,
    error,
  } = useQuery({
    queryKey: blameQueryKey(
      repoId,
      target ?? { mode: "worktree", path: "" },
      workspace.blameOptions,
      workspace.blameForceLarge,
      worktreeHeadOid,
    ),
    queryFn: ({ signal }) =>
      ipc.getFileBlame(
        repoId,
        {
          oid: target?.mode === "commit" ? target.oid : null,
          path: target?.path ?? "",
          options: workspace.blameOptions,
          forceLarge: workspace.blameForceLarge,
        },
        signal,
      ),
    enabled: Boolean(target) && ipc.isDesktop(),
    staleTime: target?.mode === "worktree" ? 5_000 : 5 * 60_000,
    gcTime: workspace.blameForceLarge ? 0 : 5 * 60_000,
  });

  const rows = useMemo(
    () => (result && result.status === "ok" ? buildBlameRows(result) : []),
    [result],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 28,
  });

  useEffect(() => () => {
    previousSeqRef.current += 1;
  }, [targetKey, workspace.blameOptions]);

  useEffect(() => {
    const workspaceId = workspace.id;
    const repo = repoId;
    return () => {
      useHistoryStore
        .getState()
        .patch(repo, workspaceId, {
          blameScrollTop: latestBlameScrollRef.current,
        });
    };
  }, [repoId, workspace.id]);

  useEffect(() => {
    setPopover(null);
    setHoverCommitKey(null);
  }, [targetKey, workspace.blameOptions, workspace.blameForceLarge]);

  useEffect(() => {
    if (!result || result.status !== "ok") return;
    const request = workspace.blameLineScrollRequest;
    if (request) {
      const index = rows.findIndex((row) => row.line.finalLineNo === request.line);
      if (index >= 0) {
        virtualizer.scrollToIndex(index, { align: "center" });
      }
      patch({ blameLineScrollRequest: null });
      return;
    }
    const restoreKey = `${targetKey}:${result.oid ?? ""}:${result.headOid ?? ""}:${result.lines.length}:${workspace.blameOptions ? blameOptionsKey(workspace.blameOptions) : ""}`;
    if (restoreKeyRef.current === restoreKey) return;
    restoreKeyRef.current = restoreKey;
    const top = workspace.blameScrollTop;
    if (top > 0) {
      window.requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = top;
      });
    }
  }, [
    result,
    rows,
    targetKey,
    workspace.blameLineScrollRequest,
    workspace.blameScrollTop,
    workspace.blameOptions,
    virtualizer,
  ]);

  useEffect(() => {
    if (!popover) return;
    if (!rows[popover.rowIndex]) setPopover(null);
  }, [popover, rows]);

  if (!target) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-[var(--tine-bg)] text-xs text-slate-500">
        <User className="h-8 w-8 text-slate-700" />
        <p>Select a history commit or open working tree blame.</p>
      </div>
    );
  }

  const jumpToTarget = (
    nextTarget: BlameTarget,
    options: {
      pushTrail?: boolean;
      line?: number | null;
      exact?: boolean;
      notice?: string | null;
      label?: string;
    } = {},
  ) => {
    const current = useHistoryStore.getState().workspace;
    if (!current || current.id !== workspace.id || current.repoId !== repoId) {
      return;
    }
    const currentTarget = current.blameTarget ?? target;
    let trail = current.blameTrail;
    if (options.pushTrail) {
      const entry: BlameTrailEntry = {
        target: currentTarget,
        selectedLine: current.blameSelectedLine,
        scrollTop: scrollRef.current?.scrollTop ?? current.blameScrollTop,
        label: options.label ?? targetDescription(currentTarget).label,
      };
      trail = [...trail, entry];
    }
    setPopover(null);
    setHoverCommitKey(null);
    patch({
      blameTarget: nextTarget,
      blameTrail: trail,
      blameSelectedLine:
        options.exact === false ? null : (options.line ?? null),
      blameLineScrollRequest:
        options.line !== undefined && options.line !== null
          ? { line: options.line, seq: Date.now() + previousSeqRef.current + 1 }
          : null,
      blameNotice: options.notice ?? null,
      blameForceLarge: false,
      blameScrollTop: 0,
    });
  };

  const headVersionTarget = (): BlameTarget | null => {
    if (!workspace.start.oid || !workspace.historyPath) return null;
    return {
      mode: "commit",
      oid: workspace.start.oid,
      path: workspace.historyPath,
    };
  };
  const headVersionLabel =
    workspace.fromHead && workspace.start.oid === worktreeHeadOid
      ? "HEAD"
      : workspace.start.oid.slice(0, 7);
  const canBlameHeadVersion = target.mode === "worktree" && headVersionTarget() !== null;

  const handleBlameHeadVersion = () => {
    const headTarget = headVersionTarget();
    if (!headTarget) return;
    jumpToTarget(headTarget, {
      pushTrail: true,
      notice: `Showing the committed ${headVersionLabel} version of ${workspace.historyPath}.`,
      label: "Working tree",
    });
  };

  const handlePreviousRevision = async (row: BlameRow) => {
    const request = buildPreviousBlameRequest(row);
    if (!request) return;
    const seq = ++previousSeqRef.current;
    const token = { seq, repoId, key: targetKey };
    setPreviousBusy(true);
    try {
      const mapped = await ipc.getBlamePreviousTarget(repoId, request);
      const current = useHistoryStore.getState().workspace;
      const latest = {
        seq: previousSeqRef.current,
        repoId,
        key: blameTargetKey(current?.blameTarget ?? null),
      };
      if (
        !current ||
        current.id !== workspace.id ||
        current.repoId !== repoId ||
        !shouldApplyAsyncResult(token, latest)
      ) {
        return;
      }
      const nextTarget: BlameTarget = {
        mode: "commit",
        oid: mapped.oid,
        path: mapped.path,
      };
      jumpToTarget(nextTarget, {
        pushTrail: true,
        line: mapped.line,
        exact: mapped.exact,
        notice: mapped.notice,
        label: targetDescription(current.blameTarget ?? target).label,
      });
    } catch (err) {
      const current = useHistoryStore.getState().workspace;
      if (
        seq === previousSeqRef.current &&
        current &&
        current.id === workspace.id &&
        current.repoId === repoId &&
        blameTargetKey(current.blameTarget) === targetKey
      ) {
        useUiStore.getState().setLastError(normalizeAppError(err));
      }
    } finally {
      setPreviousBusy(false);
    }
  };

  const handleBackTrail = () => {
    if (workspace.blameTrail.length === 0) return;
    const last = workspace.blameTrail[workspace.blameTrail.length - 1];
    setPopover(null);
    setHoverCommitKey(null);
    patch({
      blameTarget: last.target,
      blameTrail: workspace.blameTrail.slice(0, -1),
      blameSelectedLine: last.selectedLine,
      blameLineScrollRequest: null,
      blameNotice: null,
      blameForceLarge: false,
      blameScrollTop: last.scrollTop,
    });
  };

  const selectedRowIndex =
    workspace.blameSelectedLine !== null
      ? rows.findIndex((row) => row.line.finalLineNo === workspace.blameSelectedLine)
      : -1;
  const selectedRow = selectedRowIndex >= 0 ? rows[selectedRowIndex] : null;
  const selectedCommitKey =
    selectedRow && !selectedRow.uncommitted && selectedRow.commitKey !== "unknown"
      ? selectedRow.commitKey
      : null;

  const openRowPopover = (
    row: BlameRow,
    x: number,
    y: number,
    force = false,
  ) => {
    if (!force && window.getSelection()?.toString()) return;
    patch({ blameSelectedLine: row.line.finalLineNo });
    setPopover({ rowIndex: row.index, x, y });
  };

  const statusView = result ? describeBlameStatus(result) : null;
  const description = targetDescription(target);
  const virtualItems = virtualizer.getVirtualItems();
  const activePopoverRow = popover ? rows[popover.rowIndex] : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--tine-bg)]">
      {/* Blame toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 bg-[var(--tine-panel)] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <User className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span className="truncate font-mono text-slate-200" title={description.title}>
            {description.label}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {workspace.blameTrail.length > 0 && (
            <button
              type="button"
              onClick={handleBackTrail}
              title={`Back to previous blame position (${workspace.blameTrail.length} in history)`}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-200 hover:border-slate-600 hover:text-white"
            >
              <ChevronLeft className="h-3 w-3" />
              Back
            </button>
          )}
          {workspace.selectedEntryOid && workspace.selectedEntryPath &&
            (target.mode !== "commit" ||
              target.oid !== workspace.selectedEntryOid ||
              target.path !== workspace.selectedEntryPath ||
              workspace.blameTrail.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setPopover(null);
                  onResetToSelected();
                }}
                title="Reset blame to the selected history commit"
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300 hover:border-slate-600 hover:text-white"
              >
                <RotateCcw className="h-3 w-3" />
                Selected commit
              </button>
            )}
        </div>
      </div>

      {/* Options and notices */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800/70 bg-slate-950/40 px-3 py-1 text-[10px] text-slate-400">
        <span className="font-semibold tracking-wide text-slate-500 uppercase">Options</span>
        {OPTION_LABELS.map((option) => (
          <label
            key={option.key}
            title={option.title}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-800 bg-slate-900/70 px-1.5 py-0.5 hover:text-slate-200 select-none"
          >
            <input
              type="checkbox"
              checked={workspace.blameOptions[option.key]}
              onChange={(event) =>
                patch({
                  blameOptions: {
                    ...workspace.blameOptions,
                    [option.key]: event.target.checked,
                  },
                  blameForceLarge: false,
                  blameSelectedLine: null,
                  blameLineScrollRequest: null,
                  blameNotice: null,
                })
              }
              className="h-3 w-3 accent-emerald-500"
            />
            <span className="font-mono">{option.label}</span>
            <span className="hidden sm:inline">
              {option.key === "ignoreWhitespace"
                ? "Ignore ws"
                : option.key === "detectMoved"
                  ? "Moved"
                  : "Copied"}
            </span>
          </label>
        ))}
        {result && result.uncommittedLines > 0 && (
          <span className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-amber-200">
            <AlertTriangle className="h-3 w-3" />
            {result.uncommittedLines} uncommitted line{result.uncommittedLines === 1 ? "" : "s"}
          </span>
        )}
        {canBlameHeadVersion && result && result.uncommittedLines === 0 && (
          <button
            type="button"
            onClick={handleBlameHeadVersion}
            className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-300 hover:border-slate-600 hover:text-white"
            title={`Blame the committed ${headVersionLabel} version of ${workspace.historyPath}`}
          >
            {headVersionLabel} version
          </button>
        )}
        {canBlameHeadVersion && result && result.uncommittedLines > 0 && (
          <button
            type="button"
            onClick={handleBlameHeadVersion}
            className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-amber-100 hover:bg-amber-500/20"
            title={`Blame the committed ${headVersionLabel} version of ${workspace.historyPath}`}
          >
            View {headVersionLabel} version
          </button>
        )}
      </div>

      {workspace.blameNotice && (
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-amber-500/25 bg-amber-950/25 px-3 py-1.5 text-[11px] text-amber-200">
          <span className="min-w-0 flex-1">{workspace.blameNotice}</span>
          <button
            type="button"
            onClick={() => patch({ blameNotice: null })}
            className="shrink-0 rounded px-1 text-amber-300 hover:bg-amber-900/50 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Body */}
      {isLoading ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          Loading blame...
        </div>
      ) : error ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-rose-300">
          Failed to load blame:{" "}
          {String((error as { message?: string }).message ?? error)}
        </div>
      ) : !result || !statusView ? null : !statusView.showLines ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-400">
          <AlertTriangle
            className={`h-8 w-8 ${
              result.status === "binary" ? "text-slate-600" : "text-amber-400"
            }`}
          />
          <p className="font-medium text-slate-200">{statusView.title}</p>
          <p className="max-w-md text-slate-500">{statusView.message}</p>
          {result.lineCount !== null && (
            <p className="font-mono text-[10px] text-slate-500">
              {formatBytes(result.sizeBytes)} · {result.lineCount.toLocaleString()} lines
            </p>
          )}
          {statusView.showForceLarge && (
            <button
              type="button"
              onClick={() => patch({ blameForceLarge: true })}
              className="mt-1 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
            >
              Load Full Blame
            </button>
          )}
          {statusView.fallback && (
            <button
              type="button"
              onClick={() =>
                jumpToTarget(
                  {
                    mode: "commit",
                    oid: statusView.fallback!.oid,
                    path: statusView.fallback!.path,
                  },
                  {
                    pushTrail: true,
                    notice: `Opened ${formatRevisionLabel(statusView.fallback)}.`,
                  },
                )
              }
              title={formatRevisionLabel(statusView.fallback)}
              className="mt-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20"
            >
              Blame {statusView.fallback.label} version {statusView.fallback.shortOid}
            </button>
          )}
          {!statusView.fallback && canBlameHeadVersion && (
            <button
              type="button"
              onClick={handleBlameHeadVersion}
              className="mt-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20"
            >
              Blame {headVersionLabel} version
            </button>
          )}
        </div>
      ) : rows.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-xs text-slate-500">
          <User className="h-8 w-8 text-slate-700" />
          <p>Empty file — no lines to blame.</p>
        </div>
      ) : (
        <>
          {/* Column headers */}
          <div className="flex shrink-0 items-center border-b border-slate-800 bg-slate-900/70 font-mono text-[10px] text-slate-500 select-none">
            <div style={{ width: META_WIDTH }} className="flex shrink-0 items-center">
              <span style={{ width: COL_AUTHOR }} className="px-2">
                Author
              </span>
              <span style={{ width: COL_DATE }} className="px-1">
                Date
              </span>
              <span style={{ width: COL_COMMIT }} className="px-1">
                Commit
              </span>
              <span style={{ width: COL_LINE }} className="pr-2 text-right">
                Line
              </span>
            </div>
            <span className="px-2">Code</span>
          </div>

          {/* Virtualized single-list blame rows */}
          <div
            ref={scrollRef}
            onScroll={(event) => {
              latestBlameScrollRef.current = event.currentTarget.scrollTop;
            }}
            className="min-h-0 flex-1 overflow-auto font-mono text-[12px]"
            onMouseLeave={() => setHoverCommitKey(null)}
          >
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {virtualItems.map((vRow) => {
                const row = rows[vRow.index];
                const palette = blameRowPalette(row.commitKey);
                const selected = row.line.finalLineNo === workspace.blameSelectedLine;
                const highlightSame =
                  !selected &&
                  (sameBlameCommit(selectedCommitKey, row.commitKey) ||
                    sameBlameCommit(hoverCommitKey, row.commitKey));
                const metaBg = selected ? "#12302a" : palette.metaBackground;
                const rowBg = selected ? "#16352f" : palette.background;
                const uncommitted = row.uncommitted;
                return (
                  <div
                    key={`${row.line.finalLineNo}:${row.line.groupIndex}`}
                    role="row"
                    aria-selected={selected}
                    data-line={row.line.finalLineNo}
                    title={
                      uncommitted
                        ? `Uncommitted Changes · line ${row.line.finalLineNo}`
                        : `${row.commitLabel} · ${row.authorLabel} · ${row.dateLabel} · line ${row.line.finalLineNo}`
                    }
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      height: `${vRow.size}px`,
                      width: "max-content",
                      minWidth: "100%",
                      transform: `translateY(${vRow.start}px)`,
                      backgroundColor: rowBg,
                      boxShadow: highlightSame
                        ? `inset 0 0 0 1px ${palette.stripe}55`
                        : undefined,
                    }}
                    className="flex items-stretch leading-[22px]"
                    onMouseEnter={() =>
                      setHoverCommitKey(
                        uncommitted ? null : row.commitKey,
                      )
                    }
                    onClick={(event) => openRowPopover(row, event.clientX, event.clientY)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      openRowPopover(row, event.clientX, event.clientY, true);
                    }}
                  >
                    <div
                      style={{
                        position: "sticky",
                        left: 0,
                        zIndex: 2,
                        width: META_WIDTH,
                        minWidth: META_WIDTH,
                        backgroundColor: metaBg,
                        boxShadow: `inset 2px 0 0 ${palette.stripe}`,
                      }}
                      className="flex shrink-0 items-stretch select-none"
                    >
                      <span
                        style={{ width: COL_AUTHOR }}
                        className={`shrink-0 truncate px-2 text-[10px] ${
                          uncommitted
                            ? row.isGroupStart
                              ? "text-amber-300 italic"
                              : ""
                            : row.isGroupStart
                              ? "text-sky-200"
                              : "text-transparent"
                        }`}
                        title={
                          row.isGroupStart
                            ? uncommitted
                              ? "Uncommitted Changes"
                              : row.authorLabel
                            : undefined
                        }
                      >
                        {uncommitted
                          ? row.isGroupStart
                            ? "Uncommitted"
                            : ""
                          : row.isGroupStart
                            ? row.authorLabel
                            : ""}
                      </span>
                      <span
                        style={{ width: COL_DATE }}
                        className="shrink-0 truncate px-1 text-[10px] text-slate-400"
                      >
                        {row.isGroupStart ? (uncommitted ? "—" : row.dateLabel) : ""}
                      </span>
                      <span
                        style={{ width: COL_COMMIT }}
                        className={`shrink-0 truncate px-1 text-[10px] ${
                          uncommitted ? "text-amber-400/80" : "text-emerald-300/85"
                        }`}
                      >
                        {uncommitted ? "—" : row.commitLabel}
                      </span>
                      <span
                        style={{ width: COL_LINE }}
                        className="shrink-0 pr-2 text-right text-[10px] text-slate-500"
                      >
                        {row.line.finalLineNo}
                      </span>
                    </div>
                    <span
                      className="block px-3 whitespace-pre text-slate-100 select-text"
                      style={{ minWidth: 120 }}
                    >
                      {row.line.content}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {activePopoverRow && popover && (
        <BlameCommitPopover
          row={activePopoverRow}
          x={popover.x}
          y={popover.y}
          onClose={() => setPopover(null)}
          onCopySha={(oid) => {
            void ipc.copyText(oid).catch((err) =>
              useUiStore.getState().setLastError(normalizeAppError(err)),
            );
            setPopover(null);
          }}
          onCopyLine={(content) => {
            void ipc.copyText(content).catch((err) =>
              useUiStore.getState().setLastError(normalizeAppError(err)),
            );
            setPopover(null);
          }}
          onShowCommit={(oid) => {
            patch({ blameScrollTop: scrollRef.current?.scrollTop ?? 0 });
            setPopover(null);
            onShowCommit(oid);
          }}
          onShowFileHistory={(row) => {
            setPopover(null);
            onShowFileHistory(row);
          }}
          onShowChanges={(row) => {
            setPopover(null);
            onShowChanges(row);
          }}
          onPreviousRevision={(row) => {
            void handlePreviousRevision(row);
          }}
          previousBusy={previousBusy}
          onBlameHeadVersion={
            canBlameHeadVersion ? handleBlameHeadVersion : undefined
          }
          blameHeadLabel={headVersionLabel}
        />
      )}

    </div>
  );
}
