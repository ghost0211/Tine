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
  RotateCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  formatLocalizedBytes,
  formatLocalizedDateTime,
  useI18n,
  type ResolvedLocale,
  type TranslateFn,
} from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type {
  UpdateChannel,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
  UpdaterConfigStatus,
  UpdateSelection,
  UpdateSettings,
} from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";

interface UpdatesPanelProps {
  prepareInstall: () => Promise<void>;
  disabled: boolean;
}

export interface DownloadState {
  phase: "downloading" | "installing";
  downloadedBytes: number;
  contentLength: number | null;
}

export interface UpdatesControllerState {
  checking: boolean;
  checkResult: UpdateCheckResult | null;
  checkError: string | null;
  downloadState: DownloadState | null;
  installResult: UpdateInstallResult | null;
  installError: string | null;
  restarting: boolean;
  restartError: string | null;
}

export interface UpdatesControllerDeps {
  isDesktop: () => boolean;
  getChannel: () => UpdateChannel;
  flushPendingSave: () => Promise<void>;
  consumeAutoCheckOnOpen: () => boolean;
  prepareInstall: () => Promise<void>;
  checkForUpdates: (channel: UpdateChannel) => Promise<UpdateCheckResult>;
  cancelUpdate: (checkId: string) => Promise<void>;
  downloadUpdate: (
    selection: UpdateSelection,
    onProgress: (event: UpdateProgressEvent) => void,
  ) => Promise<void>;
  installUpdate: (selection: UpdateSelection) => Promise<UpdateInstallResult>;
  restartApp: () => Promise<void>;
}

export interface UpdatesController {
  getSnapshot: () => UpdatesControllerState;
  subscribe: (listener: () => void) => () => void;
  syncChannel: (channel: UpdateChannel) => void;
  dispose: () => void;
  hasAbortedAutoCheck: () => boolean;
  maybeRunAutoCheckOnOpen: () => boolean;
  checkForUpdates: (options?: { fromAutoCheck?: boolean }) => Promise<void>;
  downloadAndInstall: () => Promise<void>;
  restartApp: () => Promise<void>;
}

function initialControllerState(): UpdatesControllerState {
  return {
    checking: false,
    checkResult: null,
    checkError: null,
    downloadState: null,
    installResult: null,
    installError: null,
    restarting: false,
    restartError: null,
  };
}

