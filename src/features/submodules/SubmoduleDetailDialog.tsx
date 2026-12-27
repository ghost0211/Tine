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
import { useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { redactSensitiveText } from "@/lib/proxyModel";
import {
  buildSubmoduleStatusBadges,
  formatSubmoduleOid,
  redactSubmoduleUrl,
  submoduleDetailQueryKey,
  type SubmoduleBadgeTone,
  type SubmoduleStatusBadge,
} from "@/lib/submoduleModel";
import type { SubmoduleDetail, SubmoduleProxyInfo } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

const TONE_CLASS: Record<SubmoduleBadgeTone, string> = {
  emerald: "border-success-border bg-success-soft text-success-text",
  sky: "border-info-border bg-info-soft text-info-text",
  amber: "border-warning-border bg-warning-soft text-warning-text",
  rose: "border-danger-border bg-danger-soft text-danger-text",
  slate: "border-border-strong bg-surface-subtle text-text-secondary",
};

function localizedBadgeLabel(
  badge: SubmoduleStatusBadge,
  t: TranslateFn,
): string {
  switch (badge.key) {
    case "conflicted":
      return t("submodules.status.conflicted");
    case "unavailable":
      return t("submodules.status.unavailable");
    case "invalidConfiguration":
      return t("submodules.status.invalidConfig");
    case "missing":
      return t("submodules.status.missing");
    case "uninitialized":
      return t("submodules.status.uninitialized");
    case "initialized":
      return t("submodules.status.initialized");
    case "commitChanged":
      return t("submodules.status.commitChanged");
    case "modified":
      return t("submodules.status.modified");
    case "untracked":
      return t("submodules.status.untracked");
    case "clean":
      return t("submodules.status.clean");
    default:
      return badge.label;
  }
}

function localizedProxySummary(
  proxy: SubmoduleProxyInfo,
  t: TranslateFn,
): { sourceLabel: string; detail: string } {
  if (proxy.invalidReason) {
    return {
      sourceLabel:
        proxy.source === "submoduleOverride"
          ? t("submodules.proxy.sourceOverride")
          : t("submodules.proxy.sourceInherited"),
      detail: `${t("submodules.proxy.invalidBlocked")}: ${redactSensitiveText(proxy.invalidReason)}`,
    };
  }
  const modeLabel =
    proxy.mode === "custom"
      ? t("proxy.mode.customShort")
      : proxy.mode === "disabled"
        ? t("proxy.mode.disabledShort")
        : t("proxy.mode.followSystemShort");
  const sourceLabel =
    proxy.source === "submoduleOverride"
      ? t("submodules.proxy.sourceOverride")
      : proxy.source === "inheritedParent"
        ? t("submodules.proxy.sourceInherited")
        : t("submodules.proxy.sourceSystem");
  const detail =
    proxy.mode === "custom" && proxy.urlDisplay
      ? `${modeLabel} (${redactSensitiveText(proxy.urlDisplay)})`
      : modeLabel;
  return { sourceLabel, detail };
}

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
  const proxyInfo = entry ? localizedProxySummary(entry.proxy, t) : null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto w-[min(640px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border-strong bg-panel p-0 text-xs text-text shadow-2xl"
    >
      <div className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FolderGit2 className="h-4 w-4 shrink-0 text-info-icon" />
              <h2 id={titleId} className="truncate text-sm font-semibold text-text-strong">
                {entry?.name ?? path}
              </h2>
            </div>
            <p
              className="mt-0.5 truncate font-mono text-caption text-text-muted"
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
              title={t("submodules.detail.refreshTooltip")}
              aria-label={t("submodules.detail.refreshTooltip")}
              className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin text-accent-icon" : ""}`} />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label={t("submodules.detail.closeAria")}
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
              {t("submodules.detail.inspecting")}
            </div>
          ) : error ? (
            <div className="rounded-md border border-danger-border bg-danger-soft p-3 text-danger-text">
              <p className="font-medium">{t("submodules.detail.loadFailed")}</p>
              <p className="mt-1 break-words text-caption opacity-90">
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
                    className={`rounded border px-1.5 py-0.5 text-micro font-medium ${TONE_CLASS[badge.tone]}`}
                  >
                    {localizedBadgeLabel(badge, t)}
                  </span>
                ))}
                {entry.isGitFile && (
                  <span className="rounded border border-border-strong bg-surface-subtle px-1.5 py-0.5 text-micro text-text-muted">
                    {t("submodules.detail.gitfile")}
                  </span>
                )}
                {entry.hasNestedSubmodules && (
                  <span className="rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-micro text-info-text">
                    {t("submodules.detail.hasNested")}
                  </span>
                )}
              </div>

              {/* Warnings / Unavailable reason */}
              {(entry.unavailableReason || detail.safetyWarnings.length > 0) && (
                <div className="space-y-1.5 rounded-md border border-warning-border bg-warning-soft p-2.5 text-caption text-warning-text">
                  {entry.unavailableReason && (
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                      <span className="break-words">{entry.unavailableReason}</span>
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

              {/* Three distinct commit OIDs */}
              <section className="rounded-md border border-border bg-surface p-3">
                <h3 className="mb-2 text-caption font-semibold tracking-wide text-text-secondary uppercase">
                  {t("submodules.detail.commitPointers")}
                </h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {[
                    {
                      key: "head",
                      label: t("submodules.detail.parentHeadGitlink"),
                      oid: entry.headOid,
                      hint: t("submodules.detail.parentHeadHint"),
                    },
                    {
                      key: "index",
                      label: t("submodules.detail.parentIndexGitlink"),
                      oid: entry.indexOid,
                      hint: t("submodules.detail.parentIndexHint"),
                    },
                    {
                      key: "actual",
                      label: t("submodules.detail.submoduleHead"),
                      oid: entry.actualHeadOid,
                      hint: t("submodules.detail.submoduleHeadHint"),
                    },
                  ].map((item) => (
                    <div
                      key={item.key}
                      className="rounded border border-border-subtle bg-surface-subtle p-2"
                    >
                      <p className="text-micro font-medium text-text-muted">
                        {item.label}
                      </p>
                      <div className="mt-1 flex items-center justify-between gap-1">
                        <span
                          className="truncate font-mono text-xs text-text-strong"
                          title={item.oid ?? t("common.none")}
                        >
                          {item.oid ? formatSubmoduleOid(item.oid) : t("common.none")}
                        </span>
                        {item.oid && (
                          <button
                            type="button"
                            onClick={() => void copyValue(item.key, item.oid)}
                            className="shrink-0 rounded p-0.5 text-text-muted hover:bg-hover hover:text-text-strong"
                            title={t("submodules.detail.copyFullSha", { oid: item.oid })}
                            aria-label={t("submodules.detail.copyPointerShaAria", {
                              label: item.label,
                            })}
                          >
                            {copiedKey === item.key ? (
                              <Check className="h-3 w-3 text-success-icon" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </div>
                      <p className="mt-0.5 text-micro text-text-faint">{item.hint}</p>
                    </div>
                  ))}
                </div>
              </section>

              {/* URLs, branch, worktree status */}
              <section className="grid grid-cols-1 gap-2 rounded-md border border-border bg-surface p-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <p className="text-micro font-medium text-text-muted uppercase">
                    {t("submodules.detail.declaredUrl")}
                  </p>
                  <p
                    className="mt-0.5 break-all font-mono text-caption text-text"
                    title={redactSubmoduleUrl(entry.declaredUrl)}
                  >
                    {entry.declaredUrl
                      ? redactSubmoduleUrl(entry.declaredUrl)
                      : t("common.missing")}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-micro font-medium text-text-muted uppercase">
                    {t("submodules.detail.effectiveUrl")}
                  </p>
                  <p
                    className="mt-0.5 break-all font-mono text-caption text-text"
                    title={redactSubmoduleUrl(entry.effectiveUrl ?? detail.resolvedTargetUrl)}
                  >
                    {entry.effectiveUrl
                      ? redactSubmoduleUrl(entry.effectiveUrl)
                      : t("submodules.detail.notRegistered")}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="flex items-center gap-1 text-micro font-medium text-text-muted uppercase">
                    <GitBranch className="h-3 w-3" />
                    {t("submodules.detail.currentState")}
                  </p>
                  <p className="mt-0.5 font-mono text-caption text-text">
                    {!entry.isCheckedOut
                      ? entry.isInitialized
                        ? t("submodules.detail.initializedNotCheckedOut")
                        : t("submodules.detail.notInitialized")
                      : entry.currentBranch
                        ? entry.currentBranch
                        : entry.isDetached
                          ? t("submodules.detail.detachedAt", {
                              oid: entry.actualHeadOid
                                ? formatSubmoduleOid(entry.actualHeadOid)
                                : t("common.none"),
                            })
                          : t("submodules.detail.unbornHead")}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-micro font-medium text-text-muted uppercase">
                    {t("submodules.detail.trackingBranch")}
                  </p>
                  <p className="mt-0.5 font-mono text-caption text-text">
                    {entry.configuredBranch === "."
                      ? detail.resolvedRemoteBranch
                        ? t("submodules.detail.followsParent", {
                            branch: detail.resolvedRemoteBranch,
                          })
                        : t("submodules.detail.parentBranchUnavailable")
                      : entry.configuredBranch ?? t("submodules.detail.defaultOriginHead")}
                  </p>
                  {detail.remoteTargetNote && (
                    <p className="mt-0.5 text-micro text-text-muted">
                      {detail.remoteTargetNote}
                    </p>
                  )}
                </div>
              </section>

              {/* Worktree status breakdown */}
              {entry.isCheckedOut && (
                <section className="rounded-md border border-border bg-surface p-3">
                  <h3 className="mb-1.5 text-caption font-semibold tracking-wide text-text-secondary uppercase">
                    {t("submodules.detail.workingTreeHeading")}
                  </h3>
                  <div className="grid grid-cols-2 gap-2 text-caption sm:grid-cols-4">
                    <div>
                      <span className="text-text-muted">{t("submodules.detail.staged")}</span>{" "}
                      <span className={detail.stagedCount > 0 ? "font-semibold text-warning-text" : "text-text"}>
                        {detail.stagedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">{t("submodules.detail.unstaged")}</span>{" "}
                      <span className={detail.unstagedCount > 0 ? "font-semibold text-warning-text" : "text-text"}>
                        {detail.unstagedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">{t("submodules.detail.untracked")}</span>{" "}
                      <span className={detail.untrackedCount > 0 ? "font-semibold text-warning-text" : "text-text"}>
                        {detail.untrackedCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted">{t("submodules.detail.conflicts")}</span>{" "}
                      <span className={detail.conflictCount > 0 ? "font-semibold text-danger-text" : "text-text"}>
                        {detail.conflictCount}
                      </span>
                    </div>
                  </div>
                </section>
              )}

              {/* Proxy Policy */}
              {proxyInfo && (
                <section className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface px-3 py-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-micro font-medium text-text-muted uppercase">
                      <Globe className="h-3 w-3" />
                      {t("submodules.detail.effectiveProxy")}
                    </p>
                    <p className="mt-0.5 break-all text-caption text-text">
                      {proxyInfo.detail}
                    </p>
                    <p className="text-micro text-text-faint">
                      {t("submodules.detail.proxySource", { source: proxyInfo.sourceLabel })}
                    </p>
                  </div>
                  {onOpenNetworkSettings && (
                    <button
                      type="button"
                      onClick={onOpenNetworkSettings}
                      className="shrink-0 rounded border border-border-strong bg-control-bg px-2 py-1 text-caption text-text hover:bg-control-hover"
                    >
                      {t("submodules.detail.parentProxy")}
                    </button>
                  )}
                </section>
              )}

              {/* Operations */}
              <section className="rounded-md border border-border bg-surface p-3">
                <h3 className="mb-2 text-caption font-semibold tracking-wide text-text-secondary uppercase">
                  {t("submodules.detail.actionsHeading")}
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busy || !entry.actions.openInTab.enabled}
                    title={
                      entry.actions.openInTab.reason ?? t("submodules.detail.openInTabTooltip")
                    }
                    onClick={() => onOpenInTab(detail)}
                    className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {t("common.openInNewTab")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.init.enabled}
                    title={entry.actions.init.reason ?? t("submodules.detail.initTooltip")}
                    onClick={() => onInit(detail)}
                    className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t("submodules.initConfigOnly")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.initAndUpdate.enabled}
                    title={
                      entry.actions.initAndUpdate.reason ??
                      t("submodules.detail.updateRecordedTooltip")
                    }
                    onClick={() => onOpenUpdate(detail, "checkoutRecorded", !entry.isInitialized)}
                    className="inline-flex items-center gap-1 rounded border border-accent-border bg-accent-soft px-2.5 py-1.5 text-caption font-medium text-accent-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Download className="h-3 w-3" />
                    {entry.isInitialized
                      ? t("submodules.detail.updateRecorded")
                      : t("submodules.detail.initAndUpdatePlain")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.updateToRemote.enabled}
                    title={
                      entry.actions.updateToRemote.reason ??
                      t("submodules.detail.updateRemoteTooltip")
                    }
                    onClick={() => onOpenUpdate(detail, "remote", !entry.isInitialized)}
                    className="inline-flex items-center gap-1 rounded border border-info-border bg-info-soft px-2.5 py-1.5 text-caption text-info-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t("submodules.updateToRemote")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.sync.enabled}
                    title={entry.actions.sync.reason ?? t("submodules.detail.syncTooltip")}
                    onClick={() => onOpenSync(detail)}
                    className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t("submodules.syncUrl")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.deinit.enabled}
                    title={entry.actions.deinit.reason ?? t("submodules.detail.deinitTooltip")}
                    onClick={() => onOpenDeinit(detail)}
                    className="inline-flex items-center gap-1 rounded border border-warning-border bg-warning-soft px-2.5 py-1.5 text-caption text-warning-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Unplug className="h-3 w-3" />
                    {t("submodules.deinit")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !entry.actions.remove.enabled}
                    title={entry.actions.remove.reason ?? t("submodules.detail.removeTooltip")}
                    onClick={() => onOpenRemove(detail)}
                    className="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-soft px-2.5 py-1.5 text-caption text-danger-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                    {t("submodules.remove")}
                  </button>
                </div>
                <p className="mt-2 text-micro text-text-faint">
                  {t("submodules.detail.safetyNote")}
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
