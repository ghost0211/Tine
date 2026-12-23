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
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  classifyRemoteTransport,
  networkErrorKindLabel,
  proxyModeLabel,
  redactSensitiveText,
  remoteTransportLabel,
} from "@/lib/proxyModel";
import type { OpenedRepo, ProxyMode } from "@/lib/types";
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

const MODE_OPTIONS: Array<{
  mode: ProxyMode;
  title: string;
  description: string;
}> = [
  {
    mode: "followSystem",
    title: "Follow system / Git configuration (default)",
    description:
      "Uses existing Git settings (http.proxy, http.<url>.proxy, remote.<name>.proxy) and system proxy environment variables unchanged.",
  },
  {
    mode: "disabled",
    title: "Disable proxy (direct connection)",
    description:
      "Connects directly for HTTP/HTTPS remotes by overriding proxy settings and clearing proxy env vars for each Git network subprocess only.",
  },
  {
    mode: "custom",
    title: "Custom HTTP / HTTPS proxy",
    description:
      "Routes HTTP/HTTPS Git traffic through the address below and clears ambient proxy / NO_PROXY overrides for this repository's network subprocess only.",
  },
];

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
      onSaved?.(`Network settings saved (${proxyModeLabel(payload.proxy.mode)}).`);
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
    <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
  ) : state.saved.mode === "disabled" ? (
    <ShieldOff className="h-3.5 w-3.5 text-amber-400" />
  ) : state.saved.mode === "custom" ? (
    <Network className="h-3.5 w-3.5 text-sky-400" />
  ) : (
    <Globe className="h-3.5 w-3.5 text-slate-400" />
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
      className="m-auto w-[min(560px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-slate-700 bg-[var(--tine-panel)] p-0 text-xs text-slate-200 shadow-2xl backdrop:bg-black/65"
    >
      <div className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Network className="h-4 w-4 shrink-0 text-sky-400" />
            <h2 id={titleId} className="text-sm font-semibold text-white">
              Network &amp; Proxy Settings
            </h2>
          </div>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
            <span className="font-medium text-slate-200">{repo.info.name}</span>
            <span
              className="truncate font-mono text-slate-500"
              title={repo.info.rootPath}
            >
              {repo.info.rootPath}
            </span>
          </div>
        </div>
        <button
          type="button"
          disabled={state.saving}
          aria-label="Close network settings"
          onClick={requestClose}
          className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40"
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
          <div className="flex items-center justify-between gap-2 rounded-md border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-[11px]">
            <span className="flex items-center gap-1.5 text-slate-300">
              {savedSummaryIcon}
              <span>
                Saved mode:{" "}
                <strong className="font-medium text-slate-100">
                  {state.loading
                    ? "Loading…"
                    : state.invalidSavedMessage
                      ? "Invalid / unsupported"
                      : proxyModeLabel(state.saved.mode)}
                </strong>
              </span>
            </span>
            {!state.loading &&
              !state.invalidSavedMessage &&
              state.saved.mode === "custom" &&
              state.saved.url && (
                <span className="truncate font-mono text-sky-300">
                  {redactSensitiveText(state.saved.url)}
                </span>
              )}
          </div>

          {state.loadError && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-[11px] text-rose-100"
            >
              <span className="min-w-0 break-words">{state.loadError}</span>
              <button
                type="button"
                onClick={() => void loadConfig()}
                className="shrink-0 rounded border border-rose-400/40 px-2 py-0.5 text-rose-100 hover:bg-rose-900/50"
              >
                Retry
              </button>
            </div>
          )}

          {state.invalidSavedMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-950/35 px-3 py-2 text-[11px] text-amber-100"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <div className="min-w-0">
                <p className="font-medium">
                  Unsupported or invalid saved proxy setting
                </p>
                <p className="mt-0.5 break-words text-amber-200/90">
                  {state.invalidSavedMessage} HTTP(S) network commands are
                  blocked until you save a valid mode or reset to default.
                </p>
              </div>
            </div>
          )}

          {!state.canSave && state.saveDisabledReason && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-950/35 px-3 py-2 text-[11px] text-amber-100"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <p className="min-w-0 break-words">{state.saveDisabledReason}</p>
            </div>
          )}

          {state.saveError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-950/45 px-3 py-2 text-[11px] text-rose-100"
            >
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <p className="min-w-0 break-words">{state.saveError}</p>
            </div>
          )}

          {/* Proxy mode selector */}
          <fieldset
            disabled={state.loading || state.saving || state.testing || state.loadError !== null}
            className="space-y-1.5"
          >
            <legend className="mb-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              HTTP / HTTPS Proxy Mode
            </legend>
            {MODE_OPTIONS.map((option) => {
              const checked = state.draftMode === option.mode;
              return (
                <label
                  key={option.mode}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 transition ${
                    checked
                      ? "border-emerald-500/60 bg-emerald-500/10 text-slate-100"
                      : "border-slate-800 bg-slate-900/40 text-slate-300 hover:border-slate-700 hover:bg-slate-900/80"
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
                    className="mt-0.5 accent-emerald-400"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-slate-100">
                      {option.title}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-400">
                      {option.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          {/* Custom proxy URL field */}
          {state.draftMode === "custom" && (
            <div className="space-y-1.5 rounded-md border border-slate-800 bg-slate-950/60 p-3">
              <label
                htmlFor="proxy-url-input"
                className="block text-[11px] font-medium text-slate-200"
              >
                Proxy URL
              </label>
              <input
                ref={urlInputRef}
                id="proxy-url-input"
                type="text"
                spellCheck={false}
                autoComplete="off"
                placeholder="http://127.0.0.1:7890"
                disabled={state.loading || state.saving || state.testing || state.loadError !== null}
                value={state.draftUrl}
                aria-invalid={state.draftUrl.length > 0 && !validation.valid}
                aria-describedby={
                  validation.error ? `${urlErrorId} ${urlHintId}` : urlHintId
                }
                onChange={(event) =>
                  dispatch({ type: "setUrl", url: event.target.value })
                }
                className={`block w-full rounded-md border bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none ${
                  !validation.valid && state.draftUrl.length > 0
                    ? "border-rose-500/70 focus:border-rose-400"
                    : "border-slate-700 focus:border-emerald-500"
                }`}
              />
              {!validation.valid && validation.error && (
                <p id={urlErrorId} className="text-[11px] text-rose-300">
                  {validation.error}
                </p>
              )}
              <p id={urlHintId} className="text-[11px] leading-relaxed text-slate-500">
                Examples: <span className="font-mono text-slate-400">http://127.0.0.1:7890</span>,{" "}
                <span className="font-mono text-slate-400">http://localhost:3128</span>,{" "}
                <span className="font-mono text-slate-400">https://proxy.example.com:8443</span>,{" "}
                <span className="font-mono text-slate-400">http://[::1]:7890</span>.
                Credentials are not stored; for enterprise NTLM proxies, point to a
                credential-less local forwarding proxy.
              </p>
            </div>
          )}

          {/* Read-only connection test section */}
          <section className="space-y-2 rounded-md border border-slate-800 bg-slate-900/45 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
                  Test Connection (read-only ls-remote)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Tests the current draft without saving settings or modifying local refs.
                </p>
              </div>
              {state.testing ? (
                <button
                  type="button"
                  onClick={cancelActiveTest}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-rose-500/50 bg-rose-950/50 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-900/60"
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Cancel Test
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canTest}
                  onClick={() => void handleTest()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-sky-500/50 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Globe className="h-3 w-3" />
                  Test Connection
                </button>
              )}
            </div>

            {remotesLoading ? (
              <div className="flex items-center gap-2 text-[11px] text-slate-400">
                <Loader2 className="h-3 w-3 animate-spin" />
                Loading remotes…
              </div>
            ) : remotesFailed ? (
              <p role="alert" className="text-[11px] text-rose-300">
                Unable to load remotes. Refresh the repository and try again.
              </p>
            ) : remotes.length === 0 ? (
              <p className="rounded border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-[11px] text-slate-400 italic">
                No remotes are configured for this repository. You can still save
                proxy settings now and add a remote in the sidebar later.
              </p>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="proxy-test-remote"
                    className="shrink-0 text-[11px] text-slate-400"
                  >
                    Remote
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
                    className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-60"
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
                    className="truncate font-mono text-[10px] text-slate-500"
                    title={selectedRemoteObj.fetchUrl}
                  >
                    {redactSensitiveText(selectedRemoteObj.fetchUrl)}
                  </p>
                )}
                {selectedIsNonHttp && selectedTransport && (
                  <div className="flex items-start gap-2 rounded border border-amber-500/35 bg-amber-950/25 px-2.5 py-1.5 text-[11px] text-amber-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <span>
                      This remote uses {remoteTransportLabel(selectedTransport)}.
                      HTTP/HTTPS proxy settings do not apply; the test runs with
                      Git&apos;s default transport without proxy injection.
                    </span>
                  </div>
                )}
              </div>
            )}

            {state.testing && (
              <div
                role="status"
                className="flex items-center gap-2 rounded border border-slate-800 bg-slate-950/70 px-2.5 py-2 text-[11px] text-slate-300"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                <span>Testing connection to {state.selectedRemote}…</span>
              </div>
            )}

            {state.testError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded border border-rose-500/40 bg-rose-950/40 px-2.5 py-2 text-[11px] text-rose-100"
              >
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span className="min-w-0 break-words">{state.testError}</span>
              </div>
            )}

            {state.testResult && (
              <div
                role="status"
                className={`space-y-1.5 rounded border px-2.5 py-2 text-[11px] ${
                  state.testResult.ok
                    ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-100"
                    : "border-rose-500/40 bg-rose-950/35 text-rose-100"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-medium">
                    {state.testResult.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    )}
                    {state.testResult.ok
                      ? state.testResult.emptyRepository
                        ? "Connected (empty repository)"
                        : "Connected"
                      : state.testResult.errorKind
                        ? networkErrorKindLabel(state.testResult.errorKind)
                        : "Connection failed"}
                  </span>
                  <span className="font-mono text-[10px] opacity-80">
                    {state.testResult.elapsedMs} ms
                  </span>
                </div>
                <p className="break-words text-[11px] opacity-95">
                  {redactSensitiveText(state.testResult.message)}
                </p>
                {state.testResult.note && (
                  <p className="break-words text-[10px] text-amber-200">
                    {state.testResult.note}
                  </p>
                )}
                {(state.testResult.command || state.testResult.stderr) && (
                  <div className="pt-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setDetailsOpen((open) => !open)}
                        className="inline-flex items-center gap-1 text-[10px] text-slate-300 hover:text-white"
                      >
                        {detailsOpen ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                        {detailsOpen ? "Hide details" : "Show redacted details"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void copyDiagnostics()}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-white"
                      >
                        <Copy className="h-2.5 w-2.5" />
                        {copiedDetails ? "Copied" : "Copy"}
                      </button>
                    </div>
                    {detailsOpen && (
                      <div className="mt-1 space-y-1 rounded bg-slate-950/90 p-2 font-mono text-[10px] text-slate-300">
                        {state.testResult.command && (
                          <p className="break-all text-slate-400">
                            $ {redactSensitiveText(state.testResult.command)}
                          </p>
                        )}
                        {state.testResult.stderr && (
                          <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-rose-200">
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

          <p className="text-[10px] leading-relaxed text-slate-500">
            Changes never modify your global Git config, repository{" "}
            <span className="font-mono">.git/config</span>, or Tine&apos;s process
            environment. TLS certificate verification stays enabled.
          </p>
        </div>

        {/* Unsaved-changes confirmation bar */}
        {state.confirmDiscard && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-amber-500/40 bg-amber-950/45 px-4 py-2 text-[11px] text-amber-100">
            <span>Discard unsaved proxy changes?</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "setConfirmDiscard", open: false })
                }
                className="rounded px-2 py-1 hover:bg-amber-900/50"
              >
                Keep Editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded bg-rose-600 px-2 py-1 font-medium text-white hover:bg-rose-500"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5">
          <button
            type="button"
            disabled={!canReset}
            onClick={() => dispatch({ type: "resetDraft" })}
            className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset to Default
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={state.saving}
              onClick={requestClose}
              className="rounded-md px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSave}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {state.saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {state.saving ? "Saving…" : "Save"}
            </button>
          </div>
        </footer>
      </form>
      </div>
    </dialog>
  );
}
