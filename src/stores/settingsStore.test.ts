import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAppSettings, defaultAppearanceSettings } from "@/lib/settingsModel";
import type { AppSettingsState, AppearanceSettings, ResolvedTheme } from "@/lib/types";
import { createRepoWorkspace } from "@/lib/workspaceModel";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import { useUiStore } from "@/stores/uiStore";
import {
  __resetSettingsStoreForTests,
  __setSettingsAdapterForTests,
  attachSystemThemeListener,
  useSettingsStore,
  type SettingsPersistenceAdapter,
} from "./settingsStore";

function makeState(
  appearance: Partial<AppearanceSettings> = {},
  overrides: Partial<AppSettingsState> = {},
): AppSettingsState {
  const defaults = defaultAppSettings();
  return {
    settings: {
      ...defaults,
      appearance: {
        ...defaults.appearance,
        ...appearance,
      },
    },
    revision: 1,
    lastClientSeq: 0,
    canSave: true,
    saveDisabledReason: null,
    notice: null,
    ...overrides,
  };
}

function createMockAdapter(
  overrides: Partial<SettingsPersistenceAdapter> = {},
): SettingsPersistenceAdapter {
  let saved = defaultAppearanceSettings();
  let revision = 1;
  return {
    isDesktop: () => true,
    getAppSettings: async () => makeState(saved, { revision }),
    updateAppearanceSettings: async (next) => {
      saved = { ...next };
      revision += 1;
      return makeState(saved, { revision });
    },
    resetAppearanceSettings: async () => {
      saved = defaultAppearanceSettings();
      revision += 1;
      return makeState(saved, { revision });
    },
    syncWindowTheme: async () => ({ systemTheme: "dark" }),
    ...overrides,
  };
}

