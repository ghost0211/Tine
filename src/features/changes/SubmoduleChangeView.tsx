import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ExternalLink,
  FolderGit2,
  Loader2,
  Minus,
  Plus,
} from "lucide-react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  formatSubmoduleOid,
  submoduleDetailQueryKey,
} from "@/lib/submoduleModel";
import type { StatusEntry } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

export function SubmoduleChangeView({
  repoId,
  entry,
  section,
  busy,
  onStage,
  onUnstage,
  onOpenRepoPath,
}: {
  repoId: string;
  entry: StatusEntry;
  section: "staged" | "unstaged";
  busy: boolean;
  onStage: () => void;
  onUnstage: () => void;
  onOpenRepoPath?: (path: string) => void;
}) {
  const {
    data: detail,
    isLoading,
    error,
  } = useQuery({
    queryKey: submoduleDetailQueryKey(repoId, entry.path),
    queryFn: () => ipc.getSubmoduleDetail(repoId, entry.path),
    enabled: ipc.isDesktop(),
    staleTime: 0,
  });

  const sub = detail?.entry ?? null;
  const recordedOid = sub?.headOid ?? entry.headOid ?? null;
  const stagedOid = sub?.indexOid ?? entry.indexOid ?? null;
  const currentOid = sub?.actualHeadOid ?? null;
  const commitChanged = Boolean(
    entry.submoduleCommitChanged || sub?.hasCommitDrift,
  );
  const modifiedContent = Boolean(
    entry.submoduleModified || sub?.hasStagedChanges || sub?.hasUnstagedChanges,
  );
  const untrackedContent = Boolean(
    entry.submoduleUntracked || sub?.hasUntrackedFiles,
  );

  const openSubmoduleTab = async () => {
    try {
      const verified = await ipc.verifySubmoduleOpenPath(repoId, entry.path);
      onOpenRepoPath?.(verified);
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--tine-bg)]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[var(--tine-panel)] px-4 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <FolderGit2 className="h-4 w-4 shrink-0 text-sky-400" />
          <span className="truncate font-mono font-semibold text-slate-100" title={entry.path}>
            Submodule: {entry.path}
          </span>
          <span className="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-200">
            gitlink 160000
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={!sub?.actions.openInTab.enabled || !onOpenRepoPath}
            title={
              sub?.actions.openInTab.reason ??
              "Open submodule in a new repository tab"
            }
            onClick={() => void openSubmoduleTab()}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-100 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ExternalLink className="h-3 w-3" />
            Open in New Tab
          </button>
          {section === "staged" ? (
            <button
              type="button"
              disabled={busy}
              onClick={onUnstage}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-100 hover:bg-slate-700 disabled:opacity-40"
            >
              <Minus className="h-3 w-3" />
              Unstage Pointer
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onStage}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
            >
              <Plus className="h-3 w-3" />
              Stage Pointer
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
        {isLoading && (
          <div className="flex items-center gap-2 text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            Loading submodule pointer summary…
          </div>
        )}
        {error && (
          <div className="flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-950/35 p-3 text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{normalizeAppError(error).message}</span>
          </div>
        )}

        <section className="grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-800 bg-[var(--tine-panel)] p-3">
            <p className="text-[10px] font-medium text-slate-400 uppercase">
              Recorded (HEAD)
            </p>
            <p className="mt-1 font-mono text-sm text-slate-100" title={recordedOid ?? "None"}>
              {formatSubmoduleOid(recordedOid)}
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[var(--tine-panel)] p-3">
            <p className="text-[10px] font-medium text-slate-400 uppercase">
              Staged (Index)
            </p>
            <p className="mt-1 font-mono text-sm text-emerald-200" title={stagedOid ?? "None"}>
              {formatSubmoduleOid(stagedOid)}
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[var(--tine-panel)] p-3">
            <p className="text-[10px] font-medium text-slate-400 uppercase">
              Current (Submodule HEAD)
            </p>
            <p
              className={`mt-1 font-mono text-sm ${
                currentOid && stagedOid && currentOid !== stagedOid
                  ? "text-amber-200"
                  : "text-slate-100"
              }`}
              title={currentOid ?? "None"}
            >
              {formatSubmoduleOid(currentOid)}
            </p>
          </div>
        </section>

        <section className="max-w-2xl space-y-1.5 rounded-lg border border-slate-800 bg-[var(--tine-panel)] p-4">
          <div className="grid grid-cols-2 gap-y-1.5 sm:grid-cols-3">
            <div>
              <span className="text-slate-400">Commit changed:</span>{" "}
              <strong className={commitChanged ? "text-amber-300" : "text-slate-200"}>
                {commitChanged ? "Yes" : "No"}
              </strong>
            </div>
            <div>
              <span className="text-slate-400">Modified content:</span>{" "}
              <strong className={modifiedContent ? "text-amber-300" : "text-slate-200"}>
                {modifiedContent ? "Yes" : "No"}
              </strong>
            </div>
            <div>
              <span className="text-slate-400">Untracked content:</span>{" "}
              <strong className={untrackedContent ? "text-amber-300" : "text-slate-200"}>
                {untrackedContent ? "Yes" : "No"}
              </strong>
            </div>
          </div>
          <p className="pt-2 text-[11px] leading-5 text-slate-400">
            Submodule entries track a single commit pointer (gitlink). Staging or unstaging updates only the pointer in the parent repository — it never stages or commits files inside the submodule. Line/hunk staging and ordinary file discard are disabled to protect submodule data.
          </p>
        </section>
      </div>
    </div>
  );
}
