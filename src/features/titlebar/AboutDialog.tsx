import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { Activity, Check, Copy, Download, X } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { version as PACKAGE_VERSION } from "../../../package.json";
import { trapCommandDialogTab } from "@/commands/commandContext";
import { useI18n } from "@/i18n";
import { ipc } from "@/lib/ipc";
import { isImeEvent } from "@/lib/shortcutParser";
import type { DiagnosticsInfo, GitEnvironment } from "@/lib/types";

export const TINE_GITHUB_URL = "https://github.com/ghost0211/Tine";
export const TINE_FALLBACK_VERSION = PACKAGE_VERSION;

interface AboutDialogProps {
  onClose: () => void;
  onOpenUpdates: () => void;
  onOpenDiagnostics: () => void;
  gitEnv?: GitEnvironment | null;
  diagnosticsInfo?: DiagnosticsInfo | null;
  availableUpdateVersion?: string | null;
}

function DiagnosticsFetcher({
  onData,
}: {
  onData: (info: DiagnosticsInfo) => void;
}) {
  const { data } = useQuery({
    queryKey: ["diagnosticsInfo"],
    queryFn: () => ipc.getDiagnosticsInfo(),
    enabled: ipc.isDesktop(),
    staleTime: 30_000,
    retry: false,
  });

  useEffect(() => {
    if (data) onData(data);
  }, [data, onData]);

  return null;
}

export function AboutDialog({
  onClose,
  onOpenUpdates,
  onOpenDiagnostics,
  gitEnv,
  diagnosticsInfo: diagnosticsInfoProp,
  availableUpdateVersion = null,
}: AboutDialogProps) {
  const { t } = useI18n();
  const queryClient = useContext(QueryClientContext);
  const [queriedDiagnostics, setQueriedDiagnostics] =
    useState<DiagnosticsInfo | null>(
      () =>
        queryClient?.getQueryData<DiagnosticsInfo>(["diagnosticsInfo"]) ?? null,
    );
  const [copiedUrl, setCopiedUrl] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const diagnosticsInfo =
    diagnosticsInfoProp !== undefined ? diagnosticsInfoProp : queriedDiagnostics;
  const appVersion = diagnosticsInfo?.appVersion ?? TINE_FALLBACK_VERSION;
  const resolvedGitEnv = diagnosticsInfo?.gitEnv ?? gitEnv ?? null;
  const normalizedUpdateVersion = availableUpdateVersion
    ? availableUpdateVersion.replace(/^v/i, "")
    : null;

  useEffect(() => {
    const previous = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeEvent(event)) return;
      trapCommandDialogTab(event, dialogRef.current);
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const handleCopyRepoUrl = async () => {
    try {
      if (ipc.isDesktop()) {
        await ipc.copyText(TINE_GITHUB_URL);
      } else if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(TINE_GITHUB_URL);
      }
      setCopiedUrl(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedUrl(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      // Clipboard failure is non-fatal.
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-overlay p-4"
      role="presentation"
      data-tine-modal="true"
      data-testid="about-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {diagnosticsInfoProp === undefined && queryClient && (
        <DiagnosticsFetcher onData={setQueriedDiagnostics} />
      )}

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-tine-title"
        data-testid="about-dialog"
        className="w-full max-w-md overflow-hidden rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-3">
            <img
              src="/tine-icon.svg"
              alt={t("app.name")}
              className="h-11 w-11 shrink-0"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="about-tine-title"
                  className="text-base font-semibold text-text-strong"
                >
                  {t("app.name")}
                </h2>
                <span className="rounded border border-accent-border bg-accent-soft px-1.5 py-0.5 font-mono text-micro font-medium text-accent-text">
                  v{appVersion}
                </span>
                {normalizedUpdateVersion && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenUpdates();
                    }}
                    data-testid="about-update-available-pill"
                    className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-micro font-semibold text-accent-fg transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    {t("about.updateAvailablePill", {
                      version: normalizedUpdateVersion,
                    })}
                  </button>
                )}
              </div>
              <p className="mt-0.5 text-caption text-text-muted">
                {t("about.description")}
              </p>
            </div>
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={t("about.closeAria")}
            title={t("common.close")}
            className="rounded-md p-1 text-text-muted transition hover:bg-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Details */}
        <div className="space-y-3 px-5 py-4">
          <dl className="space-y-2.5 rounded-lg border border-border bg-surface p-3.5">
            <div className="min-w-0">
              <dt className="text-micro text-text-faint">
                {t("about.gitLabel")}
              </dt>
              <dd className="mt-0.5 break-all font-mono text-caption text-text">
                {resolvedGitEnv ? (
                  <>
                    <span className="font-medium text-text-strong">
                      {resolvedGitEnv.versionRaw}
                    </span>
                    <span className="mt-0.5 block text-micro text-text-muted">
                      {resolvedGitEnv.executable}
                    </span>
                  </>
                ) : (
                  <span className="text-text-muted">
                    {diagnosticsInfo?.gitError ?? t("about.gitNotDetected")}
                  </span>
                )}
              </dd>
            </div>

            {diagnosticsInfo && (
              <div className="min-w-0 border-t border-border-subtle pt-2">
                <dt className="text-micro text-text-faint">
                  {t("about.platformLabel")}
                </dt>
                <dd className="mt-0.5 font-mono text-caption text-text-secondary">
                  {diagnosticsInfo.os} / {diagnosticsInfo.arch}
                </dd>
              </div>
            )}

            <div className="min-w-0 border-t border-border-subtle pt-2">
              <dt className="text-micro text-text-faint">
                {t("about.licenseLabel")}
              </dt>
              <dd className="mt-0.5 text-caption text-text-secondary">
                {t("about.licenseValue")}
              </dd>
            </div>

            <div className="min-w-0 border-t border-border-subtle pt-2">
              <dt className="text-micro text-text-faint">
                {t("about.repositoryLabel")}
              </dt>
              <dd className="mt-1 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-mono text-caption text-text-secondary">
                  {TINE_GITHUB_URL}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyRepoUrl()}
                  aria-label={t("about.copyUrlAria")}
                  data-testid="about-copy-url-button"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2 py-1 text-micro font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  {copiedUrl ? (
                    <Check className="h-3 w-3 text-success-icon" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedUrl ? t("common.copied") : t("common.copy")}
                </button>
              </dd>
            </div>
          </dl>
        </div>

        {/* Footer quick links */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface-subtle px-5 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenUpdates();
              }}
              data-testid="about-updates-button"
              className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <Download className="h-3.5 w-3.5 text-accent-icon" />
              {t("about.openUpdates")}
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenDiagnostics();
              }}
              data-testid="about-diagnostics-button"
              className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <Activity className="h-3.5 w-3.5 text-info-icon" />
              {t("about.openDiagnostics")}
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-caption font-medium text-text-strong transition hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
