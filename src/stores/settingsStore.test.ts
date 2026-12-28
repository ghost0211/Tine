import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetI18nForTests,
  getLocalePreference,
  getResolvedLocale,
} from "@/i18n";
import {
  defaultAppSettings,
  defaultAppearanceSettings,
  defaultDiffSettings,
  defaultGeneralSettings,
  defaultGitSettings,
  defaultLanguageSettings,
  defaultShortcutSettings,
  defaultUpdateSettings,
} from "@/lib/settingsModel";
import type {
  AppSettings,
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
  sections?: Partial<
    Pick<AppSettings, "language" | "general" | "git" | "diff" | "updates">
  >,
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
      language: sections?.language ?? defaults.language,
      general: sections?.general ?? defaults.general,
      git: sections?.git ?? defaults.git,
      diff: sections?.diff ?? defaults.diff,
      updates: sections?.updates ?? defaults.updates,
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
  let savedLanguage = defaultLanguageSettings();
  let savedGeneral = defaultGeneralSettings();
  let savedGit = defaultGitSettings();
  let savedDiff = defaultDiffSettings();
  let savedUpdates = defaultUpdateSettings();
  let revision = 1;

  const snapshot = () =>
    makeState(saved, { revision }, savedShortcuts, {
      language: savedLanguage,
      general: savedGeneral,
      git: savedGit,
      diff: savedDiff,
      updates: savedUpdates,
    });

  return {
    isDesktop: () => true,
    getAppSettings: async () => snapshot(),
    updateAppearanceSettings: async (next) => {
      saved = { ...next };
      revision += 1;
      return snapshot();
    },
    resetAppearanceSettings: async () => {
      saved = defaultAppearanceSettings();
      revision += 1;
      return snapshot();
    },
    updateShortcutSettings: async (next) => {
      savedShortcuts = { bindings: { ...next.bindings } };
      revision += 1;
      return snapshot();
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
      return snapshot();
    },
    updateLanguageSettings: async (next) => {
      savedLanguage = { locale: next.locale };
      revision += 1;
      return snapshot();
    },
    resetLanguageSettings: async () => {
      savedLanguage = defaultLanguageSettings();
      revision += 1;
      return snapshot();
    },
    updateGeneralSettings: async (next) => {
      savedGeneral = { confirmBeforeDiscard: next.confirmBeforeDiscard };
      revision += 1;
      return snapshot();
    },
    resetGeneralSettings: async () => {
      savedGeneral = defaultGeneralSettings();
      revision += 1;
      return snapshot();
    },
    updateGitSettings: async (next) => {
      savedGit = { customGitPath: next.customGitPath };
      revision += 1;
      return snapshot();
    },
    resetGitSettings: async () => {
      savedGit = defaultGitSettings();
      revision += 1;
      return snapshot();
    },
    updateDiffSettings: async (next) => {
      savedDiff = { ...next };
      revision += 1;
      return snapshot();
    },
    resetDiffSettings: async () => {
      savedDiff = defaultDiffSettings();
      revision += 1;
      return snapshot();
    },
    updateUpdatesSettings: async (next) => {
      savedUpdates = { ...next };
      revision += 1;
      return snapshot();
    },
    resetUpdatesSettings: async () => {
      savedUpdates = defaultUpdateSettings();
      revision += 1;
      return snapshot();
    },
    syncWindowTheme: async () => ({ systemTheme: "dark" }),
    ...overrides,
  };
}

