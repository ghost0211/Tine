import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Globe,
  Loader2,
  RefreshCw,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  buildSubmoduleStatusBadges,
  formatSubmoduleOid,
  formatSubmoduleProxySummary,
  redactSubmoduleUrl,
  submoduleDetailQueryKey,
  type SubmoduleBadgeTone,
} from "@/lib/submoduleModel";
import type { SubmoduleDetail } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

const TONE_CLASS: Record<SubmoduleBadgeTone, string> = {
  emerald: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
  sky: "border-sky-500/40 bg-sky-500/15 text-sky-200",
  amber: "border-amber-500/40 bg-amber-500/15 text-amber-200",
  rose: "border-rose-500/40 bg-rose-500/15 text-rose-200",
  slate: "border-slate-600/70 bg-slate-800/80 text-slate-300",
};

export interface SubmoduleDetailDialogProps {
  repoId: string;
  path: string;
  parentChain: string[];
  busy: boolean;
  onClose: () => void;
  onInit: (detail: SubmoduleDetail) => void;
  onOpenUpdate: (detail: SubmoduleDetail, mode: "checkoutRecorded" | "remote", init: boolean) => void;
  onOpenSync: (detail: SubmoduleDetail) => void;
  onOpenDeinit: (detail: SubmoduleDetail) => void;
  onOpenRemove: (detail: SubmoduleDetail) => void;
  onOpenInTab: (detail: SubmoduleDetail) => void;
  onOpenNetworkSettings?: () => void;
}

