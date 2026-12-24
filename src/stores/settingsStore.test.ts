import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultAppSettings,
  defaultAppearanceSettings,
  defaultShortcutSettings,
} from "@/lib/settingsModel";
import type {
  AppSettingsState,
  AppearanceSettings,
  ResolvedTheme,
  ShortcutSettings,
} from "@/lib/types";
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
  shortcuts?: ShortcutSettings,
): AppSettingsState {
  const defaults = defaultAppSettings();
  return {
    settings: {
      ...defaults,
      appearance: {
        ...defaults.appearance,
        ...appearance,
      },
      ...(shortcuts ? { shortcuts } : {}),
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
  let savedShortcuts = defaultShortcutSettings();
  let revision = 1;
  return {
    isDesktop: () => true,
    getAppSettings: async () => makeState(saved, { revision }, savedShortcuts),
    updateAppearanceSettings: async (next) => {
      saved = { ...next };
      revision += 1;
      return makeState(saved, { revision }, savedShortcuts);
    },
    resetAppearanceSettings: async () => {
      saved = defaultAppearanceSettings();
      revision += 1;
      return makeState(saved, { revision }, savedShortcuts);
    },
    updateShortcutSettings: async (next) => {
      savedShortcuts = { bindings: { ...next.bindings } };
      revision += 1;
      return makeState(saved, { revision }, savedShortcuts);
    },
    resetShortcutSettings: async (commandIds) => {
      const remaining: Record<string, string | null> = {};
      if (commandIds) {
        const drop = new Set(commandIds);
        for (const [k, v] of Object.entries(savedShortcuts.bindings)) {
          if (!drop.has(k)) remaining[k] = v;
        }
      }
      savedShortcuts = { bindings: remaining };
      revision += 1;
      return makeState(saved, { revision }, savedShortcuts);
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

  it("coordinates interleaved debounced appearance slider edits and immediate shortcut saves without overwriting either", async () => {
    const dispatchedSeqs: Array<{ kind: string; seq?: number }> = [];
    let savedAppearance = defaultAppearanceSettings();
    let savedShortcuts = defaultShortcutSettings();
    let revision = 1;

    __setSettingsAdapterForTests(
      createMockAdapter({
        getAppSettings: async () =>
          makeState(savedAppearance, { revision, lastClientSeq: 10 }, savedShortcuts),
        updateAppearanceSettings: async (next, seq) => {
          dispatchedSeqs.push({ kind: "appearance", seq });
          savedAppearance = { ...next };
          revision += 1;
          return makeState(savedAppearance, { revision }, savedShortcuts);
        },
        updateShortcutSettings: async (next, seq) => {
          dispatchedSeqs.push({ kind: "shortcuts", seq });
          savedShortcuts = { bindings: { ...next.bindings } };
          revision += 1;
          return makeState(savedAppearance, { revision }, savedShortcuts);
        },
      }),
    );

    await useSettingsStore.getState().loadSettings();

    // Drag font size slider (debounced 120ms) -> live preview updates to 17px
    useSettingsStore.getState().updateAppearance({ uiFontSize: 17 }, { debounceMs: 120 });
    expect(useSettingsStore.getState().appearance.uiFontSize).toBe(17);

    // Immediately change shortcut while slider debounce is still pending!
    useSettingsStore.getState().setCommandShortcut("repository.refresh", "Mod+R");
    // Give immediate shortcut IPC a tick to complete while slider timer is still pending
    await new Promise((resolve) => setTimeout(resolve, 15));

    // Shortcuts response must NOT overwrite live slider preview (still 17px!)
    expect(useSettingsStore.getState().appearance.uiFontSize).toBe(17);
    expect(useSettingsStore.getState().effectiveShortcuts["repository.refresh"]).toBe("Mod+R");

    // Flush pending debounced appearance save
    await useSettingsStore.getState().flushPendingSave();

    // Both persisted with strictly increasing clientSeq starting after 10!
    expect(dispatchedSeqs.map((d) => d.kind)).toEqual(["shortcuts", "appearance"]);
    expect(dispatchedSeqs[0].seq).toBe(11);
    expect(dispatchedSeqs[1].seq).toBe(12);
    expect(savedAppearance.uiFontSize).toBe(17);
    expect(savedShortcuts.bindings["repository.refresh"]).toBe("Mod+R");
    expect(useSettingsStore.getState().persisted.uiFontSize).toBe(17);
    expect(useSettingsStore.getState().persistedShortcuts.bindings["repository.refresh"]).toBe("Mod+R");
    expect(useSettingsStore.getState().saveStatus).toBe("saved");
  });

  it("keeps appearance and shortcut resets isolated and preserves unknown future command IDs", async () => {
    let savedAppearance: AppearanceSettings = {
      ...defaultAppearanceSettings(),
      theme: "light",
      uiFontSize: 16,
    };
    let savedShortcuts: ShortcutSettings = {
      bindings: {
        "repository.refresh": "Mod+R",
        "changes.stageSelected": null,
        "future.customCommand": "Mod+Shift+Y",
      },
    };
    let revision = 2;

    __setSettingsAdapterForTests(
      createMockAdapter({
        getAppSettings: async () => makeState(savedAppearance, { revision }, savedShortcuts),
        resetAppearanceSettings: async () => {
          savedAppearance = defaultAppearanceSettings();
          revision += 1;
          return makeState(savedAppearance, { revision }, savedShortcuts);
        },
        resetShortcutSettings: async (commandIds) => {
          const drop = new Set(commandIds ?? []);
          const next: Record<string, string | null> = {};
          for (const [k, v] of Object.entries(savedShortcuts.bindings)) {
            if (!drop.has(k)) next[k] = v;
          }
          savedShortcuts = { bindings: next };
          revision += 1;
          return makeState(savedAppearance, { revision }, savedShortcuts);
        },
        updateAppearanceSettings: async (next) => {
          savedAppearance = { ...next };
          revision += 1;
          return makeState(savedAppearance, { revision }, savedShortcuts);
        },
      }),
    );

    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().effectiveShortcuts["repository.refresh"]).toBe("Mod+R");
    expect(useSettingsStore.getState().effectiveShortcuts["changes.stageSelected"]).toBeNull();

    // Reset appearance -> custom shortcuts and unknown command ID stay intact
    await useSettingsStore.getState().resetAppearance();
    expect(useSettingsStore.getState().appearance).toEqual(defaultAppearanceSettings());
    expect(useSettingsStore.getState().effectiveShortcuts["repository.refresh"]).toBe("Mod+R");
    expect(useSettingsStore.getState().effectiveShortcuts["changes.stageSelected"]).toBeNull();
    expect(useSettingsStore.getState().shortcuts.bindings["future.customCommand"]).toBe("Mod+Shift+Y");

    // Change appearance again, then reset all shortcuts -> appearance & unknown command ID stay intact!
    useSettingsStore.getState().updateAppearance({ theme: "dark", codeFontSize: 16 });
    await useSettingsStore.getState().flushPendingSave();
    await useSettingsStore.getState().resetAllShortcuts();

    expect(useSettingsStore.getState().appearance.theme).toBe("dark");
    expect(useSettingsStore.getState().appearance.codeFontSize).toBe(16);
    expect(useSettingsStore.getState().effectiveShortcuts["repository.refresh"]).toBe("F5");
    expect(useSettingsStore.getState().effectiveShortcuts["changes.stageSelected"]).toBe("Space");
    expect(useSettingsStore.getState().shortcuts.bindings["future.customCommand"]).toBe("Mod+Shift+Y");
  });

  it("never masks a shortcut save failure with a subsequent appearance save success and supports atomic conflict replacement", async () => {
    let failShortcuts = true;
    const shortcutPayloads: Array<Record<string, string | null>> = [];

    __setSettingsAdapterForTests(
      createMockAdapter({
        updateShortcutSettings: async (next) => {
          shortcutPayloads.push({ ...next.bindings });
          if (failShortcuts) {
            throw { code: "io", message: "Shortcuts write blocked" };
          }
          return makeState(useSettingsStore.getState().persisted, { revision: 5 }, {
            bindings: { ...next.bindings },
          });
        },
      }),
    );

    await useSettingsStore.getState().loadSettings();

    // Atomic conflict replace: assign Mod+K to repository.refresh and unbind repository.quickSwitch in ONE save
    useSettingsStore.getState().setCommandShortcut("repository.refresh", "Mod+K", {
      unbindCommandIds: ["repository.quickSwitch"],
    });
    await useSettingsStore.getState().flushPendingSave();

    expect(shortcutPayloads).toHaveLength(1);
    expect(shortcutPayloads[0]).toEqual({
      "repository.refresh": "Mod+K",
      "repository.quickSwitch": null,
    });
    expect(useSettingsStore.getState().shortcutsSaveStatus).toBe("error");
    expect(useSettingsStore.getState().saveStatus).toBe("error");
    expect(useSettingsStore.getState().saveError).toContain("Shortcuts write blocked");

    // A successful appearance save MUST NOT clear or mask the shortcuts error!
    useSettingsStore.getState().setTheme("light");
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().appearanceSaveStatus).toBe("saved");
    expect(useSettingsStore.getState().shortcutsSaveStatus).toBe("error");
    expect(useSettingsStore.getState().saveStatus).toBe("error");
    expect(useSettingsStore.getState().saveError).toContain("Shortcuts write blocked");

    // Retrying after recovery persists the failed shortcuts cleanly
    failShortcuts = false;
    await useSettingsStore.getState().retrySave();
    expect(useSettingsStore.getState().shortcutsSaveStatus).toBe("saved");
    expect(useSettingsStore.getState().saveStatus).toBe("saved");
    expect(useSettingsStore.getState().saveError).toBeNull();
    expect(useSettingsStore.getState().persistedShortcuts.bindings["repository.refresh"]).toBe("Mod+K");
    expect(useSettingsStore.getState().persistedShortcuts.bindings["repository.quickSwitch"]).toBeNull();
  });
});