describe("settingsStore", () => {
  beforeEach(() => {
    __resetI18nForTests({ preference: "system", navigatorLanguages: ["en-US"] });
    __resetSettingsStoreForTests("dark");
    __setSettingsAdapterForTests(createMockAdapter());
  });

  afterEach(() => {
    __setSettingsAdapterForTests(null);
    __resetSettingsStoreForTests("dark");
    __resetI18nForTests({ preference: "system", navigatorLanguages: ["en-US"] });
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
            undefined,
            {
              language: { locale: "zh-CN" },
              general: { confirmBeforeDiscard: false },
              git: { customGitPath: "/opt/git/bin/git" },
              diff: { contextLines: 7, ignoreWhitespace: true, wordWrap: true },
              updates: {
                autoCheck: false,
                channel: "prerelease",
                skippedVersion: "1.2.0",
              },
            },
          ),
      }),
    );

    await useSettingsStore.getState().loadSettings();
    const state = useSettingsStore.getState();
    expect(state.loaded).toBe(true);
    expect(state.appearance.theme).toBe("light");
    expect(state.resolvedTheme).toBe("light");
    expect(state.language.locale).toBe("zh-CN");
    expect(getLocalePreference()).toBe("zh-CN");
    expect(getResolvedLocale()).toBe("zh-CN");
    expect(state.general.confirmBeforeDiscard).toBe(false);
    expect(state.git.customGitPath).toBe("/opt/git/bin/git");
    expect(state.diff).toEqual({
      contextLines: 7,
      ignoreWhitespace: true,
      wordWrap: true,
    });
    expect(state.updates).toEqual({
      autoCheck: false,
      channel: "prerelease",
      skippedVersion: "1.2.0",
    });
    expect(state.canSave).toBe(false);
    expect(state.loadNotice).toContain("version 99");

    // Load failure should fall back to defaults without throwing and resync locale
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
    expect(failed.language).toEqual(defaultLanguageSettings());
    expect(getLocalePreference()).toBe("system");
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
    useSettingsStore
      .getState()
      .updateAppearance({ theme: "light", uiFontSize: 16 });
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().saveStatus).toBe("error");

    shouldFail = false;
    await useSettingsStore.getState().retrySave();
    expect(useSettingsStore.getState().saveStatus).toBe("saved");
    expect(useSettingsStore.getState().persisted.theme).toBe("light");
    expect(useSettingsStore.getState().persisted.uiFontSize).toBe(16);
  });

  it("continues the backend sequence after a WebView reload", async () => {
    const save = vi.fn(async (next: AppearanceSettings, _seq?: number) =>
      makeState(next),
    );
    __setSettingsAdapterForTests(
      createMockAdapter({
        getAppSettings: async () => makeState({}, { lastClientSeq: 41 }),
        updateAppearanceSettings: save,
      }),
    );
    await useSettingsStore.getState().loadSettings();
    useSettingsStore.getState().setTheme("light");
    await useSettingsStore.getState().flushPendingSave();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ theme: "light" }),
      42,
    );
  });

  it("coalesces rapid sequential edits and preserves the final user choice", async () => {
    const sentSeqs: Array<{ theme: string; uiFontSize: number; seq?: number }> =
      [];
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
    useSettingsStore.getState().setTheme("light");
    useSettingsStore.getState().setTheme("dark");
    useSettingsStore.getState().updateAppearance({ uiFontSize: 15 });
    useSettingsStore
      .getState()
      .updateAppearance({ theme: "light", uiFontSize: 17 });

    expect(useSettingsStore.getState().appearance.theme).toBe("light");
    expect(useSettingsStore.getState().appearance.uiFontSize).toBe(17);

    releaseFirst();
    await useSettingsStore.getState().flushPendingSave();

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

    useSettingsStore.getState().setTheme("dark");
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().resolvedTheme).toBe("dark");
    useSettingsStore.getState().setSystemTheme("light");
    expect(useSettingsStore.getState().resolvedTheme).toBe("dark");

    osTheme = "light";
    useSettingsStore.getState().setTheme("system");
    await useSettingsStore.getState().flushPendingSave();
    await new Promise((r) => setTimeout(r, 10));
    expect(useSettingsStore.getState().resolvedTheme).toBe("light");

    useSettingsStore.getState().setSystemTheme("dark");
    expect(useSettingsStore.getState().resolvedTheme).toBe("dark");
  });

  it("uses Rust-captured OS theme on fixed-mode boot so returning to System does not stick on the override", async () => {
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
    expect(useSettingsStore.getState().appearance).toEqual(
      defaultAppearanceSettings(),
    );
    expect(useSettingsStore.getState().persisted).toEqual(
      defaultAppearanceSettings(),
    );
    expect(useSettingsStore.getState().saveStatus).toBe("saved");
  });

  it("does not leak listeners under StrictMode double mount/unmount and does not reset workspace stores across theme/language/diff changes", async () => {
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
    useSettingsStore.getState().setLocale("zh-CN");
    useSettingsStore.getState().updateDiff({
      contextLines: 8,
      ignoreWhitespace: true,
      wordWrap: true,
    });
    await useSettingsStore.getState().flushPendingSave();

    const ws = useUiStore.getState().workspaces["repo-1"];
    expect(useUiStore.getState().activeRepoId).toBe("repo-1");
    expect(ws.commitMessage).toBe("WIP: unsaved draft");
    expect(ws.selectedCommitOid).toBe("abc1234");
    expect(ws.graphScrollTop).toBe(240);
    expect(ws.diffViewMode).toBe("split");
    expect(useRepoConfigStore.getState().config).toBe(configBefore);
    expect(getResolvedLocale()).toBe("zh-CN");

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
          makeState(
            savedAppearance,
            { revision, lastClientSeq: 10 },
            savedShortcuts,
          ),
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

    useSettingsStore
      .getState()
      .updateAppearance({ uiFontSize: 17 }, { debounceMs: 120 });
    expect(useSettingsStore.getState().appearance.uiFontSize).toBe(17);

    useSettingsStore
      .getState()
      .setCommandShortcut("repository.refresh", "Mod+R");
    await new Promise((resolve) => setTimeout(resolve, 15));

    expect(useSettingsStore.getState().appearance.uiFontSize).toBe(17);
    expect(
      useSettingsStore.getState().effectiveShortcuts["repository.refresh"],
    ).toBe("Mod+R");

    await useSettingsStore.getState().flushPendingSave();

    expect(dispatchedSeqs.map((d) => d.kind)).toEqual([
      "shortcuts",
      "appearance",
    ]);
    expect(dispatchedSeqs[0].seq).toBe(11);
    expect(dispatchedSeqs[1].seq).toBe(12);
    expect(savedAppearance.uiFontSize).toBe(17);
    expect(savedShortcuts.bindings["repository.refresh"]).toBe("Mod+R");
    expect(useSettingsStore.getState().persisted.uiFontSize).toBe(17);
    expect(
      useSettingsStore.getState().persistedShortcuts.bindings[
        "repository.refresh"
      ],
    ).toBe("Mod+R");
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
        getAppSettings: async () =>
          makeState(savedAppearance, { revision }, savedShortcuts),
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
    expect(
      useSettingsStore.getState().effectiveShortcuts["repository.refresh"],
    ).toBe("Mod+R");
    expect(
      useSettingsStore.getState().effectiveShortcuts["changes.stageSelected"],
    ).toBeNull();

    await useSettingsStore.getState().resetAppearance();
    expect(useSettingsStore.getState().appearance).toEqual(
      defaultAppearanceSettings(),
    );
    expect(
      useSettingsStore.getState().effectiveShortcuts["repository.refresh"],
    ).toBe("Mod+R");
    expect(
      useSettingsStore.getState().shortcuts.bindings["future.customCommand"],
    ).toBe("Mod+Shift+Y");

    useSettingsStore
      .getState()
      .updateAppearance({ theme: "dark", codeFontSize: 16 });
    await useSettingsStore.getState().flushPendingSave();
    await useSettingsStore.getState().resetAllShortcuts();

    expect(useSettingsStore.getState().appearance.theme).toBe("dark");
    expect(useSettingsStore.getState().appearance.codeFontSize).toBe(16);
    expect(
      useSettingsStore.getState().effectiveShortcuts["repository.refresh"],
    ).toBe("F5");
    expect(
      useSettingsStore.getState().effectiveShortcuts["changes.stageSelected"],
    ).toBe("Space");
    expect(
      useSettingsStore.getState().shortcuts.bindings["future.customCommand"],
    ).toBe("Mod+Shift+Y");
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
          return makeState(
            useSettingsStore.getState().persisted,
            { revision: 5 },
            { bindings: { ...next.bindings } },
          );
        },
      }),
    );

    await useSettingsStore.getState().loadSettings();

    useSettingsStore
      .getState()
      .setCommandShortcut("repository.refresh", "Mod+K", {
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
    expect(useSettingsStore.getState().saveError).toContain(
      "Shortcuts write blocked",
    );

    useSettingsStore.getState().setTheme("light");
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().appearanceSaveStatus).toBe("saved");
    expect(useSettingsStore.getState().shortcutsSaveStatus).toBe("error");
    expect(useSettingsStore.getState().saveStatus).toBe("error");
    expect(useSettingsStore.getState().saveError).toContain(
      "Shortcuts write blocked",
    );

    failShortcuts = false;
    await useSettingsStore.getState().retrySave();
    expect(useSettingsStore.getState().shortcutsSaveStatus).toBe("saved");
    expect(useSettingsStore.getState().saveStatus).toBe("saved");
    expect(useSettingsStore.getState().saveError).toBeNull();
    expect(
      useSettingsStore.getState().persistedShortcuts.bindings[
        "repository.refresh"
      ],
    ).toBe("Mod+K");
    expect(
      useSettingsStore.getState().persistedShortcuts.bindings[
        "repository.quickSwitch"
      ],
    ).toBeNull();
  });

  it("coordinates concurrent saves across all 5 new sections with shared monotonic dispatchSeq and zero overwrites", async () => {
    const dispatched: Array<{ section: string; seq?: number }> = [];
    const baseAdapter = createMockAdapter();

    __setSettingsAdapterForTests({
      ...baseAdapter,
      getAppSettings: async () => {
        const res = await baseAdapter.getAppSettings();
        return { ...res, lastClientSeq: 20 };
      },
      updateLanguageSettings: async (next, seq) => {
        dispatched.push({ section: "language", seq });
        return baseAdapter.updateLanguageSettings!(next, seq);
      },
      updateGeneralSettings: async (next, seq) => {
        dispatched.push({ section: "general", seq });
        return baseAdapter.updateGeneralSettings!(next, seq);
      },
      updateGitSettings: async (next, seq) => {
        dispatched.push({ section: "git", seq });
        return baseAdapter.updateGitSettings!(next, seq);
      },
      updateDiffSettings: async (next, seq) => {
        dispatched.push({ section: "diff", seq });
        return baseAdapter.updateDiffSettings!(next, seq);
      },
      updateUpdatesSettings: async (next, seq) => {
        dispatched.push({ section: "updates", seq });
        return baseAdapter.updateUpdatesSettings!(next, seq);
      },
    });

    await useSettingsStore.getState().loadSettings();

    // Debounced diff slider + immediate concurrent edits across language, general, git, updates
    useSettingsStore
      .getState()
      .updateDiff({ contextLines: 10 }, { debounceMs: 120 });
    useSettingsStore.getState().setLocale("zh-CN");
    useSettingsStore.getState().updateGeneral({ confirmBeforeDiscard: false });
    useSettingsStore
      .getState()
      .updateGit({ customGitPath: " /usr/local/bin/git " });
    useSettingsStore.getState().updateUpdates({
      autoCheck: false,
      channel: "prerelease",
      skippedVersion: "v1.4.0-rc.1",
    });

    // Live locale sync happened synchronously
    expect(getLocalePreference()).toBe("zh-CN");
    expect(getResolvedLocale()).toBe("zh-CN");

    await useSettingsStore.getState().flushPendingSave();

    // All 5 sections saved with strictly increasing sequence numbers starting at 21
    expect(dispatched.map((d) => d.seq)).toEqual([21, 22, 23, 24, 25]);
    const finalState = useSettingsStore.getState();
    expect(finalState.persistedLanguage).toEqual({ locale: "zh-CN" });
    expect(finalState.persistedGeneral).toEqual({ confirmBeforeDiscard: false });
    expect(finalState.persistedGit).toEqual({
      customGitPath: "/usr/local/bin/git",
    });
    expect(finalState.persistedDiff).toEqual({
      contextLines: 10,
      ignoreWhitespace: false,
      wordWrap: false,
    });
    expect(finalState.persistedUpdates).toEqual({
      autoCheck: false,
      channel: "prerelease",
      skippedVersion: "1.4.0-rc.1",
    });
    expect(finalState.saveStatus).toBe("saved");
  });

  it("never masks a new-section save error with another section's success and reverts locale cleanly on revert", async () => {
    let failLanguage = true;
    const baseAdapter = createMockAdapter();

    __setSettingsAdapterForTests({
      ...baseAdapter,
      updateLanguageSettings: async (next, seq) => {
        if (failLanguage) {
          throw { code: "io", message: "Language save failed" };
        }
        return baseAdapter.updateLanguageSettings!(next, seq);
      },
    });

    await useSettingsStore.getState().loadSettings();
    useSettingsStore.getState().setLocale("zh-CN");
    await useSettingsStore.getState().flushPendingSave();

    expect(useSettingsStore.getState().languageSaveStatus).toBe("error");
    expect(useSettingsStore.getState().saveStatus).toBe("error");
    expect(useSettingsStore.getState().saveError).toContain(
      "Language save failed",
    );

    // Succeeding a Diff update MUST NOT mask the Language error!
    useSettingsStore.getState().updateDiff({ wordWrap: true });
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().diffSaveStatus).toBe("saved");
    expect(useSettingsStore.getState().languageSaveStatus).toBe("error");
    expect(useSettingsStore.getState().saveStatus).toBe("error");
    expect(useSettingsStore.getState().saveError).toContain(
      "Language save failed",
    );

    // Reverting language restores both persisted locale and live i18n locale
    useSettingsStore.getState().revertLanguageToPersisted();
    expect(useSettingsStore.getState().language.locale).toBe("system");
    expect(getLocalePreference()).toBe("system");
    expect(useSettingsStore.getState().languageSaveStatus).toBe("idle");
    expect(useSettingsStore.getState().saveStatus).toBe("saved");

    // Re-try language after error clears
    useSettingsStore.getState().setLocale("zh-CN");
    await useSettingsStore.getState().flushPendingSave();
    expect(useSettingsStore.getState().languageSaveStatus).toBe("error");
    failLanguage = false;
    await useSettingsStore.getState().retrySave();
    expect(useSettingsStore.getState().languageSaveStatus).toBe("saved");
    expect(useSettingsStore.getState().persistedLanguage.locale).toBe("zh-CN");
  });

  it("enforces readOnly (future-version protection) across all new sections without mutating state or calling IPC", async () => {
    const updateLanguage = vi.fn();
    const resetLanguage = vi.fn();
    const updateGeneral = vi.fn();
    const resetGeneral = vi.fn();
    const updateGit = vi.fn();
    const resetGit = vi.fn();
    const updateDiff = vi.fn();
    const resetDiff = vi.fn();
    const updateUpdates = vi.fn();
    const resetUpdates = vi.fn();

    __setSettingsAdapterForTests(
      createMockAdapter({
        getAppSettings: async () =>
          makeState(
            {},
            {
              canSave: false,
              saveDisabledReason: "Settings file version 99 is newer.",
            },
            undefined,
            {
              language: { locale: "en" },
              general: { confirmBeforeDiscard: true },
              git: { customGitPath: "/opt/git" },
              diff: { contextLines: 5, ignoreWhitespace: false, wordWrap: false },
              updates: {
                autoCheck: true,
                channel: "stable",
                skippedVersion: null,
              },
            },
          ),
        updateLanguageSettings: updateLanguage,
        resetLanguageSettings: resetLanguage,
        updateGeneralSettings: updateGeneral,
        resetGeneralSettings: resetGeneral,
        updateGitSettings: updateGit,
        resetGitSettings: resetGit,
        updateDiffSettings: updateDiff,
        resetDiffSettings: resetDiff,
        updateUpdatesSettings: updateUpdates,
        resetUpdatesSettings: resetUpdates,
      }),
    );

    await useSettingsStore.getState().loadSettings();
    expect(getLocalePreference()).toBe("en");

    // Attempt mutations and resets across every new section
    useSettingsStore.getState().setLocale("zh-CN");
    await useSettingsStore.getState().resetLanguage();
    useSettingsStore.getState().updateGeneral({ confirmBeforeDiscard: false });
    await useSettingsStore.getState().resetGeneral();
    useSettingsStore.getState().updateGit({ customGitPath: "/bin/git" });
    await useSettingsStore.getState().resetGit();
    useSettingsStore.getState().updateDiff({ contextLines: 12, wordWrap: true });
    await useSettingsStore.getState().resetDiff();
    useSettingsStore.getState().updateUpdates({ channel: "prerelease" });
    await useSettingsStore.getState().resetUpdates();

    // State stayed strictly unchanged and zero write IPCs were invoked
    const state = useSettingsStore.getState();
    expect(state.language.locale).toBe("en");
    expect(getLocalePreference()).toBe("en");
    expect(state.general.confirmBeforeDiscard).toBe(true);
    expect(state.git.customGitPath).toBe("/opt/git");
    expect(state.diff.contextLines).toBe(5);
    expect(state.diff.wordWrap).toBe(false);
    expect(state.updates.channel).toBe("stable");
    expect(state.saveStatus).toBe("error");
    expect(state.saveError).toContain("version 99");

    expect(updateLanguage).not.toHaveBeenCalled();
    expect(resetLanguage).not.toHaveBeenCalled();
    expect(updateGeneral).not.toHaveBeenCalled();
    expect(resetGeneral).not.toHaveBeenCalled();
    expect(updateGit).not.toHaveBeenCalled();
    expect(resetGit).not.toHaveBeenCalled();
    expect(updateDiff).not.toHaveBeenCalled();
    expect(resetDiff).not.toHaveBeenCalled();
    expect(updateUpdates).not.toHaveBeenCalled();
    expect(resetUpdates).not.toHaveBeenCalled();
  });

  it("resets each new section independently without disturbing other sections", async () => {
    await useSettingsStore.getState().loadSettings();

    useSettingsStore.getState().setLocale("zh-CN");
    useSettingsStore.getState().updateGeneral({ confirmBeforeDiscard: false });
    useSettingsStore.getState().updateGit({ customGitPath: "/opt/git" });
    useSettingsStore.getState().updateDiff({
      contextLines: 12,
      ignoreWhitespace: true,
      wordWrap: true,
    });
    useSettingsStore.getState().updateUpdates({
      autoCheck: false,
      channel: "prerelease",
      skippedVersion: "2.0.0",
    });
    await useSettingsStore.getState().flushPendingSave();

    // Reset Diff only -> all others stay customized
    await useSettingsStore.getState().resetDiff();
    expect(useSettingsStore.getState().diff).toEqual(defaultDiffSettings());
    expect(useSettingsStore.getState().language.locale).toBe("zh-CN");
    expect(useSettingsStore.getState().general.confirmBeforeDiscard).toBe(false);
    expect(useSettingsStore.getState().git.customGitPath).toBe("/opt/git");
    expect(useSettingsStore.getState().updates.channel).toBe("prerelease");

    // Reset Language -> i18n immediately returns to "system", others stay customized
    await useSettingsStore.getState().resetLanguage();
    expect(useSettingsStore.getState().language).toEqual(
      defaultLanguageSettings(),
    );
    expect(getLocalePreference()).toBe("system");
    expect(useSettingsStore.getState().git.customGitPath).toBe("/opt/git");

    // Reset General, Git, Updates individually
    await useSettingsStore.getState().resetGeneral();
    expect(useSettingsStore.getState().general).toEqual(
      defaultGeneralSettings(),
    );
    expect(useSettingsStore.getState().git.customGitPath).toBe("/opt/git");

    await useSettingsStore.getState().resetGit();
    expect(useSettingsStore.getState().git).toEqual(defaultGitSettings());
    expect(useSettingsStore.getState().updates.skippedVersion).toBe("2.0.0");

    await useSettingsStore.getState().resetUpdates();
    expect(useSettingsStore.getState().updates).toEqual(
      defaultUpdateSettings(),
    );
  });

  it("manages ephemeral autoCheckUpdatesOnOpen via openUpdatesAndCheck, consumeAutoCheckUpdatesOnOpen, and closeSettings without persisting", async () => {
    const updateUpdates = vi.fn();
    __setSettingsAdapterForTests(
      createMockAdapter({
        updateUpdatesSettings: updateUpdates,
      }),
    );

    await useSettingsStore.getState().loadSettings();

    // Default state is false, and ordinary openSettings("updates") leaves it false
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(false);
    expect(useSettingsStore.getState().consumeAutoCheckUpdatesOnOpen()).toBe(false);

    useSettingsStore.getState().openSettings("updates");
    expect(useSettingsStore.getState().settingsOpen).toBe(true);
    expect(useSettingsStore.getState().activeCategory).toBe("updates");
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(false);

    // openUpdatesAndCheck opens Settings -> updates and arms the one-shot trigger
    useSettingsStore.getState().closeSettings();
    useSettingsStore.getState().openUpdatesAndCheck();
    expect(useSettingsStore.getState().settingsOpen).toBe(true);
    expect(useSettingsStore.getState().activeCategory).toBe("updates");
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(true);

    // consumeAutoCheckUpdatesOnOpen returns true once and resets to false
    expect(useSettingsStore.getState().consumeAutoCheckUpdatesOnOpen()).toBe(true);
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(false);
    expect(useSettingsStore.getState().consumeAutoCheckUpdatesOnOpen()).toBe(false);

    // closeSettings clears an unconsumed trigger
    useSettingsStore.getState().openUpdatesAndCheck();
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(true);
    useSettingsStore.getState().closeSettings();
    expect(useSettingsStore.getState().settingsOpen).toBe(false);
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(false);
    expect(useSettingsStore.getState().consumeAutoCheckUpdatesOnOpen()).toBe(false);

    // Ephemeral UI flag must never trigger persistence IPC or pollute UpdateSettings
    await useSettingsStore.getState().flushPendingSave();
    expect(updateUpdates).not.toHaveBeenCalled();
    expect("autoCheckUpdatesOnOpen" in useSettingsStore.getState().updates).toBe(false);
    expect("autoCheckUpdatesOnOpen" in useSettingsStore.getState().persistedUpdates).toBe(false);
  });
});
