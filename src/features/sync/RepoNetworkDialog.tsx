import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Globe,
  Loader2,
  Network,
  RotateCcw,
  ShieldAlert,
  ShieldOff,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useId, useReducer, useRef, useState } from "react";
import { useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  classifyRemoteTransport,
  networkErrorKindLabel,
  proxyModeLabel,
  redactSensitiveText,
  remoteTransportLabel,
} from "@/lib/proxyModel";
import type { NetworkErrorKind, OpenedRepo, ProxyMode } from "@/lib/types";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import { useUiStore } from "@/stores/uiStore";
import {
  canSaveNetworkDraft,
  canTestNetworkDraft,
  createInitialNetworkState,
  isNetworkDraftDirty,
  repoNetworkReducer,
  validateNetworkDraft,
} from "./repoNetworkState";

const EMPTY_REMOTES: never[] = [];

function localizedProxyModeLabel(mode: ProxyMode, translate: TranslateFn): string {
  switch (mode) {
    case "followSystem":
      return translate("proxy.mode.followSystemShort");
    case "disabled":
      return translate("proxy.mode.disabledShort");
    case "custom":
      return translate("proxy.mode.customShort");
  }
}

function localizedErrorKindLabel(
  kind: NetworkErrorKind,
  translate: TranslateFn,
): string {
  switch (kind) {
    case "invalidProxyUrl":
      return translate("proxy.errorKind.invalidProxyUrl");
    case "proxyConnectionFailed":
      return translate("proxy.errorKind.proxyConnectionFailed");
    case "proxyAuthFailed":
      return translate("proxy.errorKind.proxyAuthFailed");
    case "dnsResolutionFailed":
      return translate("proxy.errorKind.dnsResolutionFailed");
    case "timeout":
      return translate("proxy.errorKind.timeout");
    case "tlsError":
      return translate("proxy.errorKind.tlsError");
    case "authFailed":
      return translate("proxy.errorKind.authFailed");
    case "permissionDenied":
      return translate("proxy.errorKind.permissionDenied");
    case "repositoryNotFound":
      return translate("proxy.errorKind.repositoryNotFound");
    case "cancelled":
      return translate("proxy.errorKind.cancelled");
    default:
      return translate("proxy.errorKind.unknown");
  }
}

function buildModeOptions(translate: TranslateFn): Array<{
  mode: ProxyMode;
  title: string;
  description: string;
}> {
  return [
    {
      mode: "followSystem",
      title: translate("proxy.mode.followSystem"),
      description: translate("proxy.mode.followSystemDesc"),
    },
    {
      mode: "disabled",
      title: translate("proxy.mode.disabled"),
      description: translate("proxy.mode.disabledDesc"),
    },
    {
      mode: "custom",
      title: translate("proxy.mode.custom"),
      description: translate("proxy.mode.customDesc"),
    },
  ];
}

interface RepoNetworkDialogProps {
  repo: OpenedRepo;
  onClose: () => void;
  onSaved?: (message: string) => void;
}

