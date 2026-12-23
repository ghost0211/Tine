import type {
  ProxyConfig,
  ProxyMode,
  ProxyTestResult,
  RemoteInfo,
  RepoProxyState,
} from "@/lib/types";
import {
  DEFAULT_PROXY_CONFIG,
  isHttpRemote,
  proxyConfigsEqual,
  redactSensitiveText,
  validateProxyConfig,
} from "@/lib/proxyModel";

export interface RepoNetworkDraftState {
  repoId: string;
  loading: boolean;
  loadError: string | null;
  saved: ProxyConfig;
  draftMode: ProxyMode;
  draftUrl: string;
  invalidSavedMessage: string | null;
  canSave: boolean;
  saveDisabledReason: string | null;
  saving: boolean;
  saveError: string | null;
  selectedRemote: string;
  selectedFetchUrl: string;
  testing: boolean;
  testResult: ProxyTestResult | null;
  testError: string | null;
  confirmDiscard: boolean;
  loadSeq: number;
  saveSeq: number;
  testSeq: number;
}

export function createInitialNetworkState(
  repoId: string,
  remotes: readonly RemoteInfo[],
): RepoNetworkDraftState {
  const defaultRemote =
    remotes.find((remote) => remote.name === "origin")?.name ??
    remotes[0]?.name ??
    "";
  return {
    repoId,
    loading: true,
    loadError: null,
    saved: DEFAULT_PROXY_CONFIG,
    draftMode: "followSystem",
    draftUrl: "",
    invalidSavedMessage: null,
    canSave: true,
    saveDisabledReason: null,
    saving: false,
    saveError: null,
    selectedRemote: defaultRemote,
    selectedFetchUrl: remotes.find((r) => r.name === defaultRemote)?.fetchUrl ?? "",
    testing: false,
    testResult: null,
    testError: null,
    confirmDiscard: false,
    loadSeq: 0,
    saveSeq: 0,
    testSeq: 0,
  };
}

export function buildDraftProxy(state: Pick<RepoNetworkDraftState, "draftMode" | "draftUrl">): ProxyConfig {
  if (state.draftMode === "custom") {
    return { mode: "custom", url: state.draftUrl };
  }
  return { mode: state.draftMode };
}

export function isNetworkDraftDirty(state: RepoNetworkDraftState): boolean {
  if (state.loading) return false;
  const draft = buildDraftProxy(state);
  if (state.invalidSavedMessage) {
    // Switching away from an invalid saved entry or typing a custom URL counts as dirty
    // once saved state is loaded; Reset to Default also lets the user save followSystem.
    return state.draftMode !== "followSystem" || state.draftUrl.length > 0;
  }
  return !proxyConfigsEqual(draft, state.saved);
}

export function validateNetworkDraft(state: RepoNetworkDraftState): {
  valid: boolean;
  error: string | null;
  normalized: ProxyConfig | null;
} {
  if (state.draftMode !== "custom") {
    return {
      valid: true,
      error: null,
      normalized: { mode: state.draftMode },
    };
  }
  const result = validateProxyConfig(buildDraftProxy(state));
  if (!result.valid) {
    return { valid: false, error: result.error, normalized: null };
  }
  return { valid: true, error: null, normalized: result.normalized };
}

export function canSaveNetworkDraft(state: RepoNetworkDraftState): boolean {
  if (state.loading || state.loadError !== null || state.saving || state.testing || !state.canSave) {
    return false;
  }
  const validation = validateNetworkDraft(state);
  if (!validation.valid) return false;
  if (state.invalidSavedMessage) return true;
  return !proxyConfigsEqual(validation.normalized!, state.saved);
}

export function canTestNetworkDraft(
  state: RepoNetworkDraftState,
  remotes: readonly RemoteInfo[],
): boolean {
  if (state.loading || state.testing || state.saving || state.loadError || !state.canSave) return false;
  const selected = remotes.find((remote) => remote.name === state.selectedRemote);
  if (!selected || selected.fetchUrl !== state.selectedFetchUrl) return false;
  if (!isHttpRemote(selected.fetchUrl)) {
    // Non-HTTP remotes run without proxy injection, so draft validation doesn't block testing.
    return true;
  }
  return validateNetworkDraft(state).valid;
}

export type RepoNetworkAction =
  | { type: "loadStarted"; repoId: string; seq: number }
  | { type: "loadSucceeded"; repoId: string; seq: number; payload: RepoProxyState }
  | { type: "loadFailed"; repoId: string; seq: number; error: string }
  | { type: "setMode"; mode: ProxyMode }
  | { type: "setUrl"; url: string }
  | { type: "resetDraft" }
  | { type: "setRemote"; remote: string; remotes: readonly RemoteInfo[] }
  | { type: "syncRemotes"; remotes: readonly RemoteInfo[] }
  | { type: "saveStarted"; repoId: string; seq: number }
  | { type: "saveSucceeded"; repoId: string; seq: number; payload: RepoProxyState }
  | { type: "saveFailed"; repoId: string; seq: number; error: string }
  | { type: "testStarted"; repoId: string; seq: number }
  | { type: "testSucceeded"; repoId: string; seq: number; result: ProxyTestResult }
  | { type: "testFailed"; repoId: string; seq: number; error: string }
  | { type: "testCancelled"; repoId: string; seq: number }
  | { type: "setConfirmDiscard"; open: boolean };

