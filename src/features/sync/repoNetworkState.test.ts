import { describe, expect, it } from "vitest";
import type { ProxyTestResult, RemoteInfo, RepoProxyState } from "@/lib/types";
import { defaultRepoConfig, normalizeRepoConfig } from "@/lib/configModel";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import {
  canSaveNetworkDraft,
  canTestNetworkDraft,
  createInitialNetworkState,
  isNetworkDraftDirty,
  repoNetworkReducer,
  validateNetworkDraft,
} from "./repoNetworkState";

const httpRemotes: RemoteInfo[] = [
  { name: "origin", fetchUrl: "https://github.com/org/repo.git", pushUrls: [] },
  { name: "upstream", fetchUrl: "git@github.com:org/upstream.git", pushUrls: [] },
];

function loadedPayload(overrides: Partial<RepoProxyState> = {}): RepoProxyState {
  return {
    repoPath: "/repos/alpha",
    name: "alpha",
    proxy: { mode: "followSystem" },
    invalidSavedMessage: null,
    canSave: true,
    saveDisabledReason: null,
    ...overrides,
  };
}

function sampleTestResult(overrides: Partial<ProxyTestResult> = {}): ProxyTestResult {
  return {
    ok: true,
    remote: "origin",
    remoteUrlDisplay: "https://github.com/org/repo.git",
    transport: "https",
    effectiveMode: "custom",
    proxyApplied: true,
    proxyUrlDisplay: "http://127.0.0.1:7890",
    elapsedMs: 42,
    emptyRepository: false,
    message: "Connection succeeded.",
    note: null,
    errorKind: null,
    command: "git -c http.proxy=http://127.0.0.1:7890 ls-remote -- origin",
    stderr: null,
    ...overrides,
  };
}