export function createUpdatesController(
  deps: UpdatesControllerDeps,
): UpdatesController {
  let state: UpdatesControllerState = initialControllerState();
  const listeners = new Set<() => void>();
  let generation = 0;
  let ticket: string | null = null;
  let activeChannel: UpdateChannel | null = null;
  let autoCheckGeneration: number | null = null;
  let abortedAutoCheck = false;

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setState = (
    update:
      | Partial<UpdatesControllerState>
      | ((prev: UpdatesControllerState) => UpdatesControllerState),
  ) => {
    state =
      typeof update === "function" ? update(state) : { ...state, ...update };
    emit();
  };

  const checkForUpdates = async (options?: { fromAutoCheck?: boolean }) => {
    if (
      !deps.isDesktop() ||
      state.checking ||
      state.downloadState ||
      state.restarting
    ) {
      return;
    }
    const channel = deps.getChannel();
    const id = ++generation;
    if (options?.fromAutoCheck) {
      autoCheckGeneration = id;
    }
    if (ticket) {
      void deps.cancelUpdate(ticket).catch(() => {});
      ticket = null;
    }
    setState({
      checking: true,
      checkResult: null,
      checkError: null,
      installError: null,
      installResult: null,
      restartError: null,
    });
    try {
      await deps.flushPendingSave();
      if (id !== generation) return;
      const result = await deps.checkForUpdates(channel);
      if (id !== generation || result.channel !== deps.getChannel()) {
        if (result.available?.checkId) {
          void deps.cancelUpdate(result.available.checkId).catch(() => {});
        }
        return;
      }
      ticket = result.available?.checkId ?? null;
      setState({ checkResult: result });
    } catch (err) {
      if (id === generation) {
        setState({ checkError: normalizeAppError(err).message });
      }
    } finally {
      if (id === generation) {
        if (autoCheckGeneration === id) {
          autoCheckGeneration = null;
        }
        setState({ checking: false });
      }
    }
  };

  const downloadAndInstall = async () => {
    const available = state.checkResult?.available;
    const channel = deps.getChannel();
    if (
      !deps.isDesktop() ||
      state.checking ||
      state.downloadState ||
      state.restarting ||
      !available?.checkId ||
      available.channel !== channel
    ) {
      return;
    }
    const id = generation;
    const selection: UpdateSelection = {
      checkId: available.checkId,
      channel: available.channel,
      version: available.version,
    };
    const isCurrent = () =>
      id === generation && selection.channel === deps.getChannel();
    setState({
      installError: null,
      installResult: null,
      restartError: null,
      downloadState: {
        phase: "downloading",
        downloadedBytes: 0,
        contentLength: null,
      },
    });
    try {
      await deps.prepareInstall();
      if (!isCurrent()) return;
      await deps.downloadUpdate(selection, (event: UpdateProgressEvent) => {
        if (!isCurrent()) return;
        if (event.event === "started") {
          setState({
            downloadState: {
              phase: "downloading",
              downloadedBytes: 0,
              contentLength: event.contentLength,
            },
          });
        } else if (event.event === "progress") {
          setState({
            downloadState: {
              phase: "downloading",
              downloadedBytes: event.downloadedBytes,
              contentLength: event.contentLength,
            },
          });
        } else if (event.event === "finished") {
          setState((prev) => ({
            ...prev,
            downloadState: {
              phase: "downloading",
              downloadedBytes: event.downloadedBytes,
              contentLength:
                prev.downloadState?.contentLength ?? event.downloadedBytes,
            },
          }));
        } else if (event.event === "installing") {
          setState((prev) => ({
            ...prev,
            downloadState: {
              phase: "installing",
              downloadedBytes: prev.downloadState?.downloadedBytes ?? 0,
              contentLength: prev.downloadState?.contentLength ?? null,
            },
          }));
        }
      });
      if (!isCurrent()) return;
      await deps.prepareInstall();
      if (!isCurrent()) return;
      setState((prev) => ({
        ...prev,
        downloadState: prev.downloadState
          ? { ...prev.downloadState, phase: "installing" }
          : null,
      }));
      const result = await deps.installUpdate(selection);
      if (isCurrent()) {
        ticket = null;
        setState({ installResult: result });
      }
    } catch (err) {
      if (isCurrent()) {
        setState({ installError: normalizeAppError(err).message });
        void deps.cancelUpdate(selection.checkId).catch(() => {});
        ticket = null;
      }
    } finally {
      if (isCurrent()) {
        setState({ downloadState: null });
      }
    }
  };

  const restartApp = async () => {
    if (
      !deps.isDesktop() ||
      state.restarting ||
      state.checking ||
      state.downloadState !== null ||
      !state.installResult?.restartRequired
    ) {
      return;
    }
    const id = generation;
    setState({ restarting: true, restartError: null });
    try {
      await deps.prepareInstall();
      if (id !== generation) return;
      await deps.restartApp();
    } catch (err) {
      if (id === generation) {
        setState({ restartError: normalizeAppError(err).message });
      }
    } finally {
      if (id === generation) {
        setState({ restarting: false });
      }
    }
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncChannel: (channel) => {
      if (activeChannel !== null && activeChannel !== channel) {
        abortedAutoCheck = false;
        generation++;
        autoCheckGeneration = null;
        if (ticket) {
          void deps.cancelUpdate(ticket).catch(() => {});
          ticket = null;
        }
        state = initialControllerState();
        emit();
      }
      activeChannel = channel;
    },
    dispose: () => {
      if (autoCheckGeneration !== null && autoCheckGeneration === generation) {
        abortedAutoCheck = true;
      }
      generation++;
      autoCheckGeneration = null;
      if (ticket) {
        void deps.cancelUpdate(ticket).catch(() => {});
        ticket = null;
      }
      if (state.checking || state.downloadState || state.restarting) {
        state = {
          ...state,
          checking: false,
          downloadState: null,
          restarting: false,
        };
      }
    },
    hasAbortedAutoCheck: () => abortedAutoCheck,
    maybeRunAutoCheckOnOpen: () => {
      const wasAborted = abortedAutoCheck;
      abortedAutoCheck = false;
      const consumed = deps.consumeAutoCheckOnOpen();
      if (!consumed && !wasAborted) return false;
      if (
        !deps.isDesktop() ||
        state.checking ||
        state.downloadState !== null ||
        state.restarting
      ) {
        return false;
      }
      void checkForUpdates({ fromAutoCheck: true });
      return true;
    },
    checkForUpdates,
    downloadAndInstall,
    restartApp,
  };
}

export interface UpdatesPanelViewProps {
  t: TranslateFn;
  locale: ResolvedLocale;
  isDesktop: boolean;
  disabled: boolean;
  updates: UpdateSettings;
  configStatus?: UpdaterConfigStatus | null;
  state: UpdatesControllerState;
  onUpdateUpdates: (patch: Partial<UpdateSettings>) => void;
  onCheckForUpdates: () => void;
  onDownloadAndInstall: () => void;
  onRestartApp: () => void;
}

