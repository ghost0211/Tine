import { beforeEach, describe, expect, it } from "vitest";
import type { PersistedHistoryWorkspace } from "@/lib/types";
import {
  createHistoryWorkspace,
  restoreHistoryWorkspace,
  serializeHistoryWorkspace,
} from "./historyModel";
import { useHistoryStore } from "./historyStore";

const source = {
  repoId: "repo-a",
  view: "graph" as const,
  selectedCommitOid: "a".repeat(40),
  selectedFile: "src/a.ts",
  diffViewMode: "split" as const,
};

function makeWorkspace(repoId = "repo-a") {
  return createHistoryWorkspace({
    repoId,
    source: { ...source, repoId },
    displayPath: "src/a.ts",
    historyPath: "src/a.ts",
    start: { kind: "commit", oid: "b".repeat(40) },
    fromHead: false,
    worktreeDirty: false,
    renameNotice: null,
    initialTab: "blame",
    initialBlameTarget: {
      mode: "commit",
      oid: "b".repeat(40),
      path: "src/a.ts",
    },
  });
}

beforeEach(() => {
  useHistoryStore.getState().clear();
});

describe("history workspace persistence snapshots", () => {
  it("serializes lightweight navigation and restores it with fresh runtime identity", () => {
    const workspace = {
      ...makeWorkspace(),
      sessionId: "session-old",
      selectedEntryOid: "b".repeat(40),
      selectedEntryPath: "src/a.ts",
      historyScrollTop: 240,
      activeTab: "blame" as const,
      blameOptions: {
        ignoreWhitespace: true,
        detectMoved: true,
        detectCopied: false,
      },
      blameSelectedLine: 7,
      blameScrollTop: 90,
      changesForceLarge: true,
      fileForceLarge: true,
      blameForceLarge: true,
      blameNotice: "transient",
      blameLineScrollRequest: { line: 7, seq: 9 },
      changesOverride: {
        oid: "c".repeat(40),
        path: "src/a.ts",
        oldPath: null,
        parentIndex: null,
      },
      blameTrail: [
        {
          target: { mode: "worktree" as const, path: "src/a.ts" },
          selectedLine: 3,
          scrollTop: 12,
          label: "Working tree",
        },
        {
          target: {
            mode: "commit" as const,
            oid: "d".repeat(40),
            path: "src/a.ts",
          },
          selectedLine: 4,
          scrollTop: 22,
          label: "Blame at ddddddd",
        },
      ],
    };
    const persisted = serializeHistoryWorkspace(workspace);
    expect(persisted.startOid).toBe("b".repeat(40));
    expect(persisted.displayPath).toBe("src/a.ts");
    expect(persisted.historyScrollTop).toBe(240);
    expect(persisted.blameTrail).toHaveLength(2);
    expect("sessionId" in persisted).toBe(false);
    expect("changesForceLarge" in persisted).toBe(false);
    expect("changesOverride" in persisted).toBe(false);
    expect("blameNotice" in persisted).toBe(false);

    const restored = restoreHistoryWorkspace(persisted, "repo-new");
    expect(restored).not.toBeNull();
    expect(restored!.id).not.toBe(workspace.id);
    expect(restored!.repoId).toBe("repo-new");
    expect(restored!.source.repoId).toBe("repo-new");
    expect(restored!.sessionId).toBeNull();
    expect(restored!.selectedEntryOid).toBe("b".repeat(40));
    expect(restored!.activeTab).toBe("blame");
    expect(restored!.historyScrollTop).toBe(240);
    expect(restored!.blameTarget).toEqual({
      mode: "commit",
      oid: "b".repeat(40),
      path: "src/a.ts",
    });
    expect(restored!.blameOptions).toEqual({
      ignoreWhitespace: true,
      detectMoved: true,
      detectCopied: false,
    });
    expect(restored!.blameTrail).toHaveLength(2);
    expect(restored!.blameTrail[0].target).toEqual({
      mode: "worktree",
      path: "src/a.ts",
    });
    expect(restored!.changesForceLarge).toBe(false);
    expect(restored!.fileForceLarge).toBe(false);
    expect(restored!.blameForceLarge).toBe(false);
    expect(restored!.blameNotice).toBeNull();
    expect(restored!.blameLineScrollRequest).toBeNull();
    expect(restored!.changesOverride).toBeNull();
  });

  it("degrades invalid history snapshots safely", () => {
    expect(restoreHistoryWorkspace(null, "repo-a")).toBeNull();
    expect(
      restoreHistoryWorkspace({ displayPath: "a", startKind: "head" }, "repo-a"),
    ).toBeNull();
    const raw: PersistedHistoryWorkspace = {
      displayPath: "a.ts",
      historyPath: "a.ts",
      startKind: "commit",
      startOid: "not-an-oid",
    };
    expect(restoreHistoryWorkspace(raw, "repo-a")).toBeNull();
    const partiallyInvalid: PersistedHistoryWorkspace = {
      displayPath: "a.ts",
      historyPath: "a.ts",
      startKind: "head",
      startOid: "a".repeat(40),
      sourceView: "bogus" as never,
      activeTab: "bogus" as never,
      blameTargetMode: "commit",
      blameTargetOid: "broken",
      blameTrail: [
        { targetMode: "commit", targetOid: "bad", targetPath: "a.ts" },
        {
          targetMode: "worktree",
          targetPath: "a.ts",
          selectedLine: 2,
          scrollTop: 3,
          label: "Working tree",
        },
      ],
      historyScrollTop: -5,
    };
    const restored = restoreHistoryWorkspace(partiallyInvalid, "repo-a")!;
    expect(restored.source.view).toBe("graph");
    expect(restored.activeTab).toBe("changes");
    expect(restored.blameTarget).toBeNull();
    expect(restored.blameTrail).toHaveLength(1);
    expect(restored.historyScrollTop).toBe(0);
  });
});

