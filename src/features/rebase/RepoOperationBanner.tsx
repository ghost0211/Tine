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
  const queryClient = useQueryClient();
  const setLastError = (error: AppError | null) =>
    useUiStore.getState().setRepoError(repoId, error);
  const [busy, setBusy] = useState<ActionKind | null>(null);
  const [confirmation, setConfirmation] = useState<"skip" | "abort" | null>(null);

  const effectiveConflicts = conflictCount;
  const actions = availableOperationActions(operation);
  const canContinue = canContinueOperation(operation, effectiveConflicts);
  const progress = formatOperationProgress(operation);
  const reason =
    operation.pauseReason === "conflict" && effectiveConflicts === 0
      ? null
      : pauseReasonLabel(operation.pauseReason);
  const isConflict = effectiveConflicts > 0;

  const requestAction = (kind: ActionKind) => {
    if (busy) return;
    const purpose = { continue: "Continuing", skip: "Skipping", abort: "Aborting" }[kind];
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
        const outcome = { continue: "completed", skip: "skipped", abort: "aborted" }[kind];
        onCompleted(`${operationTitle(operation.kind)} ${outcome}.`);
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
          ? "border-rose-500/40 bg-rose-950/55 text-rose-100"
          : "border-amber-500/35 bg-amber-950/35 text-amber-100"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {isConflict ? (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
        ) : (
          <GitBranch className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-white">
              {operation.kind === "rebase"
                ? progress
                : `${operationTitle(operation.kind, operation.interactive)} in progress`}
            </span>
            {operation.kind === "rebase" && operation.headBranch && (
              <span className="rounded border border-slate-600/70 bg-slate-900/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                {operation.headBranch}
              </span>
            )}
            {reason && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                  isConflict
                    ? "bg-rose-500/25 text-rose-100"
                    : "bg-amber-500/20 text-amber-100"
                }`}
              >
                {reason}
              </span>
            )}
            {operation.stoppedShortOid && (
              <span className="truncate font-mono text-[11px] text-slate-300">
                {operation.stoppedShortOid}
                {operation.stoppedSubject ? ` · ${operation.stoppedSubject}` : ""}
              </span>
            )}
            {operation.progressCurrent !== null && operation.progressTotal !== null && (
              <span className="h-1.5 w-24 overflow-hidden rounded bg-slate-800">
                <span
                  className="block h-full bg-emerald-400"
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
          <p className="mt-0.5 text-[11px] opacity-90">
            {pauseReasonText(operation, effectiveConflicts)}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {isConflict && (
          <button
            type="button"
            onClick={onOpenChanges}
            className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-900/50 px-2 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-800/60"
          >
            <FileDiff className="h-3.5 w-3.5" />
            Open Local Changes
          </button>
        )}
        {actions.continue && (
          <button
            type="button"
            disabled={!canContinue || busy !== null}
            onClick={() => requestAction("continue")}
            title={
              effectiveConflicts > 0
                ? "Resolve and stage all conflicts before continuing"
                : "Continue operation"
            }
            className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-400"
          >
            {busy === "continue" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Continue
          </button>
        )}
        {actions.skip && !confirmation && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => setConfirmation("skip")}
            title="Skip the current commit"
            className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {busy === "skip" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <SkipForward className="h-3.5 w-3.5" />
            )}
            Skip
          </button>
        )}
        {actions.abort &&
          (confirmation ? (
            <>
              <span className="text-rose-200">
                {confirmation === "skip"
                  ? "Skipping discards changes for this step."
                  : "Aborting can discard conflict resolutions."}
              </span>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirmation(null)}
                className="rounded-md border border-slate-600 bg-slate-900/80 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                Keep Going
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => requestAction(confirmation)}
                className="inline-flex items-center gap-1 rounded-md bg-rose-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
              >
                {busy === "abort" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {confirmation === "abort" ? "Confirm Abort" : "Confirm Skip"}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmation("abort")}
              title="Abort operation"
              className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-950/35 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-900/50 disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              Abort
            </button>
          ))}
      </div>
    </div>
  );
}
