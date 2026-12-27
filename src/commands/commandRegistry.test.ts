import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetRuntimeSurfacesForTests,
  acquireShortcutRecorderLock,
  detectAllBindingConflicts,
  isShortcutRecorderActive,
  trapCommandDialogTab,
  updateRepoRuntimeSurface,
} from "./commandContext";
import { COMMAND_DEFINITIONS } from "./commandDefinitions";
import {
  resolveKeydownCommand,
  type DispatchEnvironment,
} from "./commandDispatcher";
import {
  __resetCommandRegistryForTests,
  captureCommandSnapshot,
  evaluateCommandAvailability,
  executeCommand,
  getActiveCommandHandler,
  getRegisteredHandlerCount,
  registerCommandHandler,
} from "./commandRegistry";
import { computeEffectiveShortcuts, defaultShortcutSettings } from "@/lib/settingsModel";
import type { KeyboardEventLike } from "@/lib/shortcutParser";
import { useUiStore } from "@/stores/uiStore";
import { createRepoWorkspace } from "@/lib/workspaceModel";
import type { OpenedRepo } from "@/lib/types";

function makeRepo(repoId: string, rootPath: string): OpenedRepo {
  return {
    repoId,
    info: {
      rootPath,
      workdir: rootPath,
      gitDir: `${rootPath}/.git`,
      commonDir: `${rootPath}/.git`,
      name: repoId,
      isBare: false,
      isDetached: false,
      headBranch: "main",
      headOid: "1111111111111111111111111111111111111111",
      state: "clean",
    },
    refs: [],
  };
}

function makeEnv(overrides: Partial<DispatchEnvironment> = {}): DispatchEnvironment {
  return {
    activeRepoId: "repo-1",
    openRepoCount: 2,
    activeView: "changes",
    hasConflictEditor: false,
    hasFileHistory: false,
    fileHistoryTab: null,
    changesSection: "unstaged",
    diffEditable: false,
    diffSelectedLineCount: 0,
    settingsOpen: false,
    quickSwitcherOpen: false,
    commandPaletteOpen: false,
    shortcutRecorderActive: false,
    modalOrMenuOpen: false,
    editableTarget: false,
    nativeControlTarget: false,
    focusedSurface: "none",
    mac: false,
    ...overrides,
  };
}

