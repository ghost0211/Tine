import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ExternalLink,
  FolderGit2,
  Loader2,
  Minus,
  Plus,
} from "lucide-react";
import { useI18n } from "@/i18n";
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
  const { t } = useI18n();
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
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-panel px-4 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <FolderGit2 className="h-4 w-4 shrink-0 text-info-icon" />
          <span className="truncate font-mono font-semibold text-text-strong" title={entry.path}>
            {t("changes.submodule.title", { path: entry.path })}
          </span>
          <span className="shrink-0 rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-micro text-info-text">
            {t("changes.submodule.gitlinkBadge")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={!sub?.actions.openInTab.enabled || !onOpenRepoPath}
            title={
              sub?.actions.openInTab.reason ??
              t("changes.submodule.openInTabTooltip")
            }
            onClick={() => void openSubmoduleTab()}
            className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1 text-caption text-text-strong hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ExternalLink className="h-3 w-3" />
            {t("common.openInNewTab")}
          </button>
          {section === "staged" ? (
            <button
              type="button"
              disabled={busy}
              onClick={onUnstage}
              className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1 text-caption text-text-strong hover:bg-control-hover disabled:opacity-40"
            >
              <Minus className="h-3 w-3" />
              {t("changes.submodule.unstagePointer")}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onStage}
              className="inline-flex items-center gap-1 rounded border border-accent-border bg-accent-soft px-2.5 py-1 text-caption font-medium text-accent-text hover:opacity-90 disabled:opacity-40"
            >
              <Plus className="h-3 w-3" />
              {t("changes.submodule.stagePointer")}
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
        {isLoading && (
          <div className="flex items-center gap-2 text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
            {t("changes.submodule.loading")}
          </div>
        )}
        {error && (
          <div className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft p-3 text-danger-text">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
            <span>{normalizeAppError(error).message}</span>
          </div>
        )}

        <section className="grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-border bg-panel p-3">
            <p className="text-micro font-medium text-text-muted uppercase">
              {t("changes.submodule.recordedHead")}
            </p>
            <p className="mt-1 font-mono text-sm text-text-strong" title={recordedOid ?? t("common.none")}>
              {formatSubmoduleOid(recordedOid)}
            </p>
          </div>
          <div className="rounded-lg border border-border bg-panel p-3">
            <p className="text-micro font-medium text-text-muted uppercase">
              {t("changes.submodule.stagedIndex")}
            </p>
            <p className="mt-1 font-mono text-sm text-accent-text" title={stagedOid ?? t("common.none")}>
              {formatSubmoduleOid(stagedOid)}
            </p>
          </div>
          <div className="rounded-lg border border-border bg-panel p-3">
            <p className="text-micro font-medium text-text-muted uppercase">
              {t("changes.submodule.currentHead")}
            </p>
            <p
              className={`mt-1 font-mono text-sm ${
                currentOid && stagedOid && currentOid !== stagedOid
                  ? "text-warning-text"
                  : "text-text-strong"
              }`}
              title={currentOid ?? t("common.none")}
            >
              {formatSubmoduleOid(currentOid)}
            </p>
          </div>
        </section>

        <section className="max-w-2xl space-y-1.5 rounded-lg border border-border bg-panel p-4">
          <div className="grid grid-cols-2 gap-y-1.5 sm:grid-cols-3">
            <div>
              <span className="text-text-muted">{t("changes.submodule.commitChanged")}</span>{" "}
              <strong className={commitChanged ? "text-warning-text" : "text-text-strong"}>
                {commitChanged ? t("common.yes") : t("common.no")}
              </strong>
            </div>
            <div>
              <span className="text-text-muted">{t("changes.submodule.modifiedContent")}</span>{" "}
              <strong className={modifiedContent ? "text-warning-text" : "text-text-strong"}>
                {modifiedContent ? t("common.yes") : t("common.no")}
              </strong>
            </div>
            <div>
              <span className="text-text-muted">{t("changes.submodule.untrackedContent")}</span>{" "}
              <strong className={untrackedContent ? "text-warning-text" : "text-text-strong"}>
                {untrackedContent ? t("common.yes") : t("common.no")}
              </strong>
            </div>
          </div>
          <p className="pt-2 text-caption leading-5 text-text-muted">
            {t("changes.submodule.explanation")}
          </p>
        </section>
      </div>
    </div>
  );
}
