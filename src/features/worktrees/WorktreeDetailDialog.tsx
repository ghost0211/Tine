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
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { WorktreeDetail } from "@/lib/types";
import {
  buildWorktreeBadges,
  formatWorktreeOid,
  operationLabel,
  worktreeDetailQueryKey,
  worktreeFolderName,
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
                    ? `${worktreeFolderName(path)} (bare)`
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
              title="Refresh worktree details"
              aria-label="Refresh worktree details"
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
              aria-label="Close worktree details"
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
              Inspecting worktree…
            </div>
          ) : error ? (
            <div className="rounded-md border border-danger-border bg-danger-soft p-3 text-danger-text">
              <p className="font-medium">Unable to inspect worktree</p>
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
                    {badge.label}
                  </span>
                ))}
                {detail.hasIgnoredFiles && (
                  <span className="rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro font-medium text-warning-text">
                    Ignored ({detail.ignoredCount})
                  </span>
                )}
                {entry.isOpenInTine && !entry.isCurrent && (
                  <span className="rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-micro text-info-text">
                    Open in Tine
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
                        Locked
                        {entry.lockReason ? `: ${entry.lockReason}` : " (no reason recorded)"}
                      </span>
                    </div>
                  )}
                  {(entry.isPrunable || entry.isMissing) && (
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                      <span className="break-words">
                        {entry.isPrunable
                          ? `Prunable${entry.pruneReason ? `: ${entry.pruneReason}` : ""}`
                          : "Working tree directory is missing or temporarily offline."}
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
                  Worktree &amp; Git Identity
                </h3>
                {[
                  {
                    key: "path",
                    label: "Worktree Root Path",
                    value: entry.path,
                    hint: entry.isMain
                      ? "Primary checkout / hub"
                      : "Independent linked working tree",
                  },
                  {
                    key: "gitDir",
                    label: "Per-Worktree Git Directory",
                    value: entry.gitDir,
                    hint: "Owns HEAD, index, staging, and local operation state",
                  },
                  {
                    key: "commonDir",
                    label: "Shared Git Common Directory",
                    value: entry.commonDir,
                    hint: "Shared objects, branches, tags, remotes, stashes, and worktree registry",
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
                          aria-label={`Copy ${item.label}`}
                        >
                          {copiedKey === item.key ? (
                            <Check className="h-3 w-3 text-success-icon" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Copy
                        </button>
                      )}
                    </div>
                    <p className="mt-0.5 break-all font-mono text-caption text-text-strong select-text">
                      {item.value ?? "Unavailable"}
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
                    Current Branch / HEAD
                  </p>
                  <p className="mt-0.5 break-all font-mono text-caption text-text-strong">
                    {entry.isBare
                      ? "Bare repository (no working tree)"
                      : entry.headBranch
                        ? entry.headBranch
                        : entry.isUnborn
                          ? "Unborn HEAD (no commits yet)"
                          : entry.isDetached
                            ? `Detached @ ${formatWorktreeOid(entry.headOid)}`
                            : "Unknown"}
                  </p>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-micro font-medium text-text-muted uppercase">
                      HEAD Commit OID
                    </p>
                    {entry.headOid && (
                      <button
                        type="button"
                        onClick={() => void copyValue("oid", entry.headOid)}
                        className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-micro text-text-muted hover:bg-hover hover:text-text-strong"
                        aria-label="Copy full HEAD SHA"
                      >
                        {copiedKey === "oid" ? (
                          <Check className="h-3 w-3 text-success-icon" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        Copy SHA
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
                      "None"
                    )}
                  </div>
                </div>
                {detail.headSubject && (
                  <div className="min-w-0 sm:col-span-2">
                    <p className="text-micro font-medium text-text-muted uppercase">
                      Commit Summary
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
                      Working Tree Status
                    </h3>
                    {entry.operationInProgress && (
                      <span className="rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro font-medium text-warning-text">
                        Operation: {operationLabel(entry.operationInProgress)}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-caption sm:grid-cols-5">
                    <div>
                      <span className="text-text-muted">Staged:</span>{" "}
                      <span
                        className={
                          entry.stagedCount > 0 ? "font-semibold text-warning-text" : "text-text"
                        }
                      >
                        {entry.stagedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">Unstaged:</span>{" "}
                      <span
                        className={
                          entry.unstagedCount > 0 ? "font-semibold text-warning-text" : "text-text"
                        }
                      >
                        {entry.unstagedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">Untracked:</span>{" "}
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
                      <span className="text-text-muted">Ignored:</span>{" "}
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
                      <span className="text-text-muted">Conflicts:</span>{" "}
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
                      Initialized submodules: {detail.initializedSubmodulePaths.join(", ")}
                    </p>
                  )}
                </section>
              )}

              {/* Actions */}
              <section className="rounded-md border border-border bg-surface p-3">
                <h3 className="mb-2 text-caption font-semibold tracking-wide text-text-secondary uppercase">
                  Actions
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busy || !entry.actions.openInTab.enabled}
                    title={
                      entry.actions.openInTab.reason ??
                      (entry.isOpenInTine
                        ? "Switch to this worktree's tab"
                        : "Open this worktree in an independent tab")
                    }
                    onClick={() => onOpenInTab(detail)}
                    className="inline-flex items-center gap-1 rounded border border-accent-border bg-accent-soft px-2.5 py-1.5 text-caption font-medium text-accent-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {entry.isOpenInTine && !entry.isCurrent ? "Switch to Tab" : "Open in Tab"}
                  </button>
                  {onCreateFromHere && entry.headOid && !entry.isCorrupt && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onCreateFromHere(detail)}
                      className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:opacity-40"
                    >
                      <GitBranch className="h-3 w-3 text-info-icon" />
                      New Worktree from HEAD…
                    </button>
                  )}
                  {!entry.isLocked ? (
                    <button
                      type="button"
                      disabled={busy || !entry.actions.lock.enabled}
                      title={entry.actions.lock.reason ?? "Lock this linked worktree"}
                      onClick={() => onLock(detail)}
                      className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Lock className="h-3 w-3 text-warning-icon" />
                      Lock…
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !entry.actions.unlock.enabled}
                      title={entry.actions.unlock.reason ?? "Unlock this linked worktree"}
                      onClick={() => onUnlock(detail)}
                      className="inline-flex items-center gap-1 rounded border border-warning-border bg-warning-soft px-2.5 py-1.5 text-caption text-warning-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Unlock className="h-3 w-3" />
                      Unlock…
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || !entry.actions.moveWorktree.enabled}
                    title={
                      entry.actions.moveWorktree.reason ??
                      "Move this linked worktree to another directory"
                    }
                    onClick={() => onMove(detail)}
                    className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ArrowRightLeft className="h-3 w-3" />
                    Move…
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.remove.enabled}
                    title={
                      entry.actions.remove.reason ??
                      "Safely remove this clean linked worktree (never deletes its branch)"
                    }
                    onClick={() => onRemove(detail)}
                    className="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-soft px-2.5 py-1.5 text-caption text-danger-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                    Remove…
                  </button>
                  {entry.isPrunable && (
                    <button
                      type="button"
                      disabled={busy || !entry.actions.prune.enabled}
                      title={entry.actions.prune.reason ?? "Preview and prune stale metadata"}
                      onClick={onOpenPrune}
                      className="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-soft px-2.5 py-1.5 text-caption text-danger-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Prune Stale…
                    </button>
                  )}
                </div>

                {(detail.removalBlockers.length > 0 || detail.moveBlockers.length > 0) &&
                  !entry.isMain &&
                  !entry.isBare && (
                    <div className="mt-2.5 space-y-1 rounded border border-border-subtle bg-surface-subtle p-2 text-micro text-text-muted">
                      {detail.removalBlockers.length > 0 && (
                        <div>
                          <span className="font-semibold text-text-secondary">Remove blocked: </span>
                          <span className="break-words">{detail.removalBlockers.join(" · ")}</span>
                        </div>
                      )}
                      {detail.moveBlockers.length > 0 && (
                        <div>
                          <span className="font-semibold text-text-secondary">Move blocked: </span>
                          <span className="break-words">{detail.moveBlockers.join(" · ")}</span>
                        </div>
                      )}
                    </div>
                  )}
                <p className="mt-2 text-micro text-text-faint">
                  Removing a worktree never uses --force, never deletes local branches, and blocks on dirty, untracked, ignored, or unverified files.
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
            Close
          </button>
        </footer>
      </div>
    </dialog>
  );
}
