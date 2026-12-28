import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  Info,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  formatLocalizedBytes,
  formatLocalizedDateTime,
  useI18n,
} from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type {
  UpdateChannel,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
} from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";

interface UpdatesPanelProps {
  prepareInstall: () => Promise<void>;
  disabled: boolean;
}

interface DownloadState {
  phase: "downloading" | "installing";
  downloadedBytes: number;
  contentLength: number | null;
}

export function UpdatesPanel({ disabled, prepareInstall }: UpdatesPanelProps) {
  const { t, locale } = useI18n();
  const isDesktop = ipc.isDesktop();

  const updates = useSettingsStore((s) => s.updates);
  const updateUpdates = useSettingsStore((s) => s.updateUpdates);

  const { data: configStatus } = useQuery({
    queryKey: [
      "updaterConfigStatus",
      updates.channel,
      updates.autoCheck,
      updates.skippedVersion ?? "",
    ],
    queryFn: () => ipc.getUpdaterConfigStatus(),
    enabled: isDesktop,
    staleTime: 30_000,
    retry: false,
  });

  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(
    null,
  );
  const [checkError, setCheckError] = useState<string | null>(null);
  const [downloadState, setDownloadState] = useState<DownloadState | null>(
    null,
  );
  const [installResult, setInstallResult] =
    useState<UpdateInstallResult | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const generation = useRef(0);
  const ticket = useRef<string | null>(null);
  useEffect(() => {
    setCheckResult(null);
    setCheckError(null);
    setInstallError(null);
    setInstallResult(null);
    setChecking(false);
    setDownloadState(null);
    return () => {
      generation.current++;
      if (ticket.current) void ipc.cancelUpdate(ticket.current).catch(() => {});
      ticket.current = null;
    };
  }, [updates.channel]);

  const currentVersion =
    checkResult?.currentVersion ?? configStatus?.currentVersion ?? "…";

  const handleCheckForUpdates = async () => {
    if (!isDesktop || checking || downloadState) return;
    const id = ++generation.current;
    setCheckResult(null);
    setChecking(true);
    setCheckError(null);
    setInstallError(null);
    setInstallResult(null);
    try {
      await useSettingsStore.getState().flushPendingSave();
      if (id !== generation.current) return;
      const result = await ipc.checkForUpdates(updates.channel);
      if (id !== generation.current || result.channel !== useSettingsStore.getState().updates.channel) {
        if (result.available?.checkId) void ipc.cancelUpdate(result.available.checkId).catch(() => {});
        return;
      }
      ticket.current = result.available?.checkId ?? null;
      setCheckResult(result);
    } catch (err) {
      if (id === generation.current) setCheckError(normalizeAppError(err).message);
    } finally {
      if (id === generation.current) setChecking(false);
    }
  };

  const handleDownloadAndInstall = async () => {
    const available = checkResult?.available;
    if (!isDesktop || checking || downloadState || !available?.checkId || available.channel !== updates.channel) return;
    const id = generation.current;
    const selection = { checkId: available.checkId, channel: available.channel, version: available.version };
    const current = () => id === generation.current && selection.channel === useSettingsStore.getState().updates.channel;
    setInstallError(null);
    setInstallResult(null);
    setDownloadState({
      phase: "downloading",
      downloadedBytes: 0,
      contentLength: null,
    });
    try {
      await prepareInstall();
      if (!current()) return;
      await ipc.downloadUpdate(selection,
        (event: UpdateProgressEvent) => {
          if (!current()) return;
          if (event.event === "started") {
            setDownloadState({
              phase: "downloading",
              downloadedBytes: 0,
              contentLength: event.contentLength,
            });
          } else if (event.event === "progress") {
            setDownloadState({
              phase: "downloading",
              downloadedBytes: event.downloadedBytes,
              contentLength: event.contentLength,
            });
          } else if (event.event === "finished") {
            setDownloadState((prev) => ({
              phase: "downloading",
              downloadedBytes: event.downloadedBytes,
              contentLength: prev?.contentLength ?? event.downloadedBytes,
            }));
          } else if (event.event === "installing") {
            setDownloadState((prev) => ({
              phase: "installing",
              downloadedBytes: prev?.downloadedBytes ?? 0,
              contentLength: prev?.contentLength ?? null,
            }));
          }
        },
      );
      if (!current()) return;
      await prepareInstall();
      if (!current()) return;
      setDownloadState((prev) => prev && { ...prev, phase: "installing" });
      const result = await ipc.installUpdate(selection);
      if (current()) setInstallResult(result);
    } catch (err) {
      if (current()) {
        setInstallError(normalizeAppError(err).message);
        void ipc.cancelUpdate(selection.checkId).catch(() => {});
        ticket.current = null;
      }
    } finally {
      if (current()) setDownloadState(null);
    }
  };

  const downloadPercent =
    downloadState &&
    downloadState.contentLength &&
    downloadState.contentLength > 0
      ? Math.min(
          100,
          Math.round(
            (downloadState.downloadedBytes / downloadState.contentLength) * 100,
          ),
        )
      : null;

  const channels: readonly {
    value: UpdateChannel;
    label: string;
    desc: string;
  }[] = [
    {
      value: "stable",
      label: t("settings.updates.channel.stable"),
      desc: t("settings.updates.channel.stableDesc"),
    },
    {
      value: "prerelease",
      label: t("settings.updates.channel.prerelease"),
      desc: t("settings.updates.channel.prereleaseDesc"),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-text-strong">
            {t("settings.updates.title")}
          </h3>
          <p className="mt-0.5 text-caption text-text-muted">
            {t("settings.updates.description")}
          </p>
        </div>
        <span className="shrink-0 rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-micro font-medium text-text-secondary">
          {t("settings.updates.currentVersion", { version: currentVersion })}
        </span>
      </div>

      {/* Preferences (respect readOnly) */}
      <fieldset disabled={disabled || Boolean(downloadState)} className="space-y-5">
        {/* Release Channel */}
        <section className="space-y-2.5">
          <div>
            <h4 className="text-xs font-semibold text-text-strong">
              {t("settings.updates.channelLabel")}
            </h4>
            <p className="text-caption text-text-muted">
              {t("settings.updates.channelDesc")}
            </p>
          </div>
          <div
            role="radiogroup"
            aria-label={t("settings.updates.channelLabel")}
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
          >
            {channels.map((option) => {
              const active = updates.channel === option.value;
              const Icon = option.value === "stable" ? ShieldCheck : Sparkles;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-update-channel={option.value}
                  onClick={() => updateUpdates({ channel: option.value })}
                  className={`flex flex-col gap-1.5 rounded-lg border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 ${
                    active
                      ? "border-accent bg-selected shadow-xs"
                      : "border-border bg-surface hover:border-border-strong hover:bg-control-hover"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-strong">
                      <Icon className="h-3.5 w-3.5 text-accent-icon" />
                      {option.label}
                    </span>
                    {active && (
                      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg">
                        <Check className="h-2.5 w-2.5" />
                      </span>
                    )}
                  </div>
                  <p className="text-micro leading-relaxed text-text-muted">
                    {option.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Auto-check toggle */}
        <label
          className={`flex items-start justify-between gap-4 rounded-lg border border-border bg-surface p-3.5 transition ${
            disabled
              ? "cursor-not-allowed opacity-60"
              : "cursor-pointer hover:border-border-strong hover:bg-control-hover"
          }`}
        >
          <span className="min-w-0 space-y-0.5">
            <span className="block text-xs font-medium text-text-strong">
              {t("settings.updates.autoCheckLabel")}
            </span>
            <span className="block text-caption leading-relaxed text-text-muted">
              {t("settings.updates.autoCheckDesc")}
            </span>
          </span>
          <input
            type="checkbox"
            checked={updates.autoCheck}
            data-testid="settings-updates-autocheck-toggle"
            onChange={(event) =>
              updateUpdates({ autoCheck: event.target.checked })
            }
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border-strong disabled:cursor-not-allowed"
          />
        </label>

        {/* Skipped version notice */}
        {updates.skippedVersion && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text">
            <span>
              {t("settings.updates.skippedNotice", {
                version: updates.skippedVersion,
              })}
            </span>
            <button
              type="button"
              onClick={() => updateUpdates({ skippedVersion: null })}
              data-testid="settings-updates-clear-skipped"
              className="inline-flex items-center gap-1 rounded border border-warning-border bg-surface px-2 py-0.5 text-micro font-medium text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X className="h-3 w-3" />
              {t("settings.updates.clearSkipped")}
            </button>
          </div>
        )}
      </fieldset>

      {/* Manual check & live status */}
      <section className="space-y-3 border-t border-border pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={!isDesktop || checking || Boolean(downloadState)}
            onClick={() => void handleCheckForUpdates()}
            data-testid="settings-check-updates-button"
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {checking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {checking
              ? t("settings.updates.checking")
              : t("settings.updates.checkNow")}
          </button>

          {checkResult && (
            <span className="text-micro text-text-faint">
              {t("settings.updates.lastChecked", {
                time: formatLocalizedDateTime(checkResult.checkedAtMs, locale),
              })}
            </span>
          )}
        </div>

        {!isDesktop && (
          <p className="text-caption text-text-faint">
            {t("common.error.desktopOnly")}
          </p>
        )}

        {/* Proactive unconfigured notice before clicking Check */}
        {isDesktop &&
          !checkResult &&
          configStatus &&
          !configStatus.configured && (
            <div className="flex items-start gap-2.5 rounded-lg border border-info-border bg-info-soft p-3 text-caption text-info-text">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-info-icon" />
              <div className="min-w-0 space-y-1">
                <p className="font-semibold">
                  {t("settings.updates.unconfiguredTitle")}
                </p>
                <p className="leading-relaxed opacity-90">
                  {t("settings.updates.unconfiguredDesc")}
                </p>
                {configStatus.unconfiguredReason && (
                  <p className="font-mono text-micro opacity-80">
                    {configStatus.unconfiguredReason}
                  </p>
                )}
              </div>
            </div>
          )}

        {checkError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-danger-border bg-danger-soft p-3 text-caption text-danger-text"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold">{t("settings.updates.errorTitle")}</p>
              <p className="break-words">{checkError}</p>
            </div>
          </div>
        )}

        {checkResult?.status === "unconfigured" && (
          <div className="flex items-start gap-2.5 rounded-lg border border-warning-border bg-warning-soft p-3 text-caption text-warning-text">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-icon" />
            <div className="min-w-0 space-y-1">
              <p className="font-semibold">
                {t("settings.updates.unconfiguredTitle")}
              </p>
              <p className="leading-relaxed">
                {t("settings.updates.unconfiguredDesc")}
              </p>
              {checkResult.message && (
                <p className="font-mono text-micro opacity-85">
                  {checkResult.message}
                </p>
              )}
            </div>
          </div>
        )}

        {checkResult?.status === "upToDate" && (
          <div className="flex items-start gap-2.5 rounded-lg border border-success-border bg-success-soft p-3 text-caption text-success-text">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success-icon" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold">
                {t("settings.updates.upToDateTitle")}
              </p>
              <p>
                {t("settings.updates.upToDateDesc", {
                  version: checkResult.currentVersion,
                })}
              </p>
            </div>
          </div>
        )}

        {checkResult?.status === "error" && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-danger-border bg-danger-soft p-3 text-caption text-danger-text"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold">{t("settings.updates.errorTitle")}</p>
              {checkResult.message && (
                <p className="break-words">{checkResult.message}</p>
              )}
            </div>
          </div>
        )}

        {checkResult?.status === "available" && checkResult.available && (
          <div className="space-y-3 rounded-lg border border-accent-border bg-accent-soft p-3.5 text-caption">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-text-strong">
                  {t("settings.updates.availableTitle", {
                    version: checkResult.available.version,
                  })}
                </span>
                {checkResult.available.isPrerelease && (
                  <span className="rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro font-medium text-warning-text">
                    {t("settings.updates.prereleaseBadge")}
                  </span>
                )}
              </div>
              {checkResult.available.date && (
                <span className="text-micro text-text-muted">
                  {t("settings.updates.publishedAt", {
                    date:
                      formatLocalizedDateTime(
                        Date.parse(checkResult.available.date),
                        locale,
                      ) || checkResult.available.date,
                  })}
                </span>
              )}
            </div>

            {checkResult.available.notes && (
              <div className="space-y-1">
                <p className="text-micro font-semibold text-text-secondary">
                  {t("settings.updates.releaseNotes")}
                </p>
                <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface p-2.5 font-sans text-caption text-text">
                  {checkResult.available.notes}
                </pre>
              </div>
            )}

            {downloadState && (
              <div className="space-y-1.5 rounded-md border border-border bg-surface p-2.5">
                <div className="flex items-center justify-between text-micro text-text-secondary">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Loader2 className="h-3 w-3 animate-spin text-accent-icon" />
                    {downloadState.phase === "installing"
                      ? t("settings.updates.installing")
                      : downloadPercent !== null
                        ? t("settings.updates.downloadingProgress", {
                            percent: downloadPercent,
                          })
                        : t("common.downloading")}
                  </span>
                  {downloadState.downloadedBytes > 0 && (
                    <span className="font-mono text-text-muted">
                      {downloadState.contentLength
                        ? t("settings.updates.downloadingBytes", {
                            downloaded: formatLocalizedBytes(
                              downloadState.downloadedBytes,
                              locale,
                            ),
                            total: formatLocalizedBytes(
                              downloadState.contentLength,
                              locale,
                            ),
                          })
                        : formatLocalizedBytes(
                            downloadState.downloadedBytes,
                            locale,
                          )}
                    </span>
                  )}
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{
                      width: `${
                        downloadState.phase === "installing"
                          ? 100
                          : (downloadPercent ?? 25)
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            {installResult && (
              <div className="flex items-center gap-2 rounded-md border border-success-border bg-success-soft px-3 py-2 text-caption text-success-text">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-success-icon" />
                <span>
                  {t("settings.updates.restartPrompt", {
                    version: installResult.version,
                  })}
                </span>
              </div>
            )}

            {installError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                <span className="min-w-0 break-words">
                  {t("settings.updates.installFailed", {
                    error: installError,
                  })}
                </span>
              </div>
            )}

            {!installResult && !installError && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={Boolean(downloadState)}
                  onClick={() => void handleDownloadAndInstall()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-caption font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t("settings.updates.downloadAndInstall")}
                </button>
                <button
                  type="button"
                  disabled={
                    disabled ||
                    Boolean(downloadState) ||
                    updates.skippedVersion === checkResult.available.version
                  }
                  onClick={() =>
                    updateUpdates({
                      skippedVersion: checkResult.available!.version,
                    })
                  }
                  className="rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {t("settings.updates.skipVersion")}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