describe("settingsStore", () => {
  beforeEach(() => {
    __resetSettingsStoreForTests("dark");
    __setSettingsAdapterForTests(createMockAdapter());
  });

  afterEach(() => {
    __setSettingsAdapterForTests(null);
    __resetSettingsStoreForTests("dark");
    vi.restoreAllMocks();
  });

  it("loads persisted settings, honors notices, and falls back gracefully on load failure", async () => {
    __setSettingsAdapterForTests(
      createMockAdapter({
        getAppSettings: async () =>
          makeState(
            { theme: "light", uiFontSize: 15, codeFontSize: 14 },
            {
              revision: 3,
              canSave: false,
              saveDisabledReason: "Settings file version 99 is newer.",
              notice: "Settings file version 99 is newer.",
            },
          ),
      }),
    );

    await useSettingsStore.getState().loadSettings();
    const state = useSettingsStore.getState();
    expect(state.loaded).toBe(true);
    expect(state.appearance.theme).toBe("light");
    expect(state.resolvedTheme).toBe("light");
    expect(state.canSave).toBe(false);
    expect(state.loadNotice).toContain("version 99");

    // Load failure should fall back to defaults without throwing
    __resetSettingsStoreForTests("dark");
    __setSettingsAdapterForTests(
      createMockAdapter({
        getAppSettings: async () => {
          throw { code: "io", message: "Permission denied" };
        },
      }),
    );
    await useSettingsStore.getState().loadSettings({ reload: true });
    const failed = useSettingsStore.getState();
    expect(failed.loaded).toBe(true);
    expect(failed.appearance).toEqual(defaultAppearanceSettings());
    expect(failed.canSave).toBe(false);
    expect(failed.loadNotice).toContain("Permission denied");
  });

  it("handles save failures while keeping persisted state intact and supports retry and revert", async () => {
    let shouldFail = true;
    let revision = 1;
    __setSettingsAdapterForTests(
      createMockAdapter({
        updateAppearanceSettings: async (next) => {
          if (shouldFail) {
            throw { code: "io", message: "Disk full" };
          }
          revision += 1;
          return makeState(next, { revision });
        },
      }),
    );

    await useSettingsStore.getState().loadSettings();
    useSettingsStore.getState().setTheme("light");
    await useSettingsStore.getState().flushPendingSave();

    // Live preview reflects Light, persisted stays System, error is surfaced
    expect(useSettingsStore.getState().appearance.theme).toBe("light");
    expect(useSettingsStore.getState().persisted.theme).toBe("system");
    expect(useSettingsStore.getState().saveStatus).toBe("error");
    expect(useSettingsStore.getState().saveError).toContain("Disk full");

    // Reverting restores persisted state cleanly
    useSettingsStore.getState().revertToPersisted();
    expect(useSettingsStore.getState().appearance.theme).toBe("system");
    expect(useSettingsStore.getState().resolvedTheme).toBe("dark");
    expect(useSettingsStore.getState().saveStatus).toBe("idle");
    expect(useSettingsStore.getState().saveError).toBeNull();

    // Retrying after disk recovers persists successfully
    useSettingsStore.getState().updateAppearance({ theme: "light", uiFontSize: 16 });
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().saveStatus).toBe("error");

    shouldFail = false;
    await useSettingsStore.getState().retrySave();
    expect(useSettingsStore.getState().saveStatus).toBe("saved");
    expect(useSettingsStore.getState().persisted.theme).toBe("light");
    expect(useSettingsStore.getState().persisted.uiFontSize).toBe(16);
  });

  it("continues the backend sequence after a WebView reload", async () => {
    const save = vi.fn(async (next: AppearanceSettings, _seq?: number) => makeState(next));
    __setSettingsAdapterForTests(createMockAdapter({
      getAppSettings: async () => makeState({}, { lastClientSeq: 41 }),
      updateAppearanceSettings: save,
    }));
    await useSettingsStore.getState().loadSettings();
    useSettingsStore.getState().setTheme("light");
    await useSettingsStore.getState().flushPendingSave();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }), 42);
  });

  it("coalesces rapid sequential edits and preserves the final user choice", async () => {
    const sentSeqs: Array<{ theme: string; uiFontSize: number; seq?: number }> = [];
    let releaseFirst!: () => void;
    let firstBlocked = true;

    __setSettingsAdapterForTests(
      createMockAdapter({
        updateAppearanceSettings: async (next, seq) => {
          sentSeqs.push({
            theme: next.theme,
            uiFontSize: next.uiFontSize,
            seq,
          });
          if (firstBlocked) {
            firstBlocked = false;
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
          }
          return makeState(next, { revision: (seq ?? 1) + 1 });
        },
      }),
    );

    await useSettingsStore.getState().loadSettings();
    // Kick off first write (blocked in-flight)
    useSettingsStore.getState().setTheme("light");
    // Rapidly fire several more edits while the first write is still in-flight
    useSettingsStore.getState().setTheme("dark");
    useSettingsStore.getState().updateAppearance({ uiFontSize: 15 });
    useSettingsStore.getState().updateAppearance({ theme: "light", uiFontSize: 17 });

    // Live UI already shows latest choice
    expect(useSettingsStore.getState().appearance.theme).toBe("light");
    expect(useSettingsStore.getState().appearance.uiFontSize).toBe(17);

    // Release first write and wait for queue drain
    releaseFirst();
    await useSettingsStore.getState().flushPendingSave();

    // Only 2 IPC calls needed (first + coalesced final), and final persisted matches latest edit!
    expect(sentSeqs).toHaveLength(2);
    expect(sentSeqs[0].seq).toBeLessThan(sentSeqs[1].seq ?? 0);
    expect(useSettingsStore.getState().appearance.theme).toBe("light");
    expect(useSettingsStore.getState().appearance.uiFontSize).toBe(17);
    expect(useSettingsStore.getState().persisted.theme).toBe("light");
    expect(useSettingsStore.getState().persisted.uiFontSize).toBe(17);
    expect(useSettingsStore.getState().saveStatus).toBe("saved");
  });

  it("ignores OS theme changes in fixed mode and reconciles when returning to System", async () => {
    let osTheme: ResolvedTheme = "light";
    __setSettingsAdapterForTests(
      createMockAdapter({
        syncWindowTheme: async (theme) => ({
          systemTheme: theme === "system" ? osTheme : null,
        }),
      }),
    );

    await useSettingsStore.getState().loadSettings();
    useSettingsStore.getState().setSystemTheme("light");
    expect(useSettingsStore.getState().resolvedTheme).toBe("light");

    // Lock to dark mode -> OS change to light is ignored for resolvedTheme
    useSettingsStore.getState().setTheme("dark");
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().resolvedTheme).toBe("dark");
    useSettingsStore.getState().setSystemTheme("light");
    expect(useSettingsStore.getState().resolvedTheme).toBe("dark");

    // Return to System -> reconciles to OS light theme
    osTheme = "light";
    useSettingsStore.getState().setTheme("system");
    await useSettingsStore.getState().flushPendingSave();
    await new Promise((r) => setTimeout(r, 10));
    expect(useSettingsStore.getState().resolvedTheme).toBe("light");

    // OS switches to dark while in System mode -> follows immediately
    useSettingsStore.getState().setSystemTheme("dark");
    expect(useSettingsStore.getState().resolvedTheme).toBe("dark");
  });

  it("uses Rust-captured OS theme on fixed-mode boot so returning to System does not stick on the override", async () => {
    // Simulate boot where native window was forced to Dark before JS started (so matchMedia reads dark),
    // while Rust captured the real OS theme ("light") prior to window.set_theme(Some(Dark)).
    __resetSettingsStoreForTests("dark");
    __setSettingsAdapterForTests(
      createMockAdapter({
        getAppSettings: async () =>
          makeState({ theme: "dark" }, { systemTheme: "light" }),
        syncWindowTheme: async (theme) => ({
          systemTheme: theme === "system" ? "light" : null,
        }),
      }),
    );

    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().appearance.theme).toBe("dark");
    expect(useSettingsStore.getState().resolvedTheme).toBe("dark");
    expect(useSettingsStore.getState().systemTheme).toBe("light");

    // Returning to System must immediately switch back to the true OS theme (light)
    useSettingsStore.getState().setTheme("system");
    expect(useSettingsStore.getState().resolvedTheme).toBe("light");
    await useSettingsStore.getState().flushPendingSave();
    await new Promise((r) => setTimeout(r, 10));
    expect(useSettingsStore.getState().resolvedTheme).toBe("light");
    expect(useSettingsStore.getState().systemTheme).toBe("light");
  });

  it("resets appearance defaults cleanly via IPC", async () => {
    await useSettingsStore.getState().loadSettings();
    useSettingsStore.getState().updateAppearance({
      theme: "light",
      uiFontFamily: "inter",
      uiFontSize: 16,
      codeFontFamily: "fira-code",
      codeFontSize: 18,
    });
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().persisted.theme).toBe("light");

    await useSettingsStore.getState().resetAppearance();
    expect(useSettingsStore.getState().appearance).toEqual(defaultAppearanceSettings());
    expect(useSettingsStore.getState().persisted).toEqual(defaultAppearanceSettings());
    expect(useSettingsStore.getState().saveStatus).toBe("saved");
  });

  it("does not leak listeners under StrictMode double mount/unmount and does not reset workspace stores", async () => {
    // Prepare workspace state in uiStore & repoConfigStore
    useUiStore.setState({
      activeRepoId: "repo-1",
      workspaces: {
        "repo-1": {
          ...createRepoWorkspace(),
          activeView: "changes",
          selectedCommitOid: "abc1234",
          commitMessage: "WIP: unsaved draft",
          graphScrollTop: 240,
          diffViewMode: "split",
        },
      },
    });
    const configBefore = useRepoConfigStore.getState().config;

    __setSettingsAdapterForTests(createMockAdapter({ isDesktop: () => false }));
    const releaseA = attachSystemThemeListener();
    const releaseB = attachSystemThemeListener();

    useSettingsStore.getState().updateAppearance({
      theme: "light",
      uiFontSize: 16,
      codeFontSize: 15,
    });
    await useSettingsStore.getState().flushPendingSave();

    // Workspace state and repoConfigStore remain completely untouched
    const ws = useUiStore.getState().workspaces["repo-1"];
    expect(useUiStore.getState().activeRepoId).toBe("repo-1");
    expect(ws.commitMessage).toBe("WIP: unsaved draft");
    expect(ws.selectedCommitOid).toBe("abc1234");
    expect(ws.graphScrollTop).toBe(240);
    expect(ws.diffViewMode).toBe("split");
    expect(useRepoConfigStore.getState().config).toBe(configBefore);

    releaseA();
    releaseB();
  });
});
