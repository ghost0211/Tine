import { redo, undo } from "@codemirror/commands";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { MergeDocument } from "@/lib/types";
import {
  buildConflictModel,
  computeProgress,
  nextUnresolvedBlockId,
  prepareReplacementText,
  type BlockStatus,
} from "./conflictModel";
import {
  acceptAllSpec,
  acceptBlockSpec,
  blockStatuses,
  conflictHistoryExtension,
  conflictStateField,
  createInitialConflictState,
  hasCustomizedBlocks,
  isBlockManuallyEdited,
  resetBlockSpec,
  setBlockStatusSpec,
  trackedBlock,
  trackedBlocks,
} from "./conflictRanges";
import { history } from "@codemirror/commands";

function makeDoc(): MergeDocument {
  const resultText = [
    "head",
    "<<<<<<< Ours (stage 2)",
    "ours one",
    "=======",
    "theirs one",
    ">>>>>>> Theirs (stage 3)",
    "middle",
    "<<<<<<< Ours (stage 2)",
    "ours two",
    "=======",
    "theirs two",
    ">>>>>>> Theirs (stage 3)",
    "tail",
    "",
  ].join("\n");
  const file = {
    path: "f.txt",
    conflictKind: "bothModified",
    contentKind: "text",
    canTextMerge: true,
    editable: true,
    isBinary: false,
    isLarge: false,
    sizeLimit: 2 * 1024 * 1024,
    lineLimit: 50000,
    unsupportedReason: null,
    base: { present: true, oid: "a", mode: 0o100644, size: 1, executable: false },
    ours: { present: true, oid: "b", mode: 0o100644, size: 1, executable: false },
    theirs: { present: true, oid: "c", mode: 0o100644, size: 1, executable: false },
    worktree: {
      exists: true,
      kind: "file",
      isRegularFile: true,
      isSymlink: false,
      isDir: false,
      size: 100,
      executable: false,
      mode: 0o644,
      sha256: "abc",
    },
    snapshot: {
      repoIdentity: "repo",
      path: "f.txt",
      conflictKind: "bothModified",
      baseOid: "a",
      oursOid: "b",
      theirsOid: "c",
      baseMode: 0o100644,
      oursMode: 0o100644,
      theirsMode: 0o100644,
      worktreeExists: true,
      worktreeKind: "file",
      worktreeSha256: "abc",
      operationContext: "ctx",
      snapshotId: "snap",
    },
    sources: {
      operationKind: "merge",
      operationLabel: "Merge",
      interactive: false,
      progressCurrent: null,
      progressTotal: null,
      ours: { stage: 2, short: "Ours", title: "Ours · main", description: "current", present: true },
      theirs: { stage: 3, short: "Theirs", title: "Theirs · side", description: "incoming", present: true },
      note: "note",
    },
    markerSize: 7,
    worktreeEol: { style: "lf", lfCount: 13, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true },
    bom: false,
  } as MergeDocument["file"];
  return {
    file,
    base: { text: "base\n", lineCount: 1, bytes: 5, eol: { style: "lf", lfCount: 1, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true }, bom: false },
    ours: { text: "ours one\nmiddle\nours two\n", lineCount: 3, bytes: 22, eol: { style: "lf", lfCount: 3, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true }, bom: false },
    theirs: { text: "theirs one\nmiddle\ntheirs two\n", lineCount: 3, bytes: 26, eol: { style: "lf", lfCount: 3, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true }, bom: false },
    resultText,
    resultLineCount: 13,
    worktreeText: resultText,
    mapping: "worktree",
    blocks: [
      {
        id: "conflict-001-a",
        index: 0,
        baseRange: { start: 0, end: 1 },
        oursRange: { start: 0, end: 1 },
        theirsRange: { start: 0, end: 1 },
        baseText: "base one\n",
        oursText: "ours one\n",
        theirsText: "theirs one\n",
        resultRange: { start: 1, end: 6 },
        assumedResolved: false,
      },
      {
        id: "conflict-002-b",
        index: 1,
        baseRange: { start: 1, end: 2 },
        oursRange: { start: 2, end: 3 },
        theirsRange: { start: 2, end: 3 },
        baseText: "base two\n",
        oursText: "ours two\n",
        theirsText: "theirs two\n",
        resultRange: { start: 7, end: 12 },
        assumedResolved: false,
      },
    ],
    eol: { style: "lf", lfCount: 13, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true },
    bom: false,
    notices: [],
  };
}

