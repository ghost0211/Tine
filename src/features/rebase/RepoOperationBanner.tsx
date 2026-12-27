import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  FileDiff,
  GitBranch,
  Loader2,
  Play,
  SkipForward,
  X,
} from "lucide-react";
import { useState } from "react";
import { guardConflictLeave } from "@/features/conflict/conflictGuard";
import { useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRepo } from "@/lib/repoRefresh";
import type { AppError, RepoOperationState } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import {
  availableOperationActions,
  canContinueOperation,
  formatOperationProgress,
  operationTitle,
  pauseReasonLabel,
  pauseReasonText,
} from "./rebasePlan";

interface RepoOperationBannerProps {
  repoId: string;
  operation: RepoOperationState;
  conflictCount: number;
  onOpenChanges: () => void;
  onLeaveConflict: () => void;
  onCompleted: (message: string) => void;
}

type ActionKind = "continue" | "skip" | "abort";

export function RepoOperationBanner({
  repoId,
  operation,
  conflictCount,
  onOpenChanges,
  onLeaveConflict,
  onCompleted,
}: RepoOperationBannerProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const setLastError = (error: AppError | null) =>
    useUiStore.getState().setRepoError(repoId, error);
  const [busy, setBusy] = useState<ActionKind | null>(null);
  const [confirmation, setConfirmation] = useState<"skip" | "abort" | null>(null);

  const effectiveConflicts = conflictCount;
  const actions = availableOperationActions(operation);
  const canContinue = canContinueOperation(operation, effectiveConflicts);
  const progress = formatOperationProgress(operation, t);
  const reason =
    operation.pauseReason === "conflict" && effectiveConflicts === 0
      ? null
      : pauseReasonLabel(operation.pauseReason, t);
  const isConflict = effectiveConflicts > 0;

  const requestAction = (kind: ActionKind) => {
    if (busy) return;
    const purpose = {
      continue: t("rebase.banner.purposeContinue"),
      skip: t("rebase.banner.purposeSkip"),
      abort: t("rebase.banner.purposeAbort"),
    }[kind];
    guardConflictLeave(repoId, purpose, () => {
      if (useUiStore.getState().activeRepoId !== repoId) return;
      onLeaveConflict();
      void runAction(kind);
    });
  };

  const runAction = async (kind: ActionKind) => {
    if (busy) return;
    setBusy(kind);
    setConfirmation(null);
    setLastError(null);
    try {
      let response;
      if (operation.kind === "rebase") {
        response =
          kind === "continue"
            ? await ipc.continueRebase(repoId, operation)
            : kind === "skip"
              ? await ipc.skipRebase(repoId, operation)
              : await ipc.abortRebase(repoId, operation);
      } else {
        response =
          kind === "continue"
            ? await ipc.continueRepoOperation(repoId, operation)
            : kind === "skip"
              ? await ipc.skipRepoOperation(repoId, operation)
              : await ipc.abortRepoOperation(repoId, operation);
      }
      queryClient.setQueryData(["repo", repoId, "rebaseState"], response);
      if (useUiStore.getState().activeRepoId === repoId) {
        await refreshRepo(queryClient, repoId, true);
      } else {
        useUiStore.getState().updateRepoRuntime(repoId, {
          pendingRefresh: true,
        });
      }
      if (
        !response.operation &&
        (operation.kind === "cherryPick" || operation.kind === "revert") &&
        useUiStore.getState().activeRepoId === repoId
      ) {
        const opName = operationTitle(operation.kind, false, t);
        const message =
          kind === "continue"
            ? t("rebase.banner.completedNotice", { operation: opName })
            : kind === "skip"
              ? t("rebase.banner.skippedNotice", { operation: opName })
              : t("rebase.banner.abortedNotice", { operation: opName });
        onCompleted(message);
      }
    } catch (err) {
      const error = normalizeAppError(err);
      setLastError(error);
      void queryClient.invalidateQueries({
        queryKey: ["repo", repoId, "rebaseState"],
      });
      if (useUiStore.getState().activeRepoId === repoId) {
        void refreshRepo(queryClient, repoId, true);
      } else {
        useUiStore.getState().updateRepoRuntime(repoId, {
          pendingRefresh: true,
        });
      }
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
      setBusy(null);
    }
  };

  return (
    <div
      role="status"
      className={`flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-2 text-xs ${
        isConflict
          ? "border-danger-border bg-danger-soft text-danger-text"
          : "border-warning-border bg-warning-soft text-warning-text"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {isConflict ? (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
        ) : (
          <GitBranch className="mt-0.5 h-4 w-4 shrink-0 text-warning-icon" />
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-text-strong">
              {operation.kind === "rebase"
                ? progress
                : t("rebase.banner.inProgress", {
                    operation: operationTitle(operation.kind, operation.interactive, t),
                  })}
            </span>
            {operation.kind === "rebase" && operation.headBranch && (
              <span className="rounded border border-border-strong bg-surface/80 px-1.5 py-0.5 font-mono text-micro text-text">
                {operation.headBranch}
              </span>
            )}
            {reason && (
              <span
                className={`rounded px-1.5 py-0.5 text-micro font-semibold ${
                  isConflict
                    ? "border border-danger-border bg-danger-soft text-danger-text"
                    : "border border-warning-border bg-warning-soft text-warning-text"
                }`}
              >
                {reason}
              </span>
            )}
            {operation.stoppedShortOid && (
              <span className="truncate font-mono text-caption text-text-secondary">
                {operation.stoppedShortOid}
                {operation.stoppedSubject ? ` · ${operation.stoppedSubject}` : ""}
              </span>
            )}
            {operation.progressCurrent !== null && operation.progressTotal !== null && (
              <span className="h-1.5 w-24 overflow-hidden rounded bg-surface-subtle">
                <span
                  className="block h-full bg-accent"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        (operation.progressCurrent /
                          Math.max(1, operation.progressTotal)) *
                          100,
                      ),
                    )}%`,
                  }}
                />
              </span>
            )}
          </div>
          <p className="mt-0.5 text-caption opacity-90">
            {pauseReasonText(operation, effectiveConflicts, t)}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {isConflict && (
          <button
            type="button"
            onClick={onOpenChanges}
            className="inline-flex items-center gap-1 rounded-md border border-danger-border bg-danger-soft px-2 py-1 text-caption font-medium text-danger-text hover:bg-hover"
          >
            <FileDiff className="h-3.5 w-3.5" />
            {t("rebase.banner.openLocalChanges")}
          </button>
        )}
        {actions.continue && (
          <button
            type="button"
            disabled={!canContinue || busy !== null}
            onClick={() => requestAction("continue")}
            title={
              effectiveConflicts > 0
                ? t("rebase.banner.continueBlockedTooltip")
                : t("rebase.banner.continueTooltip")
            }
            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-caption font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            {busy === "continue" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {t("common.continue")}
          </button>
        )}
        {actions.skip && !confirmation && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => setConfirmation("skip")}
            title={t("rebase.banner.skipTooltip")}
            className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2.5 py-1 text-caption font-medium text-text hover:bg-control-hover disabled:opacity-50"
          >
            {busy === "skip" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <SkipForward className="h-3.5 w-3.5" />
            )}
            {t("common.skip")}
          </button>
        )}
        {actions.abort &&
          (confirmation ? (
            <>
              <span className="text-danger-text">
                {confirmation === "skip"
                  ? t("rebase.banner.skipConfirmHint")
                  : t("rebase.banner.abortConfirmHint")}
              </span>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirmation(null)}
                className="rounded-md border border-border-strong bg-control-bg px-2 py-1 text-caption text-text hover:bg-control-hover disabled:opacity-50"
              >
                {t("common.keepGoing")}
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => requestAction(confirmation)}
                className="inline-flex items-center gap-1 rounded-md bg-danger-solid px-2.5 py-1 text-caption font-semibold text-danger-fg hover:bg-danger-solid-hover disabled:opacity-50"
              >
                {busy === "abort" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {confirmation === "abort"
                  ? t("rebase.banner.confirmAbort")
                  : t("rebase.banner.confirmSkip")}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmation("abort")}
              title={t("rebase.banner.abortTooltip")}
              className="inline-flex items-center gap-1 rounded-md border border-danger-border bg-danger-soft px-2.5 py-1 text-caption font-medium text-danger-text hover:bg-hover disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              {t("common.abort")}
            </button>
          ))}
      </div>
    </div>
  );
}
