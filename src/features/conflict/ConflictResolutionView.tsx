import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { conflictLabel } from "@/lib/format";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { formatLfsBytes, formatShortLfsOid } from "@/lib/lfsModel";
import { refreshRepo } from "@/lib/repoRefresh";
import type { AppError, ConflictFile, ConflictSide } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import { BinaryConflictView } from "./BinaryConflictView";
import { DeleteConflictView } from "./DeleteConflictView";
import {
  ConflictDialog,
  StaleSnapshotDialog,
  dialogDangerButton,
  dialogPrimaryButton,
  dialogSecondaryButton,
} from "./ConflictDialog";
import {
  isStaleSnapshotError,
  isUnresolvedConflictsError,
} from "./conflictModel";

interface ConflictResolutionViewProps {
  repoId: string;
  file: ConflictFile;
  onClose: () => void;
  onResolved: (path: string) => void;
  onReload: () => void;
}

function isDeleteConflict(kind: ConflictFile["conflictKind"]): boolean {
  return [
    "bothDeleted",
    "addedByUs",
    "addedByThem",
    "deletedByUs",
    "deletedByThem",
  ].includes(kind);
}

export function ConflictResolutionView({
  repoId,
  file,
  onClose,
  onResolved,
  onReload,
}: ConflictResolutionViewProps) {
  const queryClient = useQueryClient();
  const setLastError = (error: AppError | null) =>
    useUiStore.getState().setRepoError(repoId, error);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [staleError, setStaleError] = useState<AppError | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [unresolvedDialog, setUnresolvedDialog] = useState<{
    message: string;
    retry: () => void;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setBusyAction(null);
    setStaleError(null);
    setDeleteConfirm(false);
    setUnresolvedDialog(null);
  }, [file.snapshot.snapshotId, file.path]);

  const finishSuccess = async () => {
    await refreshRepo(queryClient, repoId, true);
    void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    onResolved(file.path);
  };

  const handleResult = async (
    result: Awaited<ReturnType<typeof ipc.resolveConflictWithSide>>,
  ) => {
    if (result.stageError) {
      setLastError(result.stageError);
      setNotice(
        result.notice ??
          `Working tree updated, but staging failed: ${result.stageError.message}`,
      );
      await refreshRepo(queryClient, repoId, false);
      onReload();
      return;
    }
    if (result.resolved) {
      await finishSuccess();
    }
  };

  const handleError = (err: unknown) => {
    const appError = normalizeAppError(err);
    if (isStaleSnapshotError(appError)) {
      setStaleError(appError);
      return;
    }
    setLastError(appError);
    setNotice(appError.message);
  };

  const runSide = async (side: ConflictSide) => {
    if (busyAction) return;
    setBusyAction(side);
    setNotice(null);
    setLastError(null);
    try {
      const result = await ipc.resolveConflictWithSide(
        repoId,
        file.path,
        file.snapshot.snapshotId,
        side,
      );
      await handleResult(result);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const runKeepWorktree = async (confirmUnresolved = false) => {
    if (busyAction) return;
    setBusyAction("keep");
    setNotice(null);
    setLastError(null);
    try {
      const result = await ipc.resolveConflict(
        repoId,
        file.path,
        file.snapshot.snapshotId,
        confirmUnresolved,
      );
      await handleResult(result);
    } catch (err) {
      const appError = normalizeAppError(err);
      if (isUnresolvedConflictsError(appError)) {
        setUnresolvedDialog({
          message: appError.message,
          retry: () => {
            setUnresolvedDialog(null);
            void runKeepWorktree(true);
          },
        });
      } else {
        handleError(appError);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const runDelete = async () => {
    if (busyAction) return;
    setBusyAction("delete");
    setDeleteConfirm(false);
    setNotice(null);
    setLastError(null);
    try {
      const result = await ipc.resolveConflictAsDeleted(
        repoId,
        file.path,
        file.snapshot.snapshotId,
      );
      await handleResult(result);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const deleteView = isDeleteConflict(file.conflictKind);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--tine-bg)]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[var(--tine-panel)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-600 hover:text-white"
            title="Back to Local Changes"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Conflicts
          </button>
          <span
            className="truncate font-mono text-xs text-slate-100"
            title={file.path}
          >
            {file.path}
          </span>
          <span className="shrink-0 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-200">
            {conflictLabel(file.conflictKind)}
          </span>
          <span className="hidden shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 sm:inline">
            {file.sources.operationLabel}
          </span>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-slate-400">
          {busyAction && (
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Working…
            </span>
          )}
        </div>
      </div>

      {notice && (
        <div className="flex shrink-0 items-start gap-2 border-b border-amber-500/30 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-100">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span className="min-w-0 flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 rounded px-1 text-amber-200 hover:bg-amber-900/50"
          >
            Dismiss
          </button>
        </div>
      )}

      {file.lfsMeta && (
        <div className="shrink-0 border-b border-sky-500/30 bg-sky-950/20 px-3 py-2 text-[11px]">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-sky-200">
            Git LFS Conflict Metadata (Whole-File Actions Only)
          </p>
          <dl className="grid grid-cols-1 gap-1 font-mono text-[10px] sm:grid-cols-3">
            {[file.lfsMeta.base, file.lfsMeta.ours, file.lfsMeta.theirs].map(
              (stage) =>
                stage && (
                  <div
                    key={stage.label}
                    className="rounded border border-slate-800 bg-slate-950/60 px-2 py-1"
                  >
                    <dt className="text-slate-400">{stage.label}</dt>
                    <dd className="text-slate-200">
                      {formatShortLfsOid(stage.oid, 12)} · {formatLfsBytes(stage.size)}
                      {stage.cached === true
                        ? " (cached)"
                        : stage.cached === false
                          ? " (missing)"
                          : ""}
                    </dd>
                  </div>
                ),
            )}
          </dl>
        </div>
      )}

      <div className="min-h-0 flex-1">
        {deleteView ? (
          <DeleteConflictView
            file={file}
            busyAction={busyAction}
            onUseSide={(side) => void runSide(side)}
            onKeepWorktree={() => void runKeepWorktree(false)}
            onDelete={() => setDeleteConfirm(true)}
          />
        ) : (
          <BinaryConflictView
            file={file}
            busyAction={busyAction}
            onUseSide={(side) => void runSide(side)}
            onKeepWorktree={() => void runKeepWorktree(false)}
            onDelete={() => setDeleteConfirm(true)}
          />
        )}
      </div>

      {deleteConfirm && (
        <ConflictDialog
          title="Delete file and mark resolved?"
          tone="danger"
          busy={busyAction !== null}
          onCancel={() => setDeleteConfirm(false)}
          footer={
            <>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setDeleteConfirm(false)}
                className={dialogSecondaryButton}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runDelete()}
                className={dialogDangerButton}
              >
                {busyAction === "delete" ? "Deleting…" : "Delete & Resolve"}
              </button>
            </>
          }
        >
          <p>
            This removes the working tree file (if present) and resolves the
            conflict as a deletion in the Git index:
          </p>
          <p className="break-all rounded bg-slate-900 p-2 font-mono text-slate-100">
            {file.path}
          </p>
          <p className="text-[11px] text-rose-200">
            This affects only this conflict file. Other conflicted files keep
            their current state.
          </p>
        </ConflictDialog>
      )}

      {unresolvedDialog && (
        <ConflictDialog
          title="Confirm conflict resolution"
          tone="warning"
          onCancel={() => setUnresolvedDialog(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setUnresolvedDialog(null)}
                className={dialogSecondaryButton}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={unresolvedDialog.retry}
                className={dialogPrimaryButton}
              >
                Mark Resolved Anyway
              </button>
            </>
          }
        >
          <p>{unresolvedDialog.message}</p>
          <p className="text-[11px] text-amber-100">
            Only continue if you have reviewed the full working tree file.
          </p>
        </ConflictDialog>
      )}

      {staleError && (
        <StaleSnapshotDialog
          error={staleError}
          onKeepEditing={() => setStaleError(null)}
          onReload={() => {
            setStaleError(null);
            onReload();
          }}
        />
      )}
    </div>
  );
}