function initial(doc = makeDoc()) {
  const model = buildConflictModel(doc);
  const state = EditorState.create({
    doc: doc.resultText,
    extensions: [
      history(),
      conflictStateField.init(() => createInitialConflictState(model)),
      conflictHistoryExtension,
    ],
  });
  return { doc, model, state };
}

function dispatch(
  state: EditorState,
  spec: TransactionSpec | null,
): EditorState {
  if (!spec) throw new Error("missing spec");
  return state.update(spec).state;
}

function runCommand(
  command: typeof undo,
  state: EditorState,
): { state: EditorState; ok: boolean } {
  let next = state;
  const ok = command({
    state,
    dispatch(tr: Transaction) {
      next = tr.state;
    },
  } as Parameters<typeof undo>[0]);
  return { state: next, ok };
}

function statusesOf(state: EditorState): Record<string, BlockStatus> {
  return blockStatuses(state);
}

describe("conflict document model", () => {
  it("computes progress, navigation and unmapped manual mapping", () => {
    const doc = makeDoc();
    const model = buildConflictModel(doc);
    expect(model.totalBlocks).toBe(2);
    expect(model.mappedBlockIds).toHaveLength(2);
    let progress = computeProgress(model, {});
    expect(progress).toMatchObject({ total: 2, resolved: 0, remaining: 2, allResolved: false });
    progress = computeProgress(model, { [model.blocks[0].id]: "resolved" });
    expect(progress).toMatchObject({ resolved: 1, remaining: 1, allResolved: false });
    expect(nextUnresolvedBlockId(doc, { [model.blocks[0].id]: "resolved" }, null, 1)).toBe(
      model.blocks[1].id,
    );
    expect(
      nextUnresolvedBlockId(
        doc,
        { [model.blocks[0].id]: "resolved", [model.blocks[1].id]: "resolved" },
        model.blocks[1].id,
        1,
      ),
    ).toBeNull();

    const partial = buildConflictModel({
      ...doc,
      blocks: doc.blocks.map((block, idx) =>
        idx === 0 ? { ...block, resultRange: null, assumedResolved: true } : block,
      ),
    });
    expect(computeProgress(partial, {})).toMatchObject({ resolved: 1, remaining: 1 });
    const manual = buildConflictModel({
      ...doc,
      mapping: "manual",
      blocks: doc.blocks.map((block) => ({
        ...block,
        resultRange: null,
        assumedResolved: false,
      })),
    });
    expect(manual.manualMapping).toBe(true);
    expect(computeProgress(manual, {})).toMatchObject({ manualMapping: true, remaining: 2, mapped: 0 });
  });

  it("handles replacement newline separation", () => {
    expect(prepareReplacementText("a", 5, 10)).toBe("a\n");
    expect(prepareReplacementText("a\n", 5, 10)).toBe("a\n");
    expect(prepareReplacementText("a", 10, 10)).toBe("a");
    expect(prepareReplacementText("", 5, 10)).toBe("");
  });
});

