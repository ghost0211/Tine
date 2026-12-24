import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetRuntimeSurfacesForTests,
  updateRepoRuntimeSurface,
} from "./commandContext";
import {
  resolveKeydownCommand,
  type DispatchEnvironment,
} from "./commandDispatcher";
import {
  __resetCommandRegistryForTests,
  captureCommandSnapshot,
  evaluateCommandAvailability,
  executeCommand,
  registerCommandHandler,
} from "./commandRegistry";
import { computeEffectiveShortcuts, defaultShortcutSettings } from "@/lib/settingsModel";
import type { KeyboardEventLike } from "@/lib/shortcutParser";
import type { OpenedRepo } from "@/lib/types";
import { createRepoWorkspace } from "@/lib/workspaceModel";
import { useUiStore } from "@/stores/uiStore";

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
      headOid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      state: "clean",
    },
    refs: [],
  };
}

function makeEnv(overrides: Partial<DispatchEnvironment> = {}): DispatchEnvironment {
  return {
    activeRepoId: "repo-a",
    openRepoCount: 2,
    activeView: "changes",
    hasConflictEditor: false,
    hasFileHistory: false,
    fileHistoryTab: null,
    changesSection: "unstaged",
    diffEditable: true,
    diffSelectedLineCount: 0,
    settingsOpen: false,
    quickSwitcherOpen: false,
    commandPaletteOpen: false,
    shortcutRecorderActive: false,
    modalOrMenuOpen: false,
    editableTarget: false,
    nativeControlTarget: false,
    focusedSurface: "changesFileList",
    mac: false,
    ...overrides,
  };
}