export function UpdatesPanelView({
  t,
  locale,
  isDesktop,
  disabled,
  updates,
  configStatus,
  state,
  onUpdateUpdates,
  onCheckForUpdates,
  onDownloadAndInstall,
  onRestartApp,
}: UpdatesPanelViewProps) {
  const {
    checking,
    checkResult,
    checkError,
    downloadState,
    installResult,
    installError,
    restarting,
    restartError,
  } = state;

  const currentVersion =
    checkResult?.currentVersion ?? configStatus?.currentVersion ?? "…";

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

  const busy = Boolean(downloadState) || restarting;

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
      <fieldset disabled={disabled || busy} className="space-y-5">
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
                  onClick={() => onUpdateUpdates({ channel: option.value })}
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
              onUpdateUpdates({ autoCheck: event.target.checked })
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
              onClick={() => onUpdateUpdates({ skippedVersion: null })}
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
            disabled={!isDesktop || checking || busy}
            onClick={onCheckForUpdates}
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
              <div
                data-testid="updates-install-success"
                className="space-y-2.5 rounded-md border border-success-border bg-success-soft px-3 py-2.5 text-caption text-success-text"
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success-icon" />
                    <span className="min-w-0 break-words">
                      {t("settings.updates.restartPrompt", {
                        version: installResult.version,
                      })}
                    </span>
                  </div>
                  {installResult.restartRequired && (
                    <button
                      type="button"
                      disabled={restarting}
                      onClick={onRestartApp}
                      data-testid="updates-restart-now-button"
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-caption font-semibold text-accent-fg transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {restarting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCw className="h-3.5 w-3.5" />
                      )}
                      {restarting
                        ? t("settings.updates.restarting")
                        : t("settings.updates.restartNow")}
                    </button>
                  )}
                </div>

                {restartError && (
                  <div
                    role="alert"
                    data-testid="updates-restart-error"
                    className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-2.5 py-2 text-caption text-danger-text"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                    <span className="min-w-0 break-words">
                      {t("settings.updates.restartFailed", {
                        error: restartError,
                      })}
                    </span>
                  </div>
                )}
              </div>
            )}

            {installError && (
              <div
                role="alert"
                data-testid="updates-install-error"
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                  <span className="min-w-0 break-words">
                    {t("settings.updates.installFailed", {
                      error: installError,
                    })}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!isDesktop || checking || busy}
                  onClick={onCheckForUpdates}
                  data-testid="updates-install-retry-button"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-danger-border bg-surface px-2.5 py-1 text-caption font-medium text-text transition hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <RefreshCw className="h-3 w-3" />
                  {t("common.retry")}
                </button>
              </div>
            )}

            {!installResult && !installError && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onDownloadAndInstall}
                  data-testid="updates-download-install-button"
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-caption font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t("settings.updates.downloadAndInstall")}
                </button>
                <button
                  type="button"
                  disabled={
                    disabled ||
                    busy ||
                    updates.skippedVersion?.replace(/^v/i, "") ===
                      checkResult.available.version.replace(/^v/i, "")
                  }
                  onClick={() =>
                    onUpdateUpdates({
                      skippedVersion: checkResult.available!.version,
                    })
                  }
                  data-testid="updates-skip-version-button"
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

export function UpdatesPanel({ disabled, prepareInstall }: UpdatesPanelProps) {
  const { t, locale } = useI18n();
  const isDesktop = ipc.isDesktop();

  const updates = useSettingsStore((s) => s.updates);
  const updateUpdates = useSettingsStore((s) => s.updateUpdates);
  const autoCheckUpdatesOnOpen = useSettingsStore(
    (s) => s.autoCheckUpdatesOnOpen,
  );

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

  const prepareInstallRef = useRef(prepareInstall);
  prepareInstallRef.current = prepareInstall;

  const controllerRef = useRef<UpdatesController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createUpdatesController({
      isDesktop: () => ipc.isDesktop(),
      getChannel: () => useSettingsStore.getState().updates.channel,
      flushPendingSave: () => useSettingsStore.getState().flushPendingSave(),
      consumeAutoCheckOnOpen: () =>
        useSettingsStore.getState().consumeAutoCheckUpdatesOnOpen(),
      prepareInstall: () => prepareInstallRef.current(),
      checkForUpdates: (channel) => ipc.checkForUpdates(channel),
      cancelUpdate: (checkId) => ipc.cancelUpdate(checkId),
      downloadUpdate: (selection, onProgress) =>
        ipc.downloadUpdate(selection, onProgress),
      installUpdate: (selection) => ipc.installUpdate(selection),
      restartApp: () => ipc.restartApp(),
    });
  }
  const controller = controllerRef.current;

  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    controller.syncChannel(updates.channel);
    return () => {
      controller.dispose();
    };
  }, [controller, updates.channel]);

  useEffect(() => {
    if (autoCheckUpdatesOnOpen || controller.hasAbortedAutoCheck()) {
      controller.maybeRunAutoCheckOnOpen();
    }
  }, [controller, autoCheckUpdatesOnOpen, isDesktop]);

  return (
    <UpdatesPanelView
      t={t}
      locale={locale}
      isDesktop={isDesktop}
      disabled={disabled}
      updates={updates}
      configStatus={configStatus}
      state={state}
      onUpdateUpdates={updateUpdates}
      onCheckForUpdates={() => void controller.checkForUpdates()}
      onDownloadAndInstall={() => void controller.downloadAndInstall()}
      onRestartApp={() => void controller.restartApp()}
    />
  );
}
