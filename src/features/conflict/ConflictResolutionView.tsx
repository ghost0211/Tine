import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "@/i18n";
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
  const { t } = useI18n();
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
          t("conflict.stageFailedUpdated", { message: result.stageError.message }),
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
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-panel px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2 py-1 text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong"
            title={t("conflict.backPlainTooltip")}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t("conflict.backButton")}
          </button>
          <span
            className="truncate font-mono text-xs text-text-strong"
            title={file.path}
          >
            {file.path}
          </span>
          <span className="shrink-0 rounded border border-danger-border bg-danger-soft px-1.5 py-0.5 text-micro font-medium text-danger-text">
            {conflictLabel(file.conflictKind)}
          </span>
          <span className="hidden shrink-0 rounded border border-border-strong bg-surface px-1.5 py-0.5 text-micro text-text-secondary sm:inline">
            {file.sources.operationLabel}
          </span>
        </div>
        <div className="flex items-center gap-2 text-caption text-text-muted">
          {busyAction && (
            <span className="inline-flex items-center gap-1 text-accent-text">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t("conflict.working")}
            </span>
          )}
        </div>
      </div>

      {notice && (
        <div className="flex shrink-0 items-start gap-2 border-b border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
          <span className="min-w-0 flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 rounded px-1 text-warning-text hover:bg-hover"
          >
            {t("common.dismiss")}
          </button>
        </div>
      )}

      {file.lfsMeta && (
        <div className="shrink-0 border-b border-info-border bg-info-soft px-3 py-2 text-caption">
          <p className="mb-1 text-micro font-semibold uppercase tracking-wide text-info-text">
            {t("conflict.lfs.heading")}
          </p>
          <dl className="grid grid-cols-1 gap-1 font-mono text-micro sm:grid-cols-3">
            {[file.lfsMeta.base, file.lfsMeta.ours, file.lfsMeta.theirs].map(
              (stage) =>
                stage && (
                  <div
                    key={stage.label}
                    className="rounded border border-border bg-surface px-2 py-1"
                  >
                    <dt className="text-text-muted">{stage.label}</dt>
                    <dd className="text-text">
                      {formatShortLfsOid(stage.oid, 12)} · {formatLfsBytes(stage.size)}
                      {stage.cached === true
                        ? t("conflict.lfs.cached")
                        : stage.cached === false
                          ? t("conflict.lfs.missing")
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
          title={t("conflict.modal.deleteTitle")}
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
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runDelete()}
                className={dialogDangerButton}
              >
                {busyAction === "delete"
                  ? t("conflict.modal.deleting")
                  : t("conflict.modal.deleteConfirm")}
              </button>
            </>
          }
        >
          <p>{t("conflict.modal.deleteBody")}</p>
          <p className="break-all rounded border border-border bg-surface p-2 font-mono text-text-strong">
            {file.path}
          </p>
          <p className="text-caption text-danger-text">
            {t("conflict.modal.deleteWarning")}
          </p>
        </ConflictDialog>
      )}

      {unresolvedDialog && (
        <ConflictDialog
          title={t("conflict.modal.confirmResolutionTitle")}
          tone="warning"
          onCancel={() => setUnresolvedDialog(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setUnresolvedDialog(null)}
                className={dialogSecondaryButton}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={unresolvedDialog.retry}
                className={dialogPrimaryButton}
              >
                {t("conflict.modal.markResolvedAnyway")}
              </button>
            </>
          }
        >
          <p>{unresolvedDialog.message}</p>
          <p className="text-caption text-warning-text">
            {t("conflict.modal.confirmResolutionHint")}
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