export function SubmoduleDetailDialog({
  repoId,
  path,
  parentChain,
  busy,
  onClose,
  onInit,
  onOpenUpdate,
  onOpenSync,
  onOpenDeinit,
  onOpenRemove,
  onOpenInTab,
  onOpenNetworkSettings,
}: SubmoduleDetailDialogProps) {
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
    queryKey: submoduleDetailQueryKey(repoId, path, parentChain),
    queryFn: () => ipc.getSubmoduleDetail(repoId, path, parentChain),
    enabled: ipc.isDesktop(),
    staleTime: 0,
  });

  useEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (openerRef.current?.isConnected) {
        openerRef.current.focus();
      }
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
  const badges = entry ? buildSubmoduleStatusBadges(entry.flags) : [];
  const proxyInfo = entry ? formatSubmoduleProxySummary(entry.proxy) : null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto w-[min(640px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-slate-700 bg-[var(--tine-panel)] p-0 text-xs text-slate-200 shadow-2xl backdrop:bg-black/65"
    >
      <div className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FolderGit2 className="h-4 w-4 shrink-0 text-sky-400" />
              <h2 id={titleId} className="truncate text-sm font-semibold text-white">
                {entry?.name ?? path}
              </h2>
            </div>
            <p
              className="mt-0.5 truncate font-mono text-[11px] text-slate-400"
              title={
                parentChain.length > 0
                  ? `${parentChain.join(" / ")} / ${path}`
                  : path
              }
            >
              {parentChain.length > 0 ? `${parentChain.join(" / ")} / ${path}` : path}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching || busy}
              title="Refresh submodule details"
              aria-label="Refresh submodule details"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin text-emerald-400" : ""}`} />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label="Close submodule details"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              Inspecting submodule…
            </div>
          ) : error ? (
            <div className="rounded-md border border-rose-500/40 bg-rose-950/35 p-3 text-rose-200">
              <p className="font-medium">Unable to read submodule details</p>
              <p className="mt-1 break-words text-[11px] text-rose-200/85">
                {normalizeAppError(error).message}
              </p>
            </div>
          ) : detail && entry ? (
            <>
              {/* Combined state badges */}
              <div className="flex flex-wrap items-center gap-1.5">
                {badges.map((badge) => (
                  <span
                    key={badge.key}
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${TONE_CLASS[badge.tone]}`}
                  >
                    {badge.label}
                  </span>
                ))}
                {entry.isGitFile && (
                  <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400">
                    gitfile
                  </span>
                )}
                {entry.hasNestedSubmodules && (
                  <span className="rounded border border-sky-500/30 bg-sky-950/30 px-1.5 py-0.5 text-[10px] text-sky-200">
                    Has nested submodules
                  </span>
                )}
              </div>

              {/* Warnings / Unavailable reason */}
              {(entry.unavailableReason || detail.safetyWarnings.length > 0) && (
                <div className="space-y-1.5 rounded-md border border-amber-500/35 bg-amber-950/25 p-2.5 text-[11px] text-amber-100">
                  {entry.unavailableReason && (
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span className="break-words">{entry.unavailableReason}</span>
                    </div>
                  )}
                  {detail.safetyWarnings.map((warning) => (
                    <div key={warning} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span className="break-words">{warning}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Three distinct commit OIDs */}
              <section className="rounded-md border border-slate-800 bg-slate-900/50 p-3">
                <h3 className="mb-2 text-[11px] font-semibold tracking-wide text-slate-300 uppercase">
                  Commit Pointers
                </h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {[
                    {
                      key: "head",
                      label: "Parent HEAD Gitlink",
                      oid: entry.headOid,
                      hint: "Last committed pointer",
                    },
                    {
                      key: "index",
                      label: "Parent Index Gitlink",
                      oid: entry.indexOid,
                      hint: "Staged / update target",
                    },
                    {
                      key: "actual",
                      label: "Submodule HEAD",
                      oid: entry.actualHeadOid,
                      hint: "Checked-out commit",
                    },
                  ].map((item) => (
                    <div
                      key={item.key}
                      className="rounded border border-slate-800 bg-slate-950/70 p-2"
                    >
                      <p className="text-[10px] font-medium text-slate-400">
                        {item.label}
                      </p>
                      <div className="mt-1 flex items-center justify-between gap-1">
                        <span
                          className="truncate font-mono text-xs text-slate-100"
                          title={item.oid ?? "None"}
                        >
                          {formatSubmoduleOid(item.oid)}
                        </span>
                        {item.oid && (
                          <button
                            type="button"
                            onClick={() => void copyValue(item.key, item.oid)}
                            className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                            title={`Copy full SHA: ${item.oid}`}
                            aria-label={`Copy ${item.label} SHA`}
                          >
                            {copiedKey === item.key ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </div>
                      <p className="mt-0.5 text-[10px] text-slate-500">{item.hint}</p>
                    </div>
                  ))}
                </div>
              </section>

              {/* URLs, branch, worktree status */}
              <section className="grid grid-cols-1 gap-2 rounded-md border border-slate-800 bg-slate-900/40 p-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-medium text-slate-400 uppercase">
                    Declared URL (.gitmodules)
                  </p>
                  <p
                    className="mt-0.5 break-all font-mono text-[11px] text-slate-200"
                    title={redactSubmoduleUrl(entry.declaredUrl)}
                  >
                    {entry.declaredUrl ? redactSubmoduleUrl(entry.declaredUrl) : "Missing"}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-medium text-slate-400 uppercase">
                    Effective URL (.git/config)
                  </p>
                  <p
                    className="mt-0.5 break-all font-mono text-[11px] text-slate-200"
                    title={redactSubmoduleUrl(entry.effectiveUrl ?? detail.resolvedTargetUrl)}
                  >
                    {entry.effectiveUrl
                      ? redactSubmoduleUrl(entry.effectiveUrl)
                      : "Not registered"}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="flex items-center gap-1 text-[10px] font-medium text-slate-400 uppercase">
                    <GitBranch className="h-3 w-3" />
                    Current State
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-200">
                    {!entry.isCheckedOut
                      ? entry.isInitialized
                        ? "Initialized (not checked out)"
                        : "Not initialized"
                      : entry.currentBranch
                        ? entry.currentBranch
                        : entry.isDetached
                          ? `Detached @ ${formatSubmoduleOid(entry.actualHeadOid)}`
                          : "Unborn HEAD"}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-medium text-slate-400 uppercase">
                    Tracking Branch
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-200">
                    {entry.configuredBranch === "."
                      ? detail.resolvedRemoteBranch
                        ? `. (follows parent: ${detail.resolvedRemoteBranch})`
                        : ". (parent branch unavailable)"
                      : entry.configuredBranch ?? "Default (origin/HEAD)"}
                  </p>
                  {detail.remoteTargetNote && (
                    <p className="mt-0.5 text-[10px] text-slate-400">
                      {detail.remoteTargetNote}
                    </p>
                  )}
                </div>
              </section>

              {/* Worktree status breakdown */}
              {entry.isCheckedOut && (
                <section className="rounded-md border border-slate-800 bg-slate-900/40 p-3">
                  <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-slate-300 uppercase">
                    Submodule Working Tree
                  </h3>
                  <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                    <div>
                      <span className="text-slate-400">Staged:</span>{" "}
                      <span className={detail.stagedCount > 0 ? "font-semibold text-amber-300" : "text-slate-200"}>
                        {detail.stagedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400">Unstaged:</span>{" "}
                      <span className={detail.unstagedCount > 0 ? "font-semibold text-amber-300" : "text-slate-200"}>
                        {detail.unstagedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400">Untracked:</span>{" "}
                      <span className={detail.untrackedCount > 0 ? "font-semibold text-amber-300" : "text-slate-200"}>
                        {detail.untrackedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400">Conflicts:</span>{" "}
                      <span className={detail.conflictCount > 0 ? "font-semibold text-rose-300" : "text-slate-200"}>
                        {detail.conflictCount}
                      </span>
                    </div>
                  </div>
                </section>
              )}

              {/* Proxy Policy */}
              {proxyInfo && (
                <section className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 bg-slate-900/40 px-3 py-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[10px] font-medium text-slate-400 uppercase">
                      <Globe className="h-3 w-3" />
                      Effective HTTP/HTTPS Proxy
                    </p>
                    <p className="mt-0.5 break-all text-[11px] text-slate-200">
                      {proxyInfo.detail}
                    </p>
                    <p className="text-[10px] text-slate-500">
                      Source: {proxyInfo.sourceLabel}
                    </p>
                  </div>
                  {onOpenNetworkSettings && (
                    <button
                      type="button"
                      onClick={onOpenNetworkSettings}
                      className="shrink-0 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                    >
                      Parent Proxy…
                    </button>
                  )}
                </section>
              )}

              {/* Operations */}
              <section className="rounded-md border border-slate-800 bg-slate-900/40 p-3">
                <h3 className="mb-2 text-[11px] font-semibold tracking-wide text-slate-300 uppercase">
                  Actions
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busy || !entry.actions.openInTab.enabled}
                    title={entry.actions.openInTab.reason ?? "Open submodule in a new repository tab"}
                    onClick={() => onOpenInTab(detail)}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-100 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Open in New Tab
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.init.enabled}
                    title={
                      entry.actions.init.reason ??
                      "Register configuration in .git/config only (does not download files)"
                    }
                    onClick={() => onInit(detail)}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-100 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Init (Config Only)
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.initAndUpdate.enabled}
                    title={
                      entry.actions.initAndUpdate.reason ??
                      "Initialize (if needed), fetch, and check out the commit recorded in the parent index"
                    }
                    onClick={() => onOpenUpdate(detail, "checkoutRecorded", !entry.isInitialized)}
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Download className="h-3 w-3" />
                    {entry.isInitialized ? "Update to Recorded" : "Init & Update"}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.updateToRemote.enabled}
                    title={
                      entry.actions.updateToRemote.reason ??
                      "Fetch and check out the configured remote tracking branch"
                    }
                    onClick={() => onOpenUpdate(detail, "remote", !entry.isInitialized)}
                    className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-[11px] text-sky-200 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Update to Remote…
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.sync.enabled}
                    title={entry.actions.sync.reason ?? "Sync URL from .gitmodules into local Git config"}
                    onClick={() => onOpenSync(detail)}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-100 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Sync URL…
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.deinit.enabled}
                    title={entry.actions.deinit.reason ?? "Remove checked-out files while keeping .gitmodules and gitlink"}
                    onClick={() => onOpenDeinit(detail)}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-950/35 px-2.5 py-1.5 text-[11px] text-amber-200 hover:bg-amber-900/40 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Unplug className="h-3 w-3" />
                    Deinit…
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.remove.enabled}
                    title={entry.actions.remove.reason ?? "Remove submodule from parent index and .gitmodules (does not delete .git/modules)"}
                    onClick={() => onOpenRemove(detail)}
                    className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-950/35 px-2.5 py-1.5 text-[11px] text-rose-200 hover:bg-rose-900/40 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                    Remove…
                  </button>
                </div>
                <p className="mt-2 text-[10px] text-slate-500">
                  Init only registers the URL in .git/config. Update checks out the commit recorded in the parent index without --force. No operation auto-commits changes in the parent repository.
                </p>
              </section>
            </>
          ) : null}
        </div>

        <footer className="flex shrink-0 justify-end border-t border-slate-800 px-4 py-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
          >
            Close
          </button>
        </footer>
      </div>
    </dialog>
  );
}
