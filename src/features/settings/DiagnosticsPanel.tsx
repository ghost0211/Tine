import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";
import {
  formatLocalizedBytes,
  formatLocalizedDateTime,
  useI18n,
} from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { ExportDiagnosticBundleResult } from "@/lib/types";

export function DiagnosticsPanel() {
  const { t, locale } = useI18n();
  const isDesktop = ipc.isDesktop();

  const {
    data: info,
    error: loadError,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["diagnosticsInfo"],
    queryFn: () => ipc.getDiagnosticsInfo(),
    enabled: isDesktop,
    staleTime: 10_000,
    retry: false,
  });

  const [copiedSummary, setCopiedSummary] = useState(false);
  const [openingLogDir, setOpeningLogDir] = useState(false);
  const [logDirError, setLogDirError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] =
    useState<ExportDiagnosticBundleResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const handleCopySummary = async () => {
    if (!info) return;
    const lines = [
      `Tine v${info.appVersion}`,
      `Platform: ${info.os}/${info.arch} (${info.osFamily})`,
      `Git: ${info.gitEnv ? `${info.gitEnv.versionRaw} (${info.gitEnv.executable})` : info.gitError ?? "Not found"}`,
      `Git LFS: ${info.lfsStatus.installed ? info.lfsStatus.versionRaw ?? "Installed" : "Not installed"}`,
      `Open repositories: ${info.openRepoCount}`,
      `Command log entries: ${info.commandLogCount}`,
      `Config dir: ${info.configDir ?? "Unavailable"}`,
      `Log dir: ${info.logDir ?? "Unavailable"} (active: ${info.loggingActive})`,
    ];
    try {
      await ipc.copyText(lines.join("\n"));
      setCopiedSummary(true);
      window.setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // Clipboard error is non-fatal.
    }
  };

  const handleOpenLogDir = async () => {
    if (!isDesktop || openingLogDir) return;
    setOpeningLogDir(true);
    setLogDirError(null);
    try {
      await ipc.openLogDirectory();
    } catch (err) {
      setLogDirError(normalizeAppError(err).message);
    } finally {
      setOpeningLogDir(false);
    }
  };

  const handleExportBundle = async () => {
    if (!isDesktop || exporting) return;
    setExportError(null);
    setExportResult(null);
    setExporting(true);
    try {
      const dest = await ipc.saveFile({
        title: t("settings.diagnostics.saveDialogTitle"),
        defaultPath: "tine-diagnostics.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!dest) {
        return;
      }
      const result = await ipc.exportDiagnosticBundle(dest);
      setExportResult(result);
    } catch (err) {
      setExportError(normalizeAppError(err).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-text-strong">
          {t("settings.diagnostics.title")}
        </h3>
        <p className="mt-0.5 text-caption text-text-muted">
          {t("settings.diagnostics.description")}
        </p>
      </div>

      {/* Zero-telemetry & redaction banner */}
      <div className="flex items-start gap-2.5 rounded-lg border border-success-border bg-success-soft p-3 text-caption text-success-text">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success-icon" />
        <p className="leading-relaxed">
          {t("settings.diagnostics.privacyBanner")}
        </p>
      </div>

      {!isDesktop ? (
        <div className="rounded-lg border border-border bg-surface p-3.5 text-caption text-text-muted">
          {t("common.error.desktopOnly")}
        </div>
      ) : isLoading ? (
        <div className="flex items-center gap-2 py-6 text-caption text-text-muted">
          <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
          {t("common.loading")}
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-danger-border bg-danger-soft p-3 text-caption text-danger-text"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
          <span className="min-w-0 break-words">
            {t("settings.diagnostics.loadFailed", {
              error: normalizeAppError(loadError).message,
            })}
          </span>
        </div>
      ) : info ? (
        <>
          {/* Environment Summary */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-text-strong">
                {t("settings.diagnostics.envSection")}
              </h4>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopySummary()}
                  className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2.5 py-1 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong"
                >
                  {copiedSummary ? (
                    <Check className="h-3 w-3 text-success-icon" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedSummary
                    ? t("common.copied")
                    : t("settings.diagnostics.copySummary")}
                </button>
                <button
                  type="button"
                  disabled={isFetching}
                  onClick={() => void refetch()}
                  aria-label={t("common.refresh")}
                  title={t("common.refresh")}
                  className="inline-flex items-center rounded-md border border-border-strong bg-control-bg p-1.5 text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${isFetching ? "animate-spin text-accent-icon" : ""}`}
                  />
                </button>
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface p-3.5 sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-micro text-text-faint">
                  {t("settings.diagnostics.appVersion")}
                </dt>
                <dd className="mt-0.5 font-mono text-caption font-medium text-text-strong">
                  v{info.appVersion}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-micro text-text-faint">
                  {t("settings.diagnostics.osArch")}
                </dt>
                <dd className="mt-0.5 font-mono text-caption text-text">
                  {info.os} / {info.arch}
                </dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-micro text-text-faint">
                  {t("settings.diagnostics.gitEnv")}
                </dt>
                <dd className="mt-0.5 break-all font-mono text-caption text-text">
                  {info.gitEnv ? (
                    <>
                      <span className="font-medium text-text-strong">
                        {info.gitEnv.versionRaw}
                      </span>{" "}
                      <span className="text-text-muted">
                        ({info.gitEnv.executable})
                      </span>
                    </>
                  ) : (
                    <span className="text-danger-text">
                      {info.gitError ?? t("settings.git.status.missing")}
                    </span>
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-micro text-text-faint">
                  {t("settings.diagnostics.lfsEnv")}
                </dt>
                <dd className="mt-0.5 font-mono text-caption text-text">
                  {info.lfsStatus.installed
                    ? t("settings.diagnostics.lfsInstalled", {
                        version:
                          info.lfsStatus.versionRaw ?? t("common.available"),
                      })
                    : t("settings.diagnostics.lfsNotInstalled")}
                </dd>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <dt className="text-micro text-text-faint">
                    {t("settings.diagnostics.openRepos")}
                  </dt>
                  <dd className="mt-0.5 font-mono text-caption font-medium text-text-strong">
                    {info.openRepoCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-micro text-text-faint">
                    {t("settings.diagnostics.commandLogCount")}
                  </dt>
                  <dd className="mt-0.5 font-mono text-caption font-medium text-text-strong">
                    {info.commandLogCount}
                  </dd>
                </div>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-micro text-text-faint">
                  {t("settings.diagnostics.configDir")}
                </dt>
                <dd className="mt-0.5 truncate font-mono text-caption text-text-secondary" title={info.configDir ?? undefined}>
                  {info.configDir ?? t("common.unavailable")}
                </dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-micro text-text-faint">
                  {t("settings.diagnostics.logDir")}
                </dt>
                <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                  <span
                    className="min-w-0 truncate font-mono text-caption text-text-secondary"
                    title={info.logDir ?? undefined}
                  >
                    {info.logDir ?? t("common.unavailable")}
                  </span>
                  {!info.loggingActive && (
                    <span className="inline-flex items-center gap-1 rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro text-warning-text">
                      <AlertTriangle className="h-3 w-3 text-warning-icon" />
                      {t("settings.diagnostics.loggingFallback")}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </section>

          {/* Local Rolling Logs */}
          <section className="space-y-2.5 border-t border-border pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold text-text-strong">
                  {t("settings.diagnostics.logsSection")}
                </h4>
                <p className="mt-0.5 text-caption text-text-muted">
                  {t("settings.diagnostics.logsDesc")}
                </p>
              </div>
              <button
                type="button"
                disabled={!info.logDir || openingLogDir}
                onClick={() => void handleOpenLogDir()}
                data-testid="settings-open-log-dir-button"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-45"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t("settings.diagnostics.openLogDir")}
              </button>
            </div>

            {logDirError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                <span className="min-w-0 break-words">
                  {t("settings.diagnostics.openLogDirFailed", {
                    error: logDirError,
                  })}
                </span>
              </div>
            )}

            {info.logFiles.length === 0 ? (
              <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-caption text-text-faint">
                {t("settings.diagnostics.noLogFiles")}
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border bg-surface">
                {info.logFiles.map((file) => (
                  <li
                    key={file.name}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-caption"
                  >
                    <span className="inline-flex min-w-0 items-center gap-2 font-mono text-text-strong">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                      <span className="truncate">{file.name}</span>
                    </span>
                    <span className="shrink-0 font-mono text-micro text-text-muted">
                      {file.modifiedMs
                        ? t("settings.diagnostics.logFileMeta", {
                            size: formatLocalizedBytes(file.sizeBytes, locale),
                            date: formatLocalizedDateTime(
                              file.modifiedMs,
                              locale,
                            ),
                          })
                        : formatLocalizedBytes(file.sizeBytes, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Export Diagnostic Bundle */}
          <section className="space-y-3 border-t border-border pt-5">
            <div>
              <h4 className="text-xs font-semibold text-text-strong">
                {t("settings.diagnostics.exportSection")}
              </h4>
              <p className="mt-0.5 text-caption leading-relaxed text-text-muted">
                {t("settings.diagnostics.exportDesc")}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportBundle()}
                data-testid="settings-export-diagnostics-button"
                className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {exporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {exporting
                  ? t("settings.diagnostics.exporting")
                  : t("settings.diagnostics.exportButton")}
              </button>
            </div>

            {exportResult && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-md border border-success-border bg-success-soft px-3 py-2 text-caption text-success-text"
              >
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success-icon" />
                <span className="min-w-0 break-all">
                  {t("settings.diagnostics.exportSuccessDetails", {
                    size: formatLocalizedBytes(exportResult.sizeBytes, locale),
                    path: exportResult.path,
                  })}
                </span>
              </div>
            )}

            {exportError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                <span className="min-w-0 break-words">
                  {t("settings.diagnostics.exportFailed", {
                    error: exportError,
                  })}
                </span>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
