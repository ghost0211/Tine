import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Copy,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Loader2,
  Lock,
  RefreshCw,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { RepoOperationKind, WorktreeDetail, WorktreeEntry } from "@/lib/types";
import {
  buildWorktreeBadges,
  formatWorktreeOid,
  worktreeDetailQueryKey,
  worktreeFolderName,
  type WorktreeBadge,
  type WorktreeBadgeTone,
} from "@/lib/worktreeModel";
import { useUiStore } from "@/stores/uiStore";

const TONE_CLASS: Record<WorktreeBadgeTone, string> = {
  emerald: "border-success-border bg-success-soft text-success-text",
  sky: "border-info-border bg-info-soft text-info-text",
  amber: "border-warning-border bg-warning-soft text-warning-text",
  rose: "border-danger-border bg-danger-soft text-danger-text",
  slate: "border-border-strong bg-surface-subtle text-text-secondary",
};

function localizedOperationLabel(kind: RepoOperationKind, t: TranslateFn): string {
  switch (kind) {
    case "rebase":
      return t("rebase.op.rebase");
    case "merge":
      return t("rebase.op.merge");
    case "cherryPick":
      return t("rebase.op.cherryPick");
    case "revert":
      return t("rebase.op.revert");
  }
}

function localizedWorktreeBadgeLabel(
  badge: WorktreeBadge,
  entry: WorktreeEntry,
  t: TranslateFn,
): string {
  switch (badge.key) {
    case "main":
      return t("worktrees.badge.main");
    case "linked":
      return t("worktrees.badge.linked");
    case "current":
      return t("worktrees.badge.current");
    case "open":
      return t("worktrees.badge.open");
    case "bare":
      return t("worktrees.badge.bare");
    case "detached":
      return t("worktrees.badge.detached");
    case "unborn":
      return t("worktrees.badge.unborn");
    case "locked":
      return t("worktrees.badge.locked");
    case "missing":
      return t("worktrees.badge.missing");
    case "prunable":
      return t("worktrees.badge.prunable");
    case "inaccessible":
      return t("worktrees.badge.inaccessible");
    case "corrupt":
      return t("worktrees.badge.corrupt");
    case "op":
      return entry.operationInProgress
        ? localizedOperationLabel(entry.operationInProgress, t)
        : badge.label;
    case "conflict":
      return t("worktrees.badge.conflict");
    case "dirty":
      return t("worktrees.badge.dirty");
    case "clean":
      return t("worktrees.badge.clean");
    default:
      return badge.label;
  }
}

export interface WorktreeDetailDialogProps {
  repoId: string;
  path: string;
  busy: boolean;
  onClose: () => void;
  onOpenInTab: (detail: WorktreeDetail) => void;
  onLock: (detail: WorktreeDetail) => void;
  onUnlock: (detail: WorktreeDetail) => void;
  onMove: (detail: WorktreeDetail) => void;
  onRemove: (detail: WorktreeDetail) => void;
  onOpenPrune: () => void;
  onCreateFromHere?: (detail: WorktreeDetail) => void;
}