export function repoNetworkReducer(
  state: RepoNetworkDraftState,
  action: RepoNetworkAction,
): RepoNetworkDraftState {
  if (state.testing && ["setMode", "setUrl", "resetDraft", "setRemote"].includes(action.type)) {
    return state;
  }
  switch (action.type) {
    case "loadStarted":
      if (action.repoId !== state.repoId) return state;
      return {
        ...state,
        loading: true,
        loadError: null,
        saveError: null,
        loadSeq: action.seq,
      };
    case "loadSucceeded":
      if (action.repoId !== state.repoId || action.seq !== state.loadSeq) {
        return state;
      }
      return {
        ...state,
        loading: false,
        loadError: null,
        saved: action.payload.proxy,
        draftMode: action.payload.proxy.mode,
        draftUrl: action.payload.proxy.url ?? "",
        invalidSavedMessage: action.payload.invalidSavedMessage
          ? redactSensitiveText(action.payload.invalidSavedMessage)
          : null,
        canSave: action.payload.canSave,
        saveDisabledReason: action.payload.saveDisabledReason,
        saveError: null,
        confirmDiscard: false,
      };
    case "loadFailed":
      if (action.repoId !== state.repoId || action.seq !== state.loadSeq) {
        return state;
      }
      return {
        ...state,
        loading: false,
        loadError: redactSensitiveText(action.error),
      };
    case "setMode":
      return {
        ...state,
        draftMode: action.mode,
        saveError: null,
        confirmDiscard: false,
        testResult: null,
        testError: null,
      };
    case "setUrl":
      return {
        ...state,
        draftUrl: action.url,
        saveError: null,
        confirmDiscard: false,
        testResult: null,
        testError: null,
      };
    case "resetDraft":
      return {
        ...state,
        draftMode: "followSystem",
        draftUrl: "",
        saveError: null,
        confirmDiscard: false,
        testResult: null,
        testError: null,
      };
    case "setRemote":
    case "syncRemotes": {
      const name = action.type === "setRemote" ? action.remote : state.selectedRemote;
      const selected = action.remotes.find((r) => r.name === name);
      if (!selected && action.type === "setRemote") return state;
      const next = selected ?? action.remotes.find((r) => r.name === "origin") ?? action.remotes[0];
      const selectedRemote = next?.name ?? "";
      const selectedFetchUrl = next?.fetchUrl ?? "";
      if (selectedRemote === state.selectedRemote && selectedFetchUrl === state.selectedFetchUrl) {
        return state;
      }
      return {
        ...state,
        selectedRemote,
        selectedFetchUrl,
        testing: false,
        testResult: null,
        testError: null,
      };
    }
    case "saveStarted":
      if (action.repoId !== state.repoId) return state;
      return {
        ...state,
        saving: true,
        saveError: null,
        saveSeq: action.seq,
      };
    case "saveSucceeded":
      if (action.repoId !== state.repoId || action.seq !== state.saveSeq) {
        return state;
      }
      return {
        ...state,
        saving: false,
        saveError: null,
        saved: action.payload.proxy,
        draftMode: action.payload.proxy.mode,
        draftUrl: action.payload.proxy.url ?? "",
        invalidSavedMessage: action.payload.invalidSavedMessage
          ? redactSensitiveText(action.payload.invalidSavedMessage)
          : null,
        canSave: action.payload.canSave,
        saveDisabledReason: action.payload.saveDisabledReason,
        confirmDiscard: false,
      };
    case "saveFailed":
      if (action.repoId !== state.repoId || action.seq !== state.saveSeq) {
        return state;
      }
      return {
        ...state,
        saving: false,
        saveError: redactSensitiveText(action.error),
      };
    case "testStarted":
      if (action.repoId !== state.repoId) return state;
      return {
        ...state,
        testing: true,
        testResult: null,
        testError: null,
        testSeq: action.seq,
      };
    case "testSucceeded":
      if (!state.testing || action.repoId !== state.repoId || action.seq !== state.testSeq) {
        return state;
      }
      return {
        ...state,
        testing: false,
        testError: null,
        testResult: action.result,
      };
    case "testFailed":
      if (!state.testing || action.repoId !== state.repoId || action.seq !== state.testSeq) {
        return state;
      }
      return {
        ...state,
        testing: false,
        testError: redactSensitiveText(action.error),
      };
    case "testCancelled":
      if (!state.testing || action.repoId !== state.repoId || action.seq !== state.testSeq) {
        return state;
      }
      return {
        ...state,
        testing: false,
        testError: null,
      };
    case "setConfirmDiscard":
      return {
        ...state,
        confirmDiscard: action.open,
      };
  }
}