function key(
  k: string,
  overrides: Partial<KeyboardEventLike> = {},
): KeyboardEventLike {
  return {
    key: k,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

describe("commandRegistry and contextual dispatcher", () => {
  beforeEach(() => {
    __resetCommandRegistryForTests();
    __resetRuntimeSurfacesForTests();
    useUiStore.setState({
      openRepos: [makeRepo("repo-1", "/tmp/r1"), makeRepo("repo-2", "/tmp/r2")],
      activeRepoId: "repo-1",
      workspaces: {
        "repo-1": { ...createRepoWorkspace(), activeView: "changes" },
        "repo-2": { ...createRepoWorkspace(), activeView: "graph" },
      },
      repoRuntime: {},
      repoErrors: {},
      commandLogOpen: false,
      lastError: null,
      quickSwitcherOpen: false,
      commandPaletteOpen: false,
      repoManagerOpen: false,
    });
  });

  afterEach(() => {
    __resetCommandRegistryForTests();
    __resetRuntimeSurfacesForTests();
  });

  it("ensures all command IDs are unique and default shortcuts have zero undeclared conflicts on all platforms", () => {
    const ids = COMMAND_DEFINITIONS.map((def) => def.id);
    expect(new Set(ids).size).toBe(ids.length);

    // Verify all 7 M3 Parts 8–10 settings/language/git/diagnostics/updates palette commands exist
    for (const id of [
      "app.openLanguageSettings",
      "app.languageSystem",
      "app.languageEnglish",
      "app.languageZhCn",
      "app.openGitSettings",
      "app.openDiagnostics",
      "app.checkForUpdates",
    ] as const) {
      const def = COMMAND_DEFINITIONS.find((item) => item.id === id);
      expect(def, `missing definition for ${id}`).toBeDefined();
      expect(def?.defaultShortcut).toBeNull();
      expect(def?.showInPalette).toBe(true);
      expect(def?.contexts).toEqual(["global"]);
    }

    const defaults = computeEffectiveShortcuts(defaultShortcutSettings());
    expect(detectAllBindingConflicts(COMMAND_DEFINITIONS, defaults, false).size).toBe(0);
    expect(detectAllBindingConflicts(COMMAND_DEFINITIONS, defaults, true).size).toBe(0);
  });

  it("handles React StrictMode double mount/unmount cleanly without duplicate or leaked handlers", () => {
    const fn1 = vi.fn();
    const fn2 = vi.fn();
    const unregister1 = registerCommandHandler("repository.refresh", {
      repoId: null,
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: fn1,
    });
    const unregister2 = registerCommandHandler("repository.refresh", {
      repoId: null,
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: fn2,
    });
    expect(getRegisteredHandlerCount("repository.refresh")).toBe(2);

    // Unmounting first mount preserves second mount
    unregister1();
    expect(getRegisteredHandlerCount("repository.refresh")).toBe(1);
    expect(getActiveCommandHandler("repository.refresh")).not.toBeNull();

    // Unmounting twice is idempotent
    unregister1();
    expect(getRegisteredHandlerCount("repository.refresh")).toBe(1);

    unregister2();
    expect(getRegisteredHandlerCount("repository.refresh")).toBe(0);
    expect(getActiveCommandHandler("repository.refresh")).toBeNull();
  });

  it("isolates active repository handlers and blocks suspended repositories", async () => {
    const repo1Run = vi.fn();
    const repo2Run = vi.fn();
    registerCommandHandler("changes.stageSelected", {
      repoId: "repo-1",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: repo1Run,
    });
    registerCommandHandler("changes.stageSelected", {
      repoId: "repo-2",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: repo2Run,
    });

    // Active repo is repo-1 -> only repo-1 handler resolves and runs
    const res1 = await executeCommand("changes.stageSelected");
    expect(res1.ok).toBe(true);
    expect(repo1Run).toHaveBeenCalledTimes(1);
    expect(repo2Run).not.toHaveBeenCalled();

    // Switch active repo to repo-2 -> repo-1 is suspended and cannot execute
    useUiStore.getState().setActiveRepoId("repo-2");
    const res2 = await executeCommand("changes.stageSelected");
    expect(res2.ok).toBe(true);
    expect(repo1Run).toHaveBeenCalledTimes(1);
    expect(repo2Run).toHaveBeenCalledTimes(1);

    // Switch to welcome (no repo) -> neither repo handler is reachable
    useUiStore.getState().setActiveRepoId(null);
    const avail = evaluateCommandAvailability("changes.stageSelected");
    expect(avail.enabled).toBe(false);
    expect(avail.reason).toBeTruthy();
  });

  it("M3 Part 6 regression: blocks conflict save, resolve, find, navigation, and refresh when Settings is open with body focus", () => {
    const saveFn = vi.fn();
    const resolveFn = vi.fn();
    const findFn = vi.fn();
    const nextFn = vi.fn();
    const prevFn = vi.fn();
    const refreshFn = vi.fn();

    for (const [id, fn] of [
      ["conflict.save", saveFn],
      ["conflict.saveAndResolve", resolveFn],
      ["conflict.find", findFn],
      ["conflict.next", nextFn],
      ["conflict.previous", prevFn],
      ["repository.refresh", refreshFn],
    ] as const) {
      registerCommandHandler(id, {
        repoId: "repo-1",
        getAvailability: () => ({ enabled: true, reason: null }),
        execute: fn,
      });
    }

    const effective = computeEffectiveShortcuts(defaultShortcutSettings());
    // Conflict editor is open behind Settings, user clicked non-interactive area so focus is on body.
    const settingsOverConflictEnv = makeEnv({
      hasConflictEditor: true,
      settingsOpen: true,
      modalOrMenuOpen: true,
      editableTarget: false,
      focusedSurface: "none",
    });

    for (const ev of [
      key("s", { ctrlKey: true }),
      key("S", { ctrlKey: true, shiftKey: true }),
      key("f", { ctrlKey: true }),
      key("F7"),
      key("F7", { shiftKey: true }),
      key("F5"),
    ]) {
      const res = resolveKeydownCommand(ev, settingsOverConflictEnv, effective);
      expect(res.commandId).toBeNull();
      expect(res.intercept).toBe(true);
      expect(res.blockedBy).toBe("modal");
    }

    // Even if user customized conflict.save to Alt+S, modal still blocks execution!
    const customEffective = computeEffectiveShortcuts({
      bindings: { "conflict.save": "Alt+S" },
    });
    const customRes = resolveKeydownCommand(
      key("s", { altKey: true }),
      settingsOverConflictEnv,
      customEffective,
    );
    expect(customRes.commandId).toBeNull();
    expect(customRes.blockedBy).toBe("modal");

    expect(saveFn).not.toHaveBeenCalled();
    expect(resolveFn).not.toHaveBeenCalled();
    expect(findFn).not.toHaveBeenCalled();
    expect(nextFn).not.toHaveBeenCalled();
    expect(prevFn).not.toHaveBeenCalled();
    expect(refreshFn).not.toHaveBeenCalled();
  });

  it("enforces recorder priority, input protection, and editable exceptions", () => {
    registerCommandHandler("repository.close", {
      repoId: null,
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: vi.fn(),
    });
    registerCommandHandler("changes.commit", {
      repoId: "repo-1",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: vi.fn(),
    });
    registerCommandHandler("conflict.save", {
      repoId: "repo-1",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: vi.fn(),
    });

    const effective = computeEffectiveShortcuts(defaultShortcutSettings());

    // Recorder active -> blocks Ctrl+W
    const release = acquireShortcutRecorderLock();
    expect(isShortcutRecorderActive()).toBe(true);
    const recorderRes = resolveKeydownCommand(
      key("w", { ctrlKey: true }),
      makeEnv({ shortcutRecorderActive: true }),
      effective,
    );
    expect(recorderRes.commandId).toBeNull();
    expect(recorderRes.blockedBy).toBe("recorder");
    release();
    expect(isShortcutRecorderActive()).toBe(false);

    // Commit Message allows Ctrl+Enter, blocks Ctrl+W
    expect(
      resolveKeydownCommand(
        key("Enter", { ctrlKey: true }),
        makeEnv({ editableTarget: true, focusedSurface: "commitMessage" }),
        effective,
      ).commandId,
    ).toBe("changes.commit");
    expect(
      resolveKeydownCommand(
        key("w", { ctrlKey: true }),
        makeEnv({ editableTarget: true, focusedSurface: "commitMessage" }),
        effective,
      ).commandId,
    ).toBeNull();

    // Generic input (not commitMessage) does NOT fire changes.commit on Ctrl+Enter
    expect(
      resolveKeydownCommand(
        key("Enter", { ctrlKey: true }),
        makeEnv({ editableTarget: true, focusedSurface: "editable" }),
        effective,
      ).commandId,
    ).toBeNull();

    // Conflict Editor allows Ctrl+S inside CodeMirror (.cm-editor)
    expect(
      resolveKeydownCommand(
        key("s", { ctrlKey: true }),
        makeEnv({
          hasConflictEditor: true,
          editableTarget: true,
          focusedSurface: "conflictEditor",
        }),
        effective,
      ).commandId,
    ).toBe("conflict.save");
  });

  it("prevents high-priority blocked contexts from falling back to lower-priority same-key commands", () => {
    const busyConflictSave = vi.fn();
    const globalSameKey = vi.fn();
    registerCommandHandler("conflict.save", {
      repoId: "repo-1",
      getAvailability: () => ({ enabled: false, reason: "Save in progress" }),
      execute: busyConflictSave,
    });
    registerCommandHandler("view.commandLog", {
      repoId: null,
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: globalSameKey,
    });

    // Both bound to Mod+S; conflictEditor (specificity 60) is active but busy -> must NOT fall back to global (specificity 10)!
    const effective = computeEffectiveShortcuts({
      bindings: { "view.commandLog": "Mod+S" },
    });
    const res = resolveKeydownCommand(
      key("s", { ctrlKey: true }),
      makeEnv({ hasConflictEditor: true }),
      effective,
    );
    expect(res.commandId).toBeNull();
    expect(res.intercept).toBe(true);
    expect(res.blockedBy).toBe("unavailable");
  });

  it("blocks stale Command Palette snapshots when repo, conflict path, or diff patchId changes", async () => {
    const saveFn = vi.fn();
    const stageLinesFn = vi.fn();
    const blockedReasons: string[] = [];

    updateRepoRuntimeSurface("repo-1", {
      conflictPath: "src/a.ts",
      diffTargetKey: "worktreeUnstaged:src/b.ts",
      diffPatchId: "patch-v1",
      diffSelectedLineCount: 3,
      diffEditable: true,
    });

    registerCommandHandler("conflict.save", {
      repoId: "repo-1",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: saveFn,
    });
    registerCommandHandler("diff.stageSelectedLines", {
      repoId: "repo-1",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: stageLinesFn,
    });

    const snapshot = captureCommandSnapshot(null);

    // 1. Diff patchId changes before command executes -> blocked!
    updateRepoRuntimeSurface("repo-1", { diffPatchId: "patch-v2" });
    const diffRes = await executeCommand("diff.stageSelectedLines", {
      snapshot,
      fromPalette: true,
      onBlocked: (reason) => blockedReasons.push(reason),
    });
    expect(diffRes.ok).toBe(false);
    expect(stageLinesFn).not.toHaveBeenCalled();

    // 2. Active repo switches from repo-1 to repo-2 -> conflict.save blocked!
    useUiStore.getState().setActiveRepoId("repo-2");
    const repoRes = await executeCommand("conflict.save", {
      snapshot,
      fromPalette: true,
      onBlocked: (reason) => blockedReasons.push(reason),
    });
    expect(repoRes.ok).toBe(false);
    expect(saveFn).not.toHaveBeenCalled();
    expect(blockedReasons.length).toBe(2);
    expect(blockedReasons[1]).toMatch(/repository changed/i);
  });

  it("catches synchronous and async execution errors cleanly", async () => {
    const errors: unknown[] = [];
    registerCommandHandler("repository.refresh", {
      repoId: null,
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: async () => {
        throw new Error("Simulated Git error");
      },
    });
    const result = await executeCommand("repository.refresh", {
      onError: (err) => errors.push(err),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("Simulated Git error");
    expect(errors).toHaveLength(1);
  });
});

it("wraps Shift+Tab inside the recorder when WebKit reports only code Tab", () => {
  const first = { focus: vi.fn() };
  const last = { focus: vi.fn() };
  const dialog = { querySelectorAll: () => [first, last] } as unknown as HTMLElement;
  const preventDefault = vi.fn();
  vi.stubGlobal("document", { activeElement: first });
  try {
    trapCommandDialogTab({
      key: "Unidentified", code: "Tab", shiftKey: true, preventDefault,
    } as unknown as KeyboardEvent, dialog);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(last.focus).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