export function WorktreeDetailDialog({
  repoId,
  path,
  busy,
  onClose,
  onOpenInTab,
  onLock,
  onUnlock,
  onMove,
  onRemove,
  onOpenPrune,
  onCreateFromHere,
}: WorktreeDetailDialogProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const {
    data: detail,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: worktreeDetailQueryKey(repoId, path),
    queryFn: () => ipc.getWorktreeDetail(repoId, path),
    enabled: ipc.isDesktop(),
    staleTime: 0,
  });

  useEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (openerRef.current?.isConnected) openerRef.current.focus();
    };
  }, []);

  const copyValue = async (key: string, value: string | null) => {
    if (!value) return;
    try {
      await ipc.copyText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1400);
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    }
  };

  const entry = detail?.entry ?? null;
  const badges = entry
    ? buildWorktreeBadges(entry).filter(
        (b) => !(detail?.hasIgnoredFiles && b.key === "clean"),
      )
    : [];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className="m-auto w-[min(660px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border-strong bg-panel p-0 text-xs text-text shadow-2xl"
    >
      <div className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FolderGit2 className="h-4 w-4 shrink-0 text-accent-icon" />
              <h2 id={titleId} className="truncate text-sm font-semibold text-text-strong">
                {entry?.headBranch ??
                  (entry?.isBare
                    ? t("worktrees.detail.bareSuffix", { name: worktreeFolderName(path) })
                    : worktreeFolderName(path))}
              </h2>
            </div>
            <p className="mt-0.5 truncate font-mono text-caption text-text-muted" title={path}>
              {path}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching || busy}
              title={t("worktrees.detail.refreshTooltip")}
              aria-label={t("worktrees.detail.refreshTooltip")}
              className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isFetching ? "animate-spin text-accent-icon" : ""}`}
              />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label={t("worktrees.detail.closeAria")}
              className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
              {t("worktrees.detail.inspecting")}
            </div>
          ) : error ? (
            <div className="rounded-md border border-danger-border bg-danger-soft p-3 text-danger-text">
              <p className="font-medium">{t("worktrees.detail.loadFailed")}</p>
              <p className="mt-1 break-words text-caption opacity-90">
                {normalizeAppError(error).message}
              </p>
            </div>
          ) : detail && entry ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                {badges.map((badge) => (
                  <span
                    key={badge.key}
                    className={`rounded border px-1.5 py-0.5 text-micro font-medium ${TONE_CLASS[badge.tone]}`}
                  >
                    {localizedWorktreeBadgeLabel(badge, entry, t)}
                  </span>
                ))}
                {detail.hasIgnoredFiles && (
                  <span className="rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro font-medium text-warning-text">
                    {t("worktrees.detail.ignoredBadge", { count: detail.ignoredCount })}
                  </span>
                )}
                {entry.isOpenInTine && !entry.isCurrent && (
                  <span className="rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-micro text-info-text">
                    {t("worktrees.detail.openInTine")}
                  </span>
                )}
              </div>

              {(detail.safetyWarnings.length > 0 ||
                entry.isLocked ||
                entry.isPrunable ||
                entry.isMissing) && (
                <div className="space-y-1.5 rounded-md border border-warning-border bg-warning-soft p-2.5 text-caption text-warning-text">
                  {entry.isLocked && (
                    <div className="flex items-start gap-2">
                      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                      <span className="break-words">
                        {entry.lockReason
                          ? t("worktrees.detail.lockedReason", { reason: entry.lockReason })
                          : t("worktrees.detail.lockedNoReason")}
                      </span>
                    </div>
                  )}
                  {(entry.isPrunable || entry.isMissing) && (
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                      <span className="break-words">
                        {entry.isPrunable
                          ? entry.pruneReason
                            ? t("worktrees.detail.prunableReason", { reason: entry.pruneReason })
                            : t("worktrees.badge.prunable")
                          : t("worktrees.detail.missingNotice")}
                      </span>
                    </div>
                  )}
                  {detail.safetyWarnings.map((warning) => (
                    <div key={warning} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                      <span className="break-words">{warning}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Paths & Git identity */}
              <section className="space-y-2 rounded-md border border-border bg-surface p-3">
                <h3 className="text-caption font-semibold tracking-wide text-text-secondary uppercase">
                  {t("worktrees.detail.identityHeading")}
                </h3>
                {[
                  {
                    key: "path",
                    label: t("worktrees.detail.rootPath"),
                    value: entry.path,
                    hint: entry.isMain
                      ? t("worktrees.detail.rootPathMainHint")
                      : t("worktrees.detail.rootPathLinkedHint"),
                  },
                  {
                    key: "gitDir",
                    label: t("worktrees.detail.gitDir"),
                    value: entry.gitDir,
                    hint: t("worktrees.detail.gitDirHint"),
                  },
                  {
                    key: "commonDir",
                    label: t("worktrees.detail.commonDir"),
                    value: entry.commonDir,
                    hint: t("worktrees.detail.commonDirHint"),
                  },
                ].map((item) => (
                  <div
                    key={item.key}
                    className="rounded border border-border-subtle bg-surface-subtle p-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-micro font-medium text-text-muted">
                        {item.label}
                      </span>
                      {item.value && (
                        <button
                          type="button"
                          onClick={() => void copyValue(item.key, item.value)}
                          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-micro text-text-muted hover:bg-hover hover:text-text-strong"
                          aria-label={t("worktrees.detail.copyFieldAria", {
                            label: item.label,
                          })}
                        >
                          {copiedKey === item.key ? (
                            <Check className="h-3 w-3 text-success-icon" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {t("common.copy")}
                        </button>
                      )}
                    </div>
                    <p className="mt-0.5 break-all font-mono text-caption text-text-strong select-text">
                      {item.value ?? t("common.unavailable")}
                    </p>
                    <p className="mt-0.5 text-micro text-text-faint">{item.hint}</p>
                  </div>
                ))}
              </section>

              {/* HEAD & commit summary */}
              <section className="grid grid-cols-1 gap-2 rounded-md border border-border bg-surface p-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1 text-micro font-medium text-text-muted uppercase">
                    <GitBranch className="h-3 w-3" />
                    {t("worktrees.detail.currentBranchHead")}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-caption text-text-strong">
                    {entry.isBare
                      ? t("worktrees.detail.bareNoWorktree")
                      : entry.headBranch
                        ? entry.headBranch
                        : entry.isUnborn
                          ? t("worktrees.detail.unbornNoCommits")
                          : entry.isDetached
                            ? t("worktrees.detail.detachedAt", {
                                oid: entry.headOid
                                  ? formatWorktreeOid(entry.headOid)
                                  : t("common.none"),
                              })
                            : t("common.unknown")}
                  </p>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-micro font-medium text-text-muted uppercase">
                      {t("worktrees.detail.headCommitOid")}
                    </p>
                    {entry.headOid && (
                      <button
                        type="button"
                        onClick={() => void copyValue("oid", entry.headOid)}
                        className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-micro text-text-muted hover:bg-hover hover:text-text-strong"
                        aria-label={t("worktrees.detail.copyFullHeadShaAria")}
                      >
                        {copiedKey === "oid" ? (
                          <Check className="h-3 w-3 text-success-icon" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {t("common.copySha")}
                      </button>
                    )}
                  </div>
                  <div
                    className="mt-0.5 font-mono text-caption text-text select-text"
                    title={entry.headOid ?? undefined}
                  >
                    {entry.headOid ? (
                      <>
                        <div className="font-semibold text-text-strong">
                          {formatWorktreeOid(entry.headOid)}
                        </div>
                        <div className="break-all text-micro text-text-muted">
                          {entry.headOid}
                        </div>
                      </>
                    ) : (
                      t("common.none")
                    )}
                  </div>
                </div>
                {detail.headSubject && (
                  <div className="min-w-0 sm:col-span-2">
                    <p className="text-micro font-medium text-text-muted uppercase">
                      {t("worktrees.detail.commitSummary")}
                    </p>
                    <p className="mt-0.5 break-words text-caption text-text">
                      {detail.headSubject}
                    </p>
                  </div>
                )}
              </section>

              {/* Working tree status breakdown */}
              {!entry.isBare && !entry.isMissing && !entry.isInaccessible && !entry.isCorrupt && (
                <section className="rounded-md border border-border bg-surface p-3">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <h3 className="text-caption font-semibold tracking-wide text-text-secondary uppercase">
                      {t("worktrees.detail.workingTreeStatus")}
                    </h3>
                    {entry.operationInProgress && (
                      <span className="rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro font-medium text-warning-text">
                        {t("worktrees.detail.operationBadge", {
                          operation: localizedOperationLabel(entry.operationInProgress, t),
                        })}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-caption sm:grid-cols-5">
                    <div>
                      <span className="text-text-muted">{t("worktrees.detail.staged")}</span>{" "}
                      <span
                        className={
                          entry.stagedCount > 0 ? "font-semibold text-warning-text" : "text-text"
                        }
                      >
                        {entry.stagedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">{t("worktrees.detail.unstaged")}</span>{" "}
                      <span
                        className={
                          entry.unstagedCount > 0 ? "font-semibold text-warning-text" : "text-text"
                        }
                      >
                        {entry.unstagedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">{t("worktrees.detail.untracked")}</span>{" "}
                      <span
                        className={
                          entry.untrackedCount > 0
                            ? "font-semibold text-warning-text"
                            : "text-text"
                        }
                      >
                        {entry.untrackedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">{t("worktrees.detail.ignored")}</span>{" "}
                      <span
                        className={
                          detail.ignoredCount > 0
                            ? "font-semibold text-warning-text"
                            : "text-text"
                        }
                      >
                        {detail.ignoredCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">{t("worktrees.detail.conflicts")}</span>{" "}
                      <span
                        className={
                          entry.conflictCount > 0 ? "font-semibold text-danger-text" : "text-text"
                        }
                      >
                        {entry.conflictCount}
                      </span>
                    </div>
                  </div>
                  {detail.hasInitializedSubmodules && (
                    <p className="mt-2 break-words text-micro text-warning-text">
                      {t("worktrees.detail.initializedSubmodules", {
                        paths: detail.initializedSubmodulePaths.join(", "),
                      })}
                    </p>
                  )}
                </section>
              )}

              {/* Actions */}
              <section className="rounded-md border border-border bg-surface p-3">
                <h3 className="mb-2 text-caption font-semibold tracking-wide text-text-secondary uppercase">
                  {t("worktrees.detail.actionsHeading")}
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busy || !entry.actions.openInTab.enabled}
                    title={
                      entry.actions.openInTab.reason ??
                      (entry.isOpenInTine
                        ? t("worktrees.detail.switchToTabTooltip")
                        : t("worktrees.detail.openInTabTooltip"))
                    }
                    onClick={() => onOpenInTab(detail)}
                    className="inline-flex items-center gap-1 rounded border border-accent-border bg-accent-soft px-2.5 py-1.5 text-caption font-medium text-accent-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {entry.isOpenInTine && !entry.isCurrent
                      ? t("common.switchToTab")
                      : t("worktrees.detail.openInTab")}
                  </button>
                  {onCreateFromHere && entry.headOid && !entry.isCorrupt && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onCreateFromHere(detail)}
                      className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:opacity-40"
                    >
                      <GitBranch className="h-3 w-3 text-info-icon" />
                      {t("worktrees.detail.newFromHead")}
                    </button>
                  )}
                  {!entry.isLocked ? (
                    <button
                      type="button"
                      disabled={busy || !entry.actions.lock.enabled}
                      title={entry.actions.lock.reason ?? t("worktrees.detail.lockTooltip")}
                      onClick={() => onLock(detail)}
                      className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Lock className="h-3 w-3 text-warning-icon" />
                      {t("worktrees.lock")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !entry.actions.unlock.enabled}
                      title={entry.actions.unlock.reason ?? t("worktrees.detail.unlockTooltip")}
                      onClick={() => onUnlock(detail)}
                      className="inline-flex items-center gap-1 rounded border border-warning-border bg-warning-soft px-2.5 py-1.5 text-caption text-warning-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Unlock className="h-3 w-3" />
                      {t("worktrees.unlock")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || !entry.actions.moveWorktree.enabled}
                    title={
                      entry.actions.moveWorktree.reason ?? t("worktrees.detail.moveTooltip")
                    }
                    onClick={() => onMove(detail)}
                    className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ArrowRightLeft className="h-3 w-3" />
                    {t("worktrees.move")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.remove.enabled}
                    title={entry.actions.remove.reason ?? t("worktrees.detail.removeTooltip")}
                    onClick={() => onRemove(detail)}
                    className="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-soft px-2.5 py-1.5 text-caption text-danger-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                    {t("worktrees.remove")}
                  </button>
                  {entry.isPrunable && (
                    <button
                      type="button"
                      disabled={busy || !entry.actions.prune.enabled}
                      title={
                        entry.actions.prune.reason ?? t("worktrees.detail.pruneStaleTooltip")
                      }
                      onClick={onOpenPrune}
                      className="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-soft px-2.5 py-1.5 text-caption text-danger-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {t("worktrees.detail.pruneStale")}
                    </button>
                  )}
                </div>

                {(detail.removalBlockers.length > 0 || detail.moveBlockers.length > 0) &&
                  !entry.isMain &&
                  !entry.isBare && (
                    <div className="mt-2.5 space-y-1 rounded border border-border-subtle bg-surface-subtle p-2 text-micro text-text-muted">
                      {detail.removalBlockers.length > 0 && (
                        <div>
                          <span className="font-semibold text-text-secondary">
                            {t("worktrees.detail.removeBlocked")}
                          </span>
                          <span className="break-words">{detail.removalBlockers.join(" · ")}</span>
                        </div>
                      )}
                      {detail.moveBlockers.length > 0 && (
                        <div>
                          <span className="font-semibold text-text-secondary">
                            {t("worktrees.detail.moveBlocked")}
                          </span>
                          <span className="break-words">{detail.moveBlockers.join(" · ")}</span>
                        </div>
                      )}
                    </div>
                  )}
                <p className="mt-2 text-micro text-text-faint">
                  {t("worktrees.detail.safetyNote")}
                </p>
              </section>
            </>
          ) : null}
        </div>

        <footer className="flex shrink-0 justify-end border-t border-border px-4 py-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            {t("common.close")}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
