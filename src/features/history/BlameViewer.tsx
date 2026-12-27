import { useVirtualRowLayout } from "@/lib/useVirtualRowLayout";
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
import { formatLocalizedNumber, useI18n, type TranslateFn } from "@/i18n";
import { normalizeAppError } from "@/lib/ipc";
import { ipc } from "@/lib/ipc";
import { blameColumnMetrics, blameRowHeight } from "@/lib/layoutMetrics";
import type { BlameOptions } from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";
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

function buildOptionLabels(
  translate: TranslateFn,
): { key: keyof BlameOptions; flag: string; label: string; title: string }[] {
  return [
    {
      key: "ignoreWhitespace",
      flag: "-w",
      label: translate("blame.optIgnoreWs"),
      title: translate("blame.optIgnoreWsTooltip"),
    },
    {
      key: "detectMoved",
      flag: "-M",
      label: translate("blame.optMoved"),
      title: translate("blame.optMovedTooltip"),
    },
    {
      key: "detectCopied",
      flag: "-C",
      label: translate("blame.optCopied"),
      title: translate("blame.optCopiedTooltip"),
    },
  ];
}

function targetDescription(
  target: BlameTarget,
  translate: TranslateFn,
): { label: string; title: string } {
  if (target.mode === "worktree") {
    return {
      label: translate("blame.workingTreeLabel", { path: target.path }),
      title: translate("blame.workingTreeTooltip", { path: target.path }),
    };
  }
  return {
    label: translate("blame.atCommitLabel", {
      sha: target.oid.slice(0, 7),
      path: target.path,
    }),
    title: translate("blame.atCommitTooltip", {
      path: target.path,
      oid: target.oid,
    }),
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
  const { t, locale } = useI18n();
  const optionLabels = useMemo(() => buildOptionLabels(t), [t]);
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

  const codeFontSize = useSettingsStore((s) => s.appearance.codeFontSize);
  const uiFontSize = useSettingsStore((s) => s.appearance.uiFontSize);
  const rowHeight = blameRowHeight(codeFontSize, uiFontSize);
  const cols = useMemo(
    () => blameColumnMetrics(uiFontSize, codeFontSize),
    [uiFontSize, codeFontSize],
  );

  const rows = useMemo(
    () => (result && result.status === "ok" ? buildBlameRows(result, t) : []),
    [result, t],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 28,
  });

  useVirtualRowLayout(virtualizer, rowHeight);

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
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-bg text-xs text-text-faint">
        <User className="h-8 w-8 text-text-disabled" />
        <p>{t("blame.selectPrompt")}</p>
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
        label: options.label ?? targetDescription(currentTarget, t).label,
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
      notice: t("blame.showingCommittedNotice", {
        ref: headVersionLabel,
        path: workspace.historyPath,
      }),
      label: t("blame.workingTreeShort"),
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
        label: targetDescription(current.blameTarget ?? target, t).label,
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

  const statusView = result ? describeBlameStatus(result, t) : null;
  const description = targetDescription(target, t);
  const virtualItems = virtualizer.getVirtualItems();
  const activePopoverRow = popover ? rows[popover.rowIndex] : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {/* Blame toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-panel px-3 py-1.5 text-caption">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <User className="h-3.5 w-3.5 shrink-0 text-info-icon" />
          <span className="truncate font-mono text-text" title={description.title}>
            {description.label}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {workspace.blameTrail.length > 0 && (
            <button
              type="button"
              onClick={handleBackTrail}
              title={t("blame.backTrailTooltip", { count: workspace.blameTrail.length })}
              className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-0.5 text-text hover:bg-control-hover hover:text-text-strong"
            >
              <ChevronLeft className="h-3 w-3" />
              {t("common.back")}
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
                title={t("blame.resetToSelectedTooltip")}
                className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-0.5 text-text-secondary hover:bg-control-hover hover:text-text-strong"
              >
                <RotateCcw className="h-3 w-3" />
                {t("blame.selectedCommit")}
              </button>
            )}
        </div>
      </div>

      {/* Options and notices */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle bg-surface-subtle px-3 py-1 text-micro text-text-muted">
        <span className="font-semibold tracking-wide text-text-faint uppercase">
          {t("blame.options")}
        </span>
        {optionLabels.map((option) => (
          <label
            key={option.key}
            title={option.title}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 hover:text-text-strong select-none"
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
              className="h-3 w-3 accent-accent"
            />
            <span className="font-mono">{option.flag}</span>
            <span className="hidden sm:inline">{option.label}</span>
          </label>
        ))}
        {result && result.uncommittedLines > 0 && (
          <span className="inline-flex items-center gap-1 rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-warning-text">
            <AlertTriangle className="h-3 w-3" />
            {result.uncommittedLines === 1
              ? t("blame.uncommittedLinesOne")
              : t("blame.uncommittedLinesMany", {
                  count: formatLocalizedNumber(result.uncommittedLines, locale),
                })}
          </span>
        )}
        {canBlameHeadVersion && result && result.uncommittedLines === 0 && (
          <button
            type="button"
            onClick={handleBlameHeadVersion}
            className="rounded border border-border-strong bg-control-bg px-1.5 py-0.5 text-text-secondary hover:bg-control-hover hover:text-text-strong"
            title={t("blame.blameCommittedTooltip", {
              ref: headVersionLabel,
              path: workspace.historyPath,
            })}
          >
            {t("blame.headVersion", { ref: headVersionLabel })}
          </button>
        )}
        {canBlameHeadVersion && result && result.uncommittedLines > 0 && (
          <button
            type="button"
            onClick={handleBlameHeadVersion}
            className="rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-warning-text hover:opacity-90"
            title={t("blame.blameCommittedTooltip", {
              ref: headVersionLabel,
              path: workspace.historyPath,
            })}
          >
            {t("blame.viewHeadVersion", { ref: headVersionLabel })}
          </button>
        )}
      </div>

      {workspace.blameNotice && (
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-warning-border bg-warning-soft px-3 py-1.5 text-caption text-warning-text">
          <span className="min-w-0 flex-1">{workspace.blameNotice}</span>
          <button
            type="button"
            onClick={() => patch({ blameNotice: null })}
            className="shrink-0 rounded px-1 text-warning-text hover:bg-hover"
          >
            {t("common.dismiss")}
          </button>
        </div>
      )}

      {/* Body */}
      {isLoading ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-text-muted">
          <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
          {t("blame.loading")}
        </div>
      ) : error ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-danger-text">
          {t("blame.loadFailed", {
            message: String((error as { message?: string }).message ?? error),
          })}
        </div>
      ) : !result || !statusView ? null : !statusView.showLines ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-text-muted">
          <AlertTriangle
            className={`h-8 w-8 ${
              result.status === "binary" ? "text-text-disabled" : "text-warning-icon"
            }`}
          />
          <p className="font-medium text-text">{statusView.title}</p>
          <p className="max-w-md text-text-faint">{statusView.message}</p>
          {result.lineCount !== null && (
            <p className="font-mono text-micro text-text-faint">
              {formatBytes(result.sizeBytes, t)} ·{" "}
              {t("history.file.linesCount", {
                count: formatLocalizedNumber(result.lineCount, locale),
              })}
            </p>
          )}
          {statusView.showForceLarge && (
            <button
              type="button"
              onClick={() => patch({ blameForceLarge: true })}
              className="mt-1 rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text-strong hover:bg-control-hover"
            >
              {t("blame.loadFull")}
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
                    notice: t("blame.openedFallbackNotice", {
                      revision: formatRevisionLabel(statusView.fallback),
                    }),
                  },
                )
              }
              title={formatRevisionLabel(statusView.fallback)}
              className="mt-1 rounded-md border border-accent-border bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent-text hover:opacity-90"
            >
              {t("blame.blameFallback", {
                label: statusView.fallback.label,
                sha: statusView.fallback.shortOid,
              })}
            </button>
          )}
          {!statusView.fallback && canBlameHeadVersion && (
            <button
              type="button"
              onClick={handleBlameHeadVersion}
              className="mt-1 rounded-md border border-accent-border bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent-text hover:opacity-90"
            >
              {t("blame.blameVersion", { ref: headVersionLabel })}
            </button>
          )}
        </div>
      ) : rows.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-xs text-text-faint">
          <User className="h-8 w-8 text-text-disabled" />
          <p>{t("blame.emptyFile")}</p>
        </div>
      ) : (
        <>
          {/* Column headers */}
          <div className="flex shrink-0 items-center border-b border-border bg-surface-subtle font-mono text-micro text-text-faint select-none">
            <div style={{ width: cols.totalMeta }} className="flex shrink-0 items-center">
              <span style={{ width: cols.author }} className="px-2">
                {t("blame.colAuthor")}
              </span>
              <span style={{ width: cols.date }} className="px-1">
                {t("blame.colDate")}
              </span>
              <span style={{ width: cols.commit }} className="px-1">
                {t("blame.colCommit")}
              </span>
              <span style={{ width: cols.line }} className="pr-2 text-right">
                {t("blame.colLine")}
              </span>
            </div>
            <span className="px-2">{t("blame.colCode")}</span>
          </div>

          {/* Virtualized single-list blame rows */}
          <div
            ref={scrollRef}
            onScroll={(event) => {
              latestBlameScrollRef.current = event.currentTarget.scrollTop;
            }}
            style={{ fontSize: "var(--tine-code-font-size)" }}
            className="min-h-0 flex-1 overflow-auto font-mono"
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
                const metaBg = selected
                  ? "var(--tine-blame-selected-meta)"
                  : palette.metaBackground;
                const rowBg = selected
                  ? "var(--tine-blame-selected-bg)"
                  : palette.background;
                const uncommitted = row.uncommitted;
                return (
                  <div
                    key={`${row.line.finalLineNo}:${row.line.groupIndex}`}
                    role="row"
                    aria-selected={selected}
                    data-line={row.line.finalLineNo}
                    title={
                      uncommitted
                        ? t("blame.uncommittedLineTooltip", {
                            line: row.line.finalLineNo,
                          })
                        : t("blame.commitLineTooltip", {
                            commit: row.commitLabel,
                            author: row.authorLabel,
                            date: row.dateLabel,
                            line: row.line.finalLineNo,
                          })
                    }
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      height: `${vRow.size}px`,
                      lineHeight: `${rowHeight}px`,
                      width: "max-content",
                      minWidth: "100%",
                      transform: `translateY(${vRow.start}px)`,
                      backgroundColor: rowBg,
                      boxShadow: highlightSame
                        ? `inset 0 0 0 1px ${palette.ring}`
                        : undefined,
                    }}
                    className="flex items-stretch"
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
                        width: cols.totalMeta,
                        minWidth: cols.totalMeta,
                        backgroundColor: metaBg,
                        boxShadow: `inset 2px 0 0 ${palette.stripe}`,
                      }}
                      className="flex shrink-0 items-stretch select-none"
                    >
                      <span
                        style={{ width: cols.author }}
                        className={`shrink-0 truncate px-2 text-micro ${
                          uncommitted
                            ? row.isGroupStart
                              ? "text-warning-text italic"
                              : ""
                            : row.isGroupStart
                              ? "text-info-text"
                              : "text-transparent"
                        }`}
                        title={
                          row.isGroupStart
                            ? uncommitted
                              ? t("blame.uncommittedChanges")
                              : row.authorLabel
                            : undefined
                        }
                      >
                        {uncommitted
                          ? row.isGroupStart
                            ? t("blame.uncommitted")
                            : ""
                          : row.isGroupStart
                            ? row.authorLabel
                            : ""}
                      </span>
                      <span
                        style={{ width: cols.date }}
                        className="shrink-0 truncate px-1 text-micro text-text-muted"
                      >
                        {row.isGroupStart ? (uncommitted ? "—" : row.dateLabel) : ""}
                      </span>
                      <span
                        style={{ width: cols.commit }}
                        className={`shrink-0 truncate px-1 text-micro ${
                          uncommitted ? "text-warning-text" : "text-accent-text"
                        }`}
                      >
                        {uncommitted ? "—" : row.commitLabel}
                      </span>
                      <span
                        style={{ width: cols.line }}
                        className="shrink-0 pr-2 text-right text-micro text-diff-lineno"
                      >
                        {row.line.finalLineNo}
                      </span>
                    </div>
                    <span
                      className="block px-3 whitespace-pre text-text-strong select-text"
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