function ev(key: string, overrides: Partial<KeyboardEventLike> = {}): KeyboardEventLike {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

describe("Git workflow keyboard regression guards", () => {
  beforeEach(() => {
    __resetCommandRegistryForTests();
    __resetRuntimeSurfacesForTests();
    useUiStore.setState({
      openRepos: [makeRepo("repo-a", "/tmp/a"), makeRepo("repo-b", "/tmp/b")],
      activeRepoId: "repo-a",
      workspaces: {
        "repo-a": { ...createRepoWorkspace(), activeView: "changes" },
        "repo-b": { ...createRepoWorkspace(), activeView: "changes" },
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

  it("stages on Space once, ignores repeated Space, and distinguishes Staged vs Unstaged & Diff focus", async () => {
    const stageFn = vi.fn();
    const unstageFn = vi.fn();
    registerCommandHandler("changes.stageSelected", {
      repoId: "repo-a",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: stageFn,
    });
    registerCommandHandler("changes.unstageSelected", {
      repoId: "repo-a",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: unstageFn,
    });

    const effective = computeEffectiveShortcuts(defaultShortcutSettings());

    // Unstaged section -> stageSelected
    const firstPress = resolveKeydownCommand(
      ev(" ", { code: "Space" }),
      makeEnv({ changesSection: "unstaged" }),
      effective,
    );
    expect(firstPress.commandId).toBe("changes.stageSelected");
    await executeCommand(firstPress.commandId!);
    expect(stageFn).toHaveBeenCalledTimes(1);

    // Key-repeat while holding Space -> blocked (no oscillating stage/unstage!)
    const heldPress = resolveKeydownCommand(
      ev(" ", { code: "Space", repeat: true }),
      makeEnv({ changesSection: "unstaged" }),
      effective,
    );
    expect(heldPress.commandId).toBeNull();
    expect(heldPress.intercept).toBe(true);

    // Partial-staged file selected in Staged section -> unstageSelected
    const stagedPress = resolveKeydownCommand(
      ev(" ", { code: "Space" }),
      makeEnv({ changesSection: "staged" }),
      effective,
    );
    expect(stagedPress.commandId).toBe("changes.unstageSelected");

    // Focus inside DiffViewer -> Space does NOT trigger whole-file stage!
    const diffPress = resolveKeydownCommand(
      ev(" ", { code: "Space" }),
      makeEnv({ changesSection: "unstaged", focusedSurface: "diffViewer" }),
      effective,
    );
    expect(diffPress.commandId).toBeNull();

    // Focus on native button/checkbox -> Space passes through to native control!
    const nativeBtnPress = resolveKeydownCommand(
      ev(" ", { code: "Space" }),
      makeEnv({
        changesSection: "unstaged",
        nativeControlTarget: true,
        focusedSurface: "nativeControl",
      }),
      effective,
    );
    expect(nativeBtnPress.commandId).toBeNull();
    expect(nativeBtnPress.intercept).toBe(false);
    expect(nativeBtnPress.blockedBy).toBe("nativeControl");
  });

  it("does not stage the last selected file after focus leaves the file list", () => {
    registerCommandHandler("changes.stageSelected", {
      repoId: "repo-a",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: vi.fn(),
    });
    const effective = computeEffectiveShortcuts(defaultShortcutSettings());
    for (const repeat of [false, true]) {
      const result = resolveKeydownCommand(
        ev(" ", { code: "Space", repeat }),
        makeEnv({ focusedSurface: "none" }),
        effective,
      );
      expect(result.commandId).toBeNull();
      expect(result.intercept).toBe(false);
    }
  });

  it("rejects changed patches, equal-size replacement selections and refreshed status", async () => {
    const execute = vi.fn();
    const actions = ["changes.stageSelected", "diff.stageSelectedLines", "changes.stageAll", "changes.commit"] as const;
    for (const action of actions) {
      registerCommandHandler(action, {
        repoId: "repo-a",
        getAvailability: () => ({ enabled: true, reason: null }),
        execute,
      });
    }
    updateRepoRuntimeSurface("repo-a", {
      diffTargetKey: "draft", diffPatchId: "v1", diffSelectedLineCount: 1, diffSelection: {},
    });
    const snapshot = captureCommandSnapshot();
    const options = { fromPalette: true, snapshot };
    expect((await executeCommand("diff.stageSelectedLines", options)).ok).toBe(true);
    updateRepoRuntimeSurface("repo-a", { diffSelection: {} });
    expect((await executeCommand("diff.stageSelectedLines", options)).ok).toBe(false);
    updateRepoRuntimeSurface("repo-a", { diffPatchId: "v2" });
    expect((await executeCommand("changes.stageSelected", options)).ok).toBe(false);
    for (const action of actions) {
      const stale = { ...captureCommandSnapshot(), statusStillCurrent: () => false };
      expect((await executeCommand(action, { ...options, snapshot: stale })).ok).toBe(false);
    }
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("never selects a global command by registration order on a binding collision", () => {
    for (const id of ["app.openSettings", "view.commandLog"] as const) {
      registerCommandHandler(id, {
        repoId: null,
        getAvailability: () => ({ enabled: true, reason: null }),
        execute: vi.fn(),
      });
    }
    const bindings = computeEffectiveShortcuts({
      bindings: { "app.openSettings": "Mod+J", "view.commandLog": "Ctrl+J" },
    });
    const result = resolveKeydownCommand(ev("j", { ctrlKey: true }), makeEnv(), bindings);
    expect(result.blockedBy).toBe("unavailable");
    expect(result.commandId).toBeNull();
  });

  it("commits once on Ctrl+Enter and prevents duplicate commit on key repeat", () => {
    registerCommandHandler("changes.commit", {
      repoId: "repo-a",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: vi.fn(),
    });
    const effective = computeEffectiveShortcuts(defaultShortcutSettings());
    const env = makeEnv({
      editableTarget: true,
      focusedSurface: "commitMessage",
    });

    expect(
      resolveKeydownCommand(ev("Enter", { ctrlKey: true }), env, effective).commandId,
    ).toBe("changes.commit");
    expect(
      resolveKeydownCommand(
        ev("Enter", { ctrlKey: true, repeat: true }),
        env,
        effective,
      ).commandId,
    ).toBeNull();
  });

  it("invalidates old shortcuts immediately after rebinding and prevents WebView Ctrl+R reload", () => {
    registerCommandHandler("repository.refresh", {
      repoId: null,
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: vi.fn(),
    });

    const rebound = computeEffectiveShortcuts({
      bindings: { "repository.refresh": "Mod+R" },
    });

    // Old binding F5 no longer matches
    expect(resolveKeydownCommand(ev("F5"), makeEnv(), rebound).commandId).toBeNull();

    expect(resolveKeydownCommand(ev("F5"), makeEnv(), rebound).intercept).toBe(true);
    const input = makeEnv({ focusedSurface: "editable", editableTarget: true });
    const blocked = resolveKeydownCommand(ev("r", { ctrlKey: true }), input, rebound);
    expect(blocked.commandId).toBeNull();
    expect(blocked.intercept).toBe(true);

    // New binding Ctrl+R matches and intercepts so WebView does not full-reload
    const res = resolveKeydownCommand(
      ev("r", { code: "KeyR", ctrlKey: true }),
      makeEnv(),
      rebound,
    );
    expect(res.commandId).toBe("repository.refresh");
    expect(res.intercept).toBe(true);
  });

  it("keeps read-only historical diff line staging unavailable and isolates suspended repositories", async () => {
    const repoACommit = vi.fn();
    registerCommandHandler("changes.commit", {
      repoId: "repo-a",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: repoACommit,
    });
    registerCommandHandler("diff.stageSelectedLines", {
      repoId: "repo-a",
      getAvailability: () => ({
        enabled: false,
        reason: "Historical diffs are read-only.",
      }),
      execute: vi.fn(),
    });

    const histAvail = evaluateCommandAvailability("diff.stageSelectedLines");
    expect(histAvail.enabled).toBe(false);
    expect(histAvail.reason).toContain("read-only");

    // Suspend repo-a by activating repo-b
    useUiStore.getState().setActiveRepoId("repo-b");
    const effective = computeEffectiveShortcuts(defaultShortcutSettings());
    const res = resolveKeydownCommand(
      ev("Enter", { ctrlKey: true }),
      makeEnv({
        activeRepoId: "repo-b",
        editableTarget: true,
        focusedSurface: "commitMessage",
      }),
      effective,
    );
    expect(res.commandId).toBeNull();
    expect(repoACommit).not.toHaveBeenCalled();

    // Command Palette open also blocks background writes
    updateRepoRuntimeSurface("repo-a", { conflictPath: "conflict.txt" });
    registerCommandHandler("conflict.save", {
      repoId: "repo-a",
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: vi.fn(),
    });
    const paletteRes = resolveKeydownCommand(
      ev("s", { ctrlKey: true }),
      makeEnv({
        activeRepoId: "repo-a",
        hasConflictEditor: true,
        commandPaletteOpen: true,
      }),
      effective,
    );
    expect(paletteRes.commandId).toBeNull();
    expect(paletteRes.intercept).toBe(true);
    expect(paletteRes.blockedBy).toBe("palette");
  });
});