describe("CodeMirror conflict range tracking", () => {
  it("maps block ranges when lines are inserted or deleted before and between blocks", () => {
    const { model, state: s0 } = initial();
    const first = model.blocks[0];
    const second = model.blocks[1];
    const beforeFirst = trackedBlock(s0, first.id)!;
    const beforeSecond = trackedBlock(s0, second.id)!;
    // Insert two lines at the very beginning.
    const inserted = "// header\n// second header\n";
    const s1 = dispatch(s0, { changes: { from: 0, insert: inserted } });
    const firstAfter = trackedBlock(s1, first.id)!;
    const secondAfter = trackedBlock(s1, second.id)!;
    expect(firstAfter.from).toBe(beforeFirst.from + inserted.length);
    expect(secondAfter.from).toBe(beforeSecond.from + inserted.length);
    // Delete some text before the second block and insert inside its range area.
    const deleteLen = 5;
    const s2 = dispatch(s1, {
      changes: { from: 2, to: 2 + deleteLen, insert: "" },
    });
    const secondShift = trackedBlock(s2, second.id)!;
    expect(secondShift.from).toBe(secondAfter.from - deleteLen);
    // Accepting after arbitrary earlier edits still replaces the correct block.
    const accepted = dispatch(s2, acceptBlockSpec(s2, second, "theirs"));
    expect(accepted.doc.toString()).toContain("theirs two\n");
    expect(accepted.doc.toString()).toContain("tail\n");
    expect(accepted.doc.toString()).toContain("//er\n// second header\n");
    expect(accepted.doc.toString()).not.toContain("ours two");
    expect(trackedBlock(accepted, second.id)?.status).toBe("resolved");
    expect(trackedBlock(accepted, first.id)?.status).toBe("unresolved");
    expect(accepted.doc.toString()).toContain("<<<<<<< Ours (stage 2)");
  });

  it("tracks insertion inside a block and keeps surrounding blocks aligned", () => {
    const { model, state: s0 } = initial();
    const first = model.blocks[0];
    const second = model.blocks[1];
    const b0 = trackedBlock(s0, first.id)!;
    const inside = b0.from + "head\n<<<<<<< Ours (stage 2)\n".length;
    const s1 = dispatch(s0, { changes: { from: inside, insert: "extra line\n" } });
    const b1 = trackedBlock(s1, first.id)!;
    expect(b1.to - b1.from).toBe(b0.to - b0.from + "extra line\n".length);
    expect(isBlockManuallyEdited(s1, b1)).toBe(true);
    // Second block unaffected and still resolvable.
    const b2 = trackedBlock(s1, second.id)!;
    expect(b2.from).toBe(trackedBlock(s0, second.id)!.from + "extra line\n".length);
    const accepted = dispatch(s1, acceptBlockSpec(s1, second, "ours"));
    expect(accepted.doc.toString()).toContain("ours two\n");
  });

  it("accepts both orders and base and resets to initial block content", () => {
    const { model, state: s0 } = initial();
    const first = model.blocks[0];
    const acceptedBoth = dispatch(s0, acceptBlockSpec(s0, first, "bothOursTheirs"));
    expect(acceptedBoth.doc.toString()).toContain("ours one\ntheirs one\nmiddle");
    expect(blockStatuses(acceptedBoth)[first.id]).toBe("resolved");
    const reset = dispatch(acceptedBoth, resetBlockSpec(acceptedBoth, first));
    expect(reset.doc.toString()).toBe(s0.doc.toString());
    expect(blockStatuses(reset)[first.id]).toBe("unresolved");
    const bothReverse = dispatch(s0, acceptBlockSpec(s0, first, "bothTheirsOurs"));
    expect(bothReverse.doc.toString()).toContain("theirs one\nours one\nmiddle");
    const useBase = dispatch(s0, acceptBlockSpec(s0, first, "base"));
    expect(useBase.doc.toString()).toContain("head\nbase one\nmiddle");
    expect(blockStatuses(useBase)[first.id]).toBe("resolved");
  });

  it("synchronizes status and text across undo and redo", () => {
    const { model, state: s0 } = initial();
    const first = model.blocks[0];
    const accepted = dispatch(s0, acceptBlockSpec(s0, first, "ours"));
    expect(statusesOf(accepted)[first.id]).toBe("resolved");
    expect(accepted.doc.toString()).toContain("head\nours one\nmiddle");
    const undone = runCommand(undo, accepted);
    expect(undone.ok).toBe(true);
    expect(undone.state.doc.toString()).toBe(s0.doc.toString());
    expect(statusesOf(undone.state)[first.id]).toBe("unresolved");
    const redone = runCommand(redo, undone.state);
    expect(redone.ok).toBe(true);
    expect(redone.state.doc.toString()).toBe(accepted.doc.toString());
    expect(statusesOf(redone.state)[first.id]).toBe("resolved");

    // Marking a block resolved without changing text is also undoable.
    const marked = dispatch(s0, setBlockStatusSpec(first.id, "resolved"));
    expect(statusesOf(marked)[first.id]).toBe("resolved");
    const markUndone = runCommand(undo, marked);
    expect(markUndone.ok).toBe(true);
    expect(markUndone.state.doc.toString()).toBe(s0.doc.toString());
    expect(statusesOf(markUndone.state)[first.id]).toBe("unresolved");
    const markRedone = runCommand(redo, markUndone.state);
    expect(markRedone.ok).toBe(true);
    expect(statusesOf(markRedone.state)[first.id]).toBe("resolved");
  });

  it("reset is undoable and restores prior resolved state and text", () => {
    const { model, state: s0 } = initial();
    const first = model.blocks[0];
    const accepted = dispatch(s0, acceptBlockSpec(s0, first, "theirs"));
    const reset = dispatch(accepted, resetBlockSpec(accepted, first));
    expect(statusesOf(reset)[first.id]).toBe("unresolved");
    const undone = runCommand(undo, reset);
    expect(undone.state.doc.toString()).toBe(accepted.doc.toString());
    expect(statusesOf(undone.state)[first.id]).toBe("resolved");
  });

  it("accept all replaces every block in one undoable transaction while preserving clean content", () => {
    const { model, state: s0 } = initial();
    const accepted = dispatch(s0, acceptAllSpec(s0, model, "ours"));
    expect(statusesOf(accepted)).toMatchObject({
      [model.blocks[0].id]: "resolved",
      [model.blocks[1].id]: "resolved",
    });
    const text = accepted.doc.toString();
    expect(text).toContain("head\nours one\nmiddle\nours two\ntail\n");
    expect(text).not.toContain("<<<<<<<");
    const undone = runCommand(undo, accepted);
    expect(undone.state.doc.toString()).toBe(s0.doc.toString());
    expect(statusesOf(undone.state)[model.blocks[0].id]).toBe("unresolved");
    expect(statusesOf(undone.state)[model.blocks[1].id]).toBe("unresolved");
    const redone = runCommand(redo, undone.state);
    expect(redone.state.doc.toString()).toBe(text);
    expect(statusesOf(redone.state)[model.blocks[1].id]).toBe("resolved");
  });

  it("detects customized blocks without mutating resolution status on manual edits", () => {
    const { model, state: s0 } = initial();
    expect(hasCustomizedBlocks(s0, model)).toBe(false);
    const first = trackedBlock(s0, model.blocks[0].id)!;
    const edited = dispatch(s0, {
      changes: { from: first.from, to: first.to, insert: "manual content\n" },
    });
    expect(statusesOf(edited)[model.blocks[0].id]).toBe("unresolved");
    expect(hasCustomizedBlocks(edited, model)).toBe(true);
    const block = trackedBlock(edited, model.blocks[0].id)!;
    expect(isBlockManuallyEdited(edited, block)).toBe(true);
    expect(trackedBlocks(edited)).toHaveLength(2);
  });

  it("handles empty blocks and deletion of a whole block range", () => {
    const { model, state: s0 } = initial();
    const second = trackedBlock(s0, model.blocks[1].id)!;
    const deleted = dispatch(s0, {
      changes: { from: second.from, to: second.to, insert: "" },
    });
    const after = trackedBlock(deleted, model.blocks[1].id)!;
    expect(after.from).toBe(after.to);
    const reset = dispatch(deleted, resetBlockSpec(deleted, model.blocks[1]));
    expect(reset.doc.toString()).toBe(s0.doc.toString());
  });
});