export function RepoNetworkDialog({
  repo,
  onClose,
  onSaved,
}: RepoNetworkDialogProps) {
  const { t } = useI18n();
  const modeOptions = buildModeOptions(t);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const loadSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const testSeqRef = useRef(0);
  const testAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const queryClient = useQueryClient();
  const isDesktop = ipc.isDesktop();
  const titleId = useId();
  const urlErrorId = useId();
  const urlHintId = useId();

  const { data: remotes = EMPTY_REMOTES, isLoading: remotesLoading, isError: remotesFailed } = useQuery({
    queryKey: ["repo", repo.repoId, "remotes"],
    queryFn: () => ipc.listRemotes(repo.repoId),
    enabled: isDesktop,
    staleTime: 15_000,
  });

  const [state, dispatch] = useReducer(
    repoNetworkReducer,
    undefined,
    () => createInitialNetworkState(repo.repoId, remotes),
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copiedDetails, setCopiedDetails] = useState(false);

  const validation = validateNetworkDraft(state);
  const isDirty = isNetworkDraftDirty(state);
  const canSave = canSaveNetworkDraft(state);
  const canTest = !remotesFailed && canTestNetworkDraft(state, remotes);
  const selectedRemoteObj =
    remotes.find((remote) => remote.name === state.selectedRemote) ?? null;
  const selectedTransport = selectedRemoteObj
    ? classifyRemoteTransport(selectedRemoteObj.fetchUrl)
    : null;
  const selectedIsNonHttp =
    selectedTransport !== null &&
    selectedTransport !== "http" &&
    selectedTransport !== "https";

  const loadConfig = async () => {
    const seq = ++loadSeqRef.current;
    dispatch({ type: "loadStarted", repoId: repo.repoId, seq });
    if (!isDesktop) {
      const stored = useRepoConfigStore.getState().config.repoSettings[
        repo.info.rootPath
      ];
      dispatch({
        type: "loadSucceeded",
        repoId: repo.repoId,
        seq,
        payload: {
          repoPath: repo.info.rootPath,
          name: repo.info.name,
          proxy:
            stored?.proxy &&
            typeof stored.proxy === "object" &&
            "mode" in stored.proxy &&
            (stored.proxy.mode === "followSystem" ||
              stored.proxy.mode === "disabled" ||
              stored.proxy.mode === "custom")
              ? {
                  mode: stored.proxy.mode,
                  url:
                    "url" in stored.proxy && typeof stored.proxy.url === "string"
                      ? stored.proxy.url
                      : null,
                }
              : { mode: "followSystem" },
          invalidSavedMessage: null,
          canSave: true,
          saveDisabledReason: null,
        },
      });
      return;
    }
    try {
      const payload = await ipc.getRepoProxyConfig(repo.repoId);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      dispatch({ type: "loadSucceeded", repoId: repo.repoId, seq, payload });
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      dispatch({
        type: "loadFailed",
        repoId: repo.repoId,
        seq,
        error: normalizeAppError(err).message,
      });
    }
  };

  // Mount modal with focus restoration and load authoritative backend config.
  useEffect(() => {
    mountedRef.current = true;
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const dialog = dialogRef.current;
    dialog?.showModal();
    void loadConfig();
    return () => {
      mountedRef.current = false;
      testAbortRef.current?.abort();
      testAbortRef.current = null;
      dialog?.close();
      if (openerRef.current?.isConnected) {
        openerRef.current.focus();
      }
    };
    // Keyed by repoId from parent; re-runs only for a fresh dialog instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.repoId]);

  useEffect(() => {
    if (state.testing && selectedRemoteObj?.fetchUrl !== state.selectedFetchUrl) {
      testAbortRef.current?.abort();
    }
    dispatch({ type: "syncRemotes", remotes });
  }, [remotes, state.testing, selectedRemoteObj, state.selectedFetchUrl]);

  const cancelActiveTest = () => {
    testAbortRef.current?.abort();
    testAbortRef.current = null;
  };

  const requestClose = () => {
    if (state.saving) return;
    if (state.confirmDiscard) {
      dispatch({ type: "setConfirmDiscard", open: false });
      return;
    }
    if (state.testing) {
      cancelActiveTest();
      return;
    }
    if (isDirty) {
      dispatch({ type: "setConfirmDiscard", open: true });
      return;
    }
    onClose();
  };

  const handleSave = async () => {
    if (!canSave || !validation.normalized) return;
    const seq = ++saveSeqRef.current;
    dispatch({ type: "saveStarted", repoId: repo.repoId, seq });
    try {
      const payload = await ipc.setRepoProxyConfig(
        repo.repoId,
        validation.normalized,
      );
      if (!mountedRef.current || seq !== saveSeqRef.current) return;
      useRepoConfigStore
        .getState()
        .setRepoProxy(repo.info.rootPath, payload.proxy);
      dispatch({ type: "saveSucceeded", repoId: repo.repoId, seq, payload });
      onSaved?.(
        t("proxy.savedNotice", {
          mode: localizedProxyModeLabel(payload.proxy.mode, t),
        }),
      );
      onClose();
    } catch (err) {
      if (!mountedRef.current || seq !== saveSeqRef.current) return;
      dispatch({
        type: "saveFailed",
        repoId: repo.repoId,
        seq,
        error: normalizeAppError(err).message,
      });
    }
  };

  const handleTest = async () => {
    if (!canTest || !selectedRemoteObj) return;
    cancelActiveTest();
    const controller = new AbortController();
    testAbortRef.current = controller;
    const seq = ++testSeqRef.current;
    setDetailsOpen(false);
    dispatch({ type: "testStarted", repoId: repo.repoId, seq });
    // Git may have switched the remote from SSH to HTTP since the list loaded.
    // Send the draft policy and let the backend decide whether it applies.
    const draft = validation.normalized ?? { mode: state.draftMode };
    try {
      const result = await ipc.testRepoProxy(
        repo.repoId,
        {
          remote: selectedRemoteObj.name,
          proxy: draft,
        },
        controller.signal,
      );
      if (!mountedRef.current || seq !== testSeqRef.current) return;
      dispatch({ type: "testSucceeded", repoId: repo.repoId, seq, result });
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } catch (err) {
      if (!mountedRef.current || seq !== testSeqRef.current) return;
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        dispatch({ type: "testCancelled", repoId: repo.repoId, seq });
        return;
      }
      const normalized = normalizeAppError(err);
      if (normalized.code === "cancelled") {
        dispatch({ type: "testCancelled", repoId: repo.repoId, seq });
      } else {
        dispatch({
          type: "testFailed",
          repoId: repo.repoId,
          seq,
          error: normalized.message,
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } finally {
      if (testAbortRef.current === controller) {
        testAbortRef.current = null;
      }
    }
  };

  const copyDiagnostics = async () => {
    const result = state.testResult;
    if (!result) return;
    const lines = [
      `Remote: ${result.remote} (${result.remoteUrlDisplay})`,
      `Mode: ${proxyModeLabel(result.effectiveMode)}`,
      result.proxyUrlDisplay ? `Proxy: ${result.proxyUrlDisplay}` : null,
      result.errorKind ? `Category: ${networkErrorKindLabel(result.errorKind)}` : null,
      `Message: ${redactSensitiveText(result.message)}`,
      result.command ? `Command: ${redactSensitiveText(result.command)}` : null,
      result.stderr ? `Stderr:\n${redactSensitiveText(result.stderr)}` : null,
    ].filter(Boolean);
    try {
      await ipc.copyText(lines.join("\n"));
      setCopiedDetails(true);
      window.setTimeout(() => setCopiedDetails(false), 1500);
    } catch (err) {
      useUiStore.getState().setRepoError(repo.repoId, normalizeAppError(err));
    }
  };

  const savedSummaryIcon = state.invalidSavedMessage ? (
    <ShieldAlert className="h-3.5 w-3.5 text-danger-icon" />
  ) : state.saved.mode === "disabled" ? (
    <ShieldOff className="h-3.5 w-3.5 text-warning-icon" />
  ) : state.saved.mode === "custom" ? (
    <Network className="h-3.5 w-3.5 text-info-icon" />
  ) : (
    <Globe className="h-3.5 w-3.5 text-text-muted" />
  );

  const canReset =
    !state.loading &&
    !state.saving &&
    !state.testing &&
    (state.draftMode !== "followSystem" ||
      state.draftUrl.length > 0 ||
      Boolean(state.invalidSavedMessage));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      className="m-auto w-[min(560px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border-strong bg-panel p-0 text-xs text-text shadow-2xl"
    >
      <div className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border bg-chrome px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Network className="h-4 w-4 shrink-0 text-info-icon" />
            <h2 id={titleId} className="text-sm font-semibold text-text-strong">
              {t("proxy.title")}
            </h2>
          </div>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-text-muted">
            <span className="font-medium text-text">{repo.info.name}</span>
            <span
              className="truncate font-mono text-text-faint"
              title={repo.info.rootPath}
            >
              {repo.info.rootPath}
            </span>
          </div>
        </div>
        <button
          type="button"
          disabled={state.saving}
          aria-label={t("proxy.closeAria")}
          onClick={requestClose}
          className="shrink-0 rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
        >
          <X className="h-4 w-4" />
        </button>
      </header>

      <form
        className="flex min-h-0 flex-col overflow-hidden"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
      >
        <div className="min-h-0 space-y-3 overflow-y-auto px-4 py-3">
          {/* Current saved status summary */}
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-caption">
            <span className="flex items-center gap-1.5 text-text-secondary">
              {savedSummaryIcon}
              <span>
                {t("proxy.savedMode")}{" "}
                <strong className="font-medium text-text-strong">
                  {state.loading
                    ? t("common.loading")
                    : state.invalidSavedMessage
                      ? t("proxy.invalidSaved")
                      : localizedProxyModeLabel(state.saved.mode, t)}
                </strong>
              </span>
            </span>
            {!state.loading &&
              !state.invalidSavedMessage &&
              state.saved.mode === "custom" &&
              state.saved.url && (
                <span className="truncate font-mono text-info-text">
                  {redactSensitiveText(state.saved.url)}
                </span>
              )}
          </div>

          {state.loadError && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
            >
              <span className="min-w-0 break-words">{state.loadError}</span>
              <button
                type="button"
                onClick={() => void loadConfig()}
                className="shrink-0 rounded border border-danger-border bg-surface px-2 py-0.5 text-text hover:bg-control-hover"
              >
                {t("common.retry")}
              </button>
            </div>
          )}

          {state.invalidSavedMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
              <div className="min-w-0">
                <p className="font-medium">{t("proxy.invalidSavedTitle")}</p>
                <p className="mt-0.5 break-words opacity-90">
                  {t("proxy.invalidSavedBody", { error: state.invalidSavedMessage })}
                </p>
              </div>
            </div>
          )}

          {!state.canSave && state.saveDisabledReason && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
              <p className="min-w-0 break-words">{state.saveDisabledReason}</p>
            </div>
          )}

          {state.saveError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
            >
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
              <p className="min-w-0 break-words">{state.saveError}</p>
            </div>
          )}

          {/* Proxy mode selector */}
          <fieldset
            disabled={state.loading || state.saving || state.testing || state.loadError !== null}
            className="space-y-1.5"
          >
            <legend className="mb-1.5 text-caption font-semibold tracking-wider text-text-muted uppercase">
              {t("proxy.modeLegend")}
            </legend>
            {modeOptions.map((option) => {
              const checked = state.draftMode === option.mode;
              return (
                <label
                  key={option.mode}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 transition ${
                    checked
                      ? "border-selected-border bg-selected text-text-strong"
                      : "border-border bg-surface text-text-secondary hover:border-border-strong hover:bg-control-hover"
                  }`}
                >
                  <input
                    type="radio"
                    name="proxy-mode"
                    value={option.mode}
                    checked={checked}
                    onChange={() => {
                      dispatch({ type: "setMode", mode: option.mode });
                      if (option.mode === "custom") {
                        window.requestAnimationFrame(() =>
                          urlInputRef.current?.focus(),
                        );
                      }
                    }}
                    className="mt-0.5 accent-accent"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-text-strong">
                      {option.title}
                    </span>
                    <span className="mt-0.5 block text-caption leading-relaxed text-text-muted">
                      {option.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          {/* Custom proxy URL field */}
          {state.draftMode === "custom" && (
            <div className="space-y-1.5 rounded-md border border-border bg-surface-subtle p-3">
              <label
                htmlFor="proxy-url-input"
                className="block text-caption font-medium text-text"
              >
                {t("proxy.urlLabel")}
              </label>
              <input
                ref={urlInputRef}
                id="proxy-url-input"
                type="text"
                spellCheck={false}
                autoComplete="off"
                placeholder={t("proxy.urlPlaceholder")}
                disabled={state.loading || state.saving || state.testing || state.loadError !== null}
                value={state.draftUrl}
                aria-invalid={state.draftUrl.length > 0 && !validation.valid}
                aria-describedby={
                  validation.error ? `${urlErrorId} ${urlHintId}` : urlHintId
                }
                onChange={(event) =>
                  dispatch({ type: "setUrl", url: event.target.value })
                }
                className={`block w-full rounded-md border bg-input-bg px-2.5 py-1.5 font-mono text-xs text-text placeholder:text-text-faint outline-none ${
                  !validation.valid && state.draftUrl.length > 0
                    ? "border-danger-border focus:border-danger-solid"
                    : "border-input-border focus:border-focus-ring"
                }`}
              />
              {!validation.valid && validation.error && (
                <p id={urlErrorId} className="text-caption text-danger-text">
                  {validation.error}
                </p>
              )}
              <p id={urlHintId} className="text-caption leading-relaxed text-text-faint">
                {t("proxy.urlHint")}
              </p>
            </div>
          )}

          {/* Read-only connection test section */}
          <section className="space-y-2 rounded-md border border-border bg-surface-subtle p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-caption font-semibold tracking-wider text-text-secondary uppercase">
                  {t("proxy.testTitle")}
                </h3>
                <p className="text-caption text-text-faint">
                  {t("proxy.testSubtitle")}
                </p>
              </div>
              {state.testing ? (
                <button
                  type="button"
                  onClick={cancelActiveTest}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-danger-border bg-danger-soft px-2.5 py-1 text-caption font-medium text-danger-text hover:opacity-90"
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {t("proxy.cancelTest")}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canTest}
                  onClick={() => void handleTest()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-info-border bg-info-soft px-2.5 py-1 text-caption font-medium text-info-text hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Globe className="h-3 w-3" />
                  {t("proxy.testButton")}
                </button>
              )}
            </div>

            {remotesLoading ? (
              <div className="flex items-center gap-2 text-caption text-text-muted">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t("proxy.loadingRemotes")}
              </div>
            ) : remotesFailed ? (
              <p role="alert" className="text-caption text-danger-text">
                {t("proxy.remotesFailed")}
              </p>
            ) : remotes.length === 0 ? (
              <p className="rounded border border-border bg-surface px-2.5 py-2 text-caption text-text-muted italic">
                {t("proxy.noRemotes")}
              </p>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="proxy-test-remote"
                    className="shrink-0 text-caption text-text-muted"
                  >
                    {t("sync.remote")}
                  </label>
                  <select
                    id="proxy-test-remote"
                    disabled={state.testing}
                    value={state.selectedRemote}
                    onChange={(event) =>
                      dispatch({
                        type: "setRemote",
                        remote: event.target.value,
                        remotes,
                      })
                    }
                    className="min-w-0 flex-1 rounded-md border border-input-border bg-input-bg px-2 py-1 font-mono text-caption text-text outline-none focus:border-focus-ring disabled:opacity-60"
                  >
                    {remotes.map((remote) => (
                      <option key={remote.name} value={remote.name}>
                        {remote.name}
                      </option>
                    ))}
                  </select>
                </div>
                {selectedRemoteObj && (
                  <p
                    className="truncate font-mono text-micro text-text-faint"
                    title={selectedRemoteObj.fetchUrl}
                  >
                    {redactSensitiveText(selectedRemoteObj.fetchUrl)}
                  </p>
                )}
                {selectedIsNonHttp && selectedTransport && (
                  <div className="flex items-start gap-2 rounded border border-warning-border bg-warning-soft px-2.5 py-1.5 text-caption text-warning-text">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                    <span>
                      {t("proxy.nonHttpNotice", {
                        transport: remoteTransportLabel(selectedTransport),
                      })}
                    </span>
                  </div>
                )}
              </div>
            )}

            {state.testing && (
              <div
                role="status"
                className="flex items-center gap-2 rounded border border-border bg-surface px-2.5 py-2 text-caption text-text-secondary"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin text-info-icon" />
                <span>{t("proxy.testingTo", { remote: state.selectedRemote })}</span>
              </div>
            )}

            {state.testError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded border border-danger-border bg-danger-soft px-2.5 py-2 text-caption text-danger-text"
              >
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                <span className="min-w-0 break-words">{state.testError}</span>
              </div>
            )}

            {state.testResult && (
              <div
                role="status"
                className={`space-y-1.5 rounded border px-2.5 py-2 text-caption ${
                  state.testResult.ok
                    ? "border-success-border bg-success-soft text-success-text"
                    : "border-danger-border bg-danger-soft text-danger-text"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-medium">
                    {state.testResult.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-icon" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-danger-icon" />
                    )}
                    {state.testResult.ok
                      ? state.testResult.emptyRepository
                        ? t("proxy.connectedEmpty")
                        : t("proxy.connected")
                      : state.testResult.errorKind
                        ? localizedErrorKindLabel(state.testResult.errorKind, t)
                        : t("proxy.connectionFailed")}
                  </span>
                  <span className="font-mono text-micro opacity-80">
                    {t("proxy.ms", { ms: state.testResult.elapsedMs })}
                  </span>
                </div>
                <p className="break-words text-caption opacity-95">
                  {redactSensitiveText(state.testResult.message)}
                </p>
                {state.testResult.note && (
                  <p className="break-words text-micro text-warning-text">
                    {state.testResult.note}
                  </p>
                )}
                {(state.testResult.command || state.testResult.stderr) && (
                  <div className="pt-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setDetailsOpen((open) => !open)}
                        className="inline-flex items-center gap-1 text-micro text-text-secondary hover:text-text-strong"
                      >
                        {detailsOpen ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                        {detailsOpen
                          ? t("proxy.hideDetails")
                          : t("proxy.showRedactedDetails")}
                      </button>
                      <button
                        type="button"
                        onClick={() => void copyDiagnostics()}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-micro text-text-secondary hover:bg-hover hover:text-text-strong"
                      >
                        <Copy className="h-2.5 w-2.5" />
                        {copiedDetails ? t("common.copied") : t("common.copy")}
                      </button>
                    </div>
                    {detailsOpen && (
                      <div className="mt-1 space-y-1 rounded border border-border bg-bg p-2 font-mono text-micro text-text">
                        {state.testResult.command && (
                          <p className="break-all text-text-muted">
                            $ {redactSensitiveText(state.testResult.command)}
                          </p>
                        )}
                        {state.testResult.stderr && (
                          <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-danger-text">
                            {redactSensitiveText(state.testResult.stderr)}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          <p className="text-micro leading-relaxed text-text-faint">
            {t("proxy.safetyNote")}
          </p>
        </div>

        {/* Unsaved-changes confirmation bar */}
        {state.confirmDiscard && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-warning-border bg-warning-soft px-4 py-2 text-caption text-warning-text">
            <span>{t("proxy.discardConfirm")}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "setConfirmDiscard", open: false })
                }
                className="rounded px-2 py-1 hover:bg-hover"
              >
                {t("common.keepEditing")}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded bg-danger-solid px-2 py-1 font-medium text-danger-fg hover:bg-danger-solid-hover"
              >
                {t("common.discard")}
              </button>
            </div>
          </div>
        )}

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-chrome px-4 py-2.5">
          <button
            type="button"
            disabled={!canReset}
            onClick={() => dispatch({ type: "resetDraft" })}
            className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("proxy.resetToDefault")}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={state.saving}
              onClick={requestClose}
              className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:opacity-40"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={!canSave}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              {state.saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {state.saving ? t("common.saving") : t("common.save")}
            </button>
          </div>
        </footer>
      </form>
      </div>
    </dialog>
  );
}