describe("per-repository history workspaces", () => {
  it("keeps File History and Blame workspaces independent across repo switches", () => {
    const store = useHistoryStore.getState();
    const wsA = store.open(
      createHistoryWorkspaceInput("repo-a", "src/a.ts"),
    );
    useHistoryStore.getState().setActiveTab("repo-a", wsA.id, "blame");
    useHistoryStore.getState().setHistoryScrollTop("repo-a", wsA.id, 320);
    const wsB = useHistoryStore.getState().open(
      createHistoryWorkspaceInput("repo-b", "src/b.ts"),
    );
    useHistoryStore.getState().setActiveTab("repo-b", wsB.id, "file");
    useHistoryStore.getState().patch("repo-b", wsB.id, {
      blameOptions: {
        ignoreWhitespace: true,
        detectMoved: false,
        detectCopied: false,
      },
    });

    // Switching active repo loads the saved workspace rather than clearing it.
    useHistoryStore.getState().setActiveRepo("repo-a");
    expect(useHistoryStore.getState().workspace?.id).toBe(wsA.id);
    expect(useHistoryStore.getState().workspace?.activeTab).toBe("blame");
    expect(useHistoryStore.getState().workspace?.historyScrollTop).toBe(320);
    useHistoryStore.getState().setActiveRepo("repo-b");
    expect(useHistoryStore.getState().workspace?.id).toBe(wsB.id);
    expect(useHistoryStore.getState().workspace?.activeTab).toBe("file");
    expect(
      useHistoryStore.getState().workspace?.blameOptions.ignoreWhitespace,
    ).toBe(true);
    useHistoryStore.getState().setActiveRepo("repo-a");
    expect(
      useHistoryStore.getState().workspace?.blameOptions.ignoreWhitespace,
    ).toBe(false);
  });

  it("detaches dead pagination sessions without discarding navigation snapshots", () => {
    const ws = useHistoryStore.getState().open(
      createHistoryWorkspaceInput("repo-a", "src/a.ts"),
    );
    useHistoryStore.getState().patch("repo-a", ws.id, {
      sessionId: "session-a",
      historyScrollTop: 100,
      changesForceLarge: true,
      blameForceLarge: true,
    });
    useHistoryStore.getState().detachSessionsForRepo("repo-a");
    const snapshot = useHistoryStore.getState().snapshotForRepo("repo-a");
    expect(snapshot?.workspace?.sessionId).toBeNull();
    expect(snapshot?.workspace?.historyScrollTop).toBe(100);
    expect(snapshot?.workspace?.changesForceLarge).toBe(false);
    expect(snapshot?.workspace?.blameForceLarge).toBe(false);
  });

  it("ignores delayed history updates after a repository is closed", () => {
    const ws = useHistoryStore.getState().open(
      createHistoryWorkspaceInput("repo-a", "src/a.ts"),
    );
    useHistoryStore.getState().resetForRepo("repo-a");
    useHistoryStore.getState().patch("repo-a", ws.id, {
      activeTab: "blame",
      selectedEntryOid: "e".repeat(40),
    });
    useHistoryStore.getState().setSessionId("repo-a", ws.id, "late-session");
    expect(useHistoryStore.getState().workspace).toBeNull();
    expect(useHistoryStore.getState().snapshotForRepo("repo-a")).toBeUndefined();
    expect(useHistoryStore.getState().entries).toEqual({});
  });
});

function createHistoryWorkspaceInput(repoId: string, path: string) {
  return {
    repoId,
    source: {
      repoId,
      view: "graph" as const,
      selectedCommitOid: null,
      selectedFile: path,
      diffViewMode: "unified" as const,
    },
    displayPath: path,
    historyPath: path,
    start: { kind: "head" as const, oid: "a".repeat(40) },
    fromHead: true,
    worktreeDirty: false,
    renameNotice: null,
    initialTab: "changes" as const,
    initialBlameTarget: null,
  };
}