describe("manual edits at conflict boundaries", () => {
  it("keeps adjacent hand-written lines when accepting, resetting and undoing", () => {
    const { model, state } = initial();
    const first = model.blocks[0];
    const { from, to } = trackedBlock(state, first.id)!;
    const edited = dispatch(state, {
      changes: [
        { from, insert: "before block\n" },
        { from: to, insert: "after block\n" },
      ],
    });
    const accepted = dispatch(edited, acceptBlockSpec(edited, first, "ours"));
    expect(accepted.doc.toString()).toContain("head\nbefore block\nours one\nafter block\nmiddle\n");
    const reset = dispatch(accepted, resetBlockSpec(accepted, first));
    expect(reset.doc.toString()).toBe(edited.doc.toString());
    const undone = runCommand(undo, reset).state;
    expect(undone.doc.toString()).toBe(accepted.doc.toString());
    expect(trackedBlocks(undone)).toEqual(trackedBlocks(accepted));
  });

  it("restores exact conflict boundaries on undo after replacing the entire document", () => {
    const { state } = initial();
    const edited = dispatch(state, { changes: { from: 0, to: state.doc.length, insert: "manual\n" } });
    const restored = runCommand(undo, edited).state;
    expect(trackedBlocks(restored)).toEqual(trackedBlocks(state));
    expect(trackedBlocks(runCommand(redo, restored).state)).toEqual(trackedBlocks(edited));
  });

  it("lets a deleted block be restored and accepted again", () => {
    const { state, model } = initial();
    const first = { ...model.blocks[0], oursText: "" };
    const deleted = dispatch(state, acceptBlockSpec(state, first, "ours"));
    const restored = dispatch(deleted, resetBlockSpec(deleted, first));
    expect(trackedBlocks(restored)).toEqual(trackedBlocks(state));
    expect(dispatch(restored, acceptBlockSpec(restored, first, "theirs")).doc.toString())
      .toContain("head\ntheirs one\nmiddle\n");
  });
});