describe("repoNetworkReducer", () => {
  it("loads defaults, switches modes, validates live, saves and resets cleanly", () => {
    let state = createInitialNetworkState("repo-a", httpRemotes);
    expect(state.loading).toBe(true);
    expect(state.selectedRemote).toBe("origin");
    expect(canSaveNetworkDraft(state)).toBe(false);

    state = repoNetworkReducer(state, {
      type: "loadStarted",
      repoId: "repo-a",
      seq: 1,
    });
    state = repoNetworkReducer(state, {
      type: "loadSucceeded",
      repoId: "repo-a",
      seq: 1,
      payload: loadedPayload(),
    });
    expect(state.loading).toBe(false);
    expect(isNetworkDraftDirty(state)).toBe(false);
    expect(canSaveNetworkDraft(state)).toBe(false);

    // Switching to custom mode starts with invalid empty URL.
    state = repoNetworkReducer(state, { type: "setMode", mode: "custom" });
    expect(isNetworkDraftDirty(state)).toBe(true);
    expect(validateNetworkDraft(state).valid).toBe(false);
    expect(canSaveNetworkDraft(state)).toBe(false);
    expect(canTestNetworkDraft(state, httpRemotes)).toBe(false);

    // Switching to non-HTTP remote still allows connectivity test without proxy injection.
    state = repoNetworkReducer(state, {
      type: "setRemote",
      remote: "upstream",
      remotes: httpRemotes,
    });
    expect(canTestNetworkDraft(state, httpRemotes)).toBe(true);

    // Switch back to HTTP remote and enter valid custom proxy URL.
    state = repoNetworkReducer(state, {
      type: "setRemote",
      remote: "origin",
      remotes: httpRemotes,
    });
    state = repoNetworkReducer(state, {
      type: "setUrl",
      url: "http://127.0.0.1:7890/",
    });
    expect(validateNetworkDraft(state)).toEqual({
      valid: true,
      error: null,
      normalized: { mode: "custom", url: "http://127.0.0.1:7890" },
    });
    expect(canSaveNetworkDraft(state)).toBe(true);
    expect(canTestNetworkDraft(state, httpRemotes)).toBe(true);

    // Save succeeds.
    state = repoNetworkReducer(state, {
      type: "saveStarted",
      repoId: "repo-a",
      seq: 1,
    });
    expect(canSaveNetworkDraft(state)).toBe(false);
    state = repoNetworkReducer(state, {
      type: "saveSucceeded",
      repoId: "repo-a",
      seq: 1,
      payload: loadedPayload({
        proxy: { mode: "custom", url: "http://127.0.0.1:7890" },
      }),
    });
    expect(isNetworkDraftDirty(state)).toBe(false);
    expect(state.saved).toEqual({
      mode: "custom",
      url: "http://127.0.0.1:7890",
    });

    // Resetting returns draft to followSystem and marks dirty so Cancel still avoids mutating saved config.
    state = repoNetworkReducer(state, { type: "resetDraft" });
    expect(state.draftMode).toBe("followSystem");
    expect(state.saved.mode).toBe("custom");
    expect(isNetworkDraftDirty(state)).toBe(true);
    expect(canSaveNetworkDraft(state)).toBe(true);
  });

  it("ignores stale async load, save and test responses and redacts errors", () => {
    let state = createInitialNetworkState("repo-a", httpRemotes);
    state = repoNetworkReducer(state, { type: "loadStarted", repoId: "repo-a", seq: 2 });

    // Stale load seq=1 and wrong repoId must be ignored.
    state = repoNetworkReducer(state, {
      type: "loadSucceeded",
      repoId: "repo-a",
      seq: 1,
      payload: loadedPayload({ proxy: { mode: "disabled" } }),
    });
    state = repoNetworkReducer(state, {
      type: "loadSucceeded",
      repoId: "repo-b",
      seq: 2,
      payload: loadedPayload({ proxy: { mode: "disabled" } }),
    });
    expect(state.loading).toBe(true);

    state = repoNetworkReducer(state, {
      type: "loadSucceeded",
      repoId: "repo-a",
      seq: 2,
      payload: loadedPayload({ proxy: { mode: "followSystem" } }),
    });
    expect(state.loading).toBe(false);

    // Save failure preserves draft and redacts any embedded secret.
    state = repoNetworkReducer(state, { type: "setMode", mode: "disabled" });
    state = repoNetworkReducer(state, { type: "saveStarted", repoId: "repo-a", seq: 5 });
    state = repoNetworkReducer(state, {
      type: "saveFailed",
      repoId: "repo-a",
      seq: 5,
      error: "failed contacting http://alice:topsecret@127.0.0.1:7890",
    });
    expect(state.draftMode).toBe("disabled");
    expect(state.saveError).not.toContain("topsecret");
    expect(state.saveError).toContain("***@127.0.0.1:7890");

    // Stale connection test result ignored after starting a newer test.
    state = repoNetworkReducer(state, { type: "testStarted", repoId: "repo-a", seq: 1 });
    state = repoNetworkReducer(state, { type: "testStarted", repoId: "repo-a", seq: 2 });
    state = repoNetworkReducer(state, {
      type: "testSucceeded",
      repoId: "repo-a",
      seq: 1,
      result: sampleTestResult({ elapsedMs: 999 }),
    });
    expect(state.testing).toBe(true);
    expect(state.testResult).toBeNull();

    state = repoNetworkReducer(state, {
      type: "testSucceeded",
      repoId: "repo-a",
      seq: 2,
      result: sampleTestResult({ emptyRepository: true, elapsedMs: 12 }),
    });
    expect(state.testing).toBe(false);
    expect(state.testResult?.emptyRepository).toBe(true);
    expect(state.testResult?.elapsedMs).toBe(12);

    // Cancelling stops spinner cleanly.
    state = repoNetworkReducer(state, { type: "testStarted", repoId: "repo-a", seq: 3 });
    state = repoNetworkReducer(state, { type: "testCancelled", repoId: "repo-a", seq: 3 });
    expect(state.testing).toBe(false);
    expect(state.testError).toBeNull();
  });

  it("allows clearing an invalid saved proxy setting and isolates repoConfigStore updates", () => {
    let state = createInitialNetworkState("repo-a", httpRemotes);
    state = repoNetworkReducer(state, { type: "loadStarted", repoId: "repo-a", seq: 1 });
    state = repoNetworkReducer(state, {
      type: "loadSucceeded",
      repoId: "repo-a",
      seq: 1,
      payload: loadedPayload({
        invalidSavedMessage: 'Saved proxy mode "future" is not supported.',
      }),
    });
    expect(canSaveNetworkDraft(state)).toBe(true);

    // Store updates remain isolated per repo and preserve unknown extension keys.
    const base = normalizeRepoConfig({
      ...defaultRepoConfig(),
      repoSettings: {
        "/repos/alpha": {
          proxy: { mode: "disabled" },
          futureKey: "keep",
        },
        "/repos/beta": {
          proxy: { mode: "custom", url: "http://127.0.0.1:7890" },
        },
      },
    });
    useRepoConfigStore.getState().hydrate(base);
    useRepoConfigStore
      .getState()
      .setRepoProxy("/repos/alpha", { mode: "followSystem" });
    const afterAlphaReset = useRepoConfigStore.getState().config.repoSettings;
    expect(afterAlphaReset["/repos/alpha"]).toEqual({ futureKey: "keep" });
    expect(afterAlphaReset["/repos/beta"]).toEqual({
      proxy: { mode: "custom", url: "http://127.0.0.1:7890" },
    });

    useRepoConfigStore
      .getState()
      .setRepoProxy("/repos/beta", { mode: "followSystem" });
    expect(useRepoConfigStore.getState().config.repoSettings["/repos/beta"]).toBeUndefined();
    useRepoConfigStore.getState().reset();
  });

  it("keeps a running test bound to its draft and ignores a changed remote", () => {
    const empty = createInitialNetworkState("a", []);
    expect(repoNetworkReducer(empty, { type: "syncRemotes", remotes: [] })).toBe(empty);
    let state = createInitialNetworkState("a", httpRemotes);
    state = repoNetworkReducer(state, { type: "loadSucceeded", repoId: "a", seq: 0, payload: loadedPayload() });
    state = repoNetworkReducer(state, { type: "setMode", mode: "disabled" });
    state = repoNetworkReducer(state, { type: "testStarted", repoId: "a", seq: 1 });
    expect(canSaveNetworkDraft(state)).toBe(false);
    expect(repoNetworkReducer(state, { type: "resetDraft" })).toBe(state);
    expect(repoNetworkReducer(state, { type: "setUrl", url: "http://other" })).toBe(state);
    const remotes = [{ ...httpRemotes[0], fetchUrl: "https://changed.example" }];
    state = repoNetworkReducer(state, { type: "syncRemotes", remotes });
    expect(state.testing).toBe(false);
    state = repoNetworkReducer(state, { type: "testSucceeded", repoId: "a", seq: 1, result: sampleTestResult() });
    expect(state.testResult).toBeNull();
    expect(canTestNetworkDraft(state, remotes)).toBe(true);
  });

  it("disables saving when config store is read-only or load failed", () => {
    let state = createInitialNetworkState("repo-a", httpRemotes);
    state = repoNetworkReducer(state, { type: "loadStarted", repoId: "repo-a", seq: 1 });
    state = repoNetworkReducer(state, {
      type: "loadSucceeded",
      repoId: "repo-a",
      seq: 1,
      payload: loadedPayload({
        canSave: false,
        saveDisabledReason: "Newer configuration version detected.",
      }),
    });
    state = repoNetworkReducer(state, { type: "setMode", mode: "disabled" });
    expect(canSaveNetworkDraft(state)).toBe(false);

    let failed = createInitialNetworkState("repo-a", httpRemotes);
    failed = repoNetworkReducer(failed, { type: "loadStarted", repoId: "repo-a", seq: 1 });
    failed = repoNetworkReducer(failed, {
      type: "loadFailed",
      repoId: "repo-a",
      seq: 1,
      error: "IPC failed",
    });
    failed = repoNetworkReducer(failed, { type: "setMode", mode: "disabled" });
    expect(canSaveNetworkDraft(failed)).toBe(false);
    expect(canTestNetworkDraft(failed, httpRemotes)).toBe(false);
  });
});
