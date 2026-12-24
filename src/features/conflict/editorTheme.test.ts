import { history, redo, undo } from "@codemirror/commands";
import { Compartment, EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { SEMANTIC_THEME_PALETTES, contrastRatio } from "@/lib/theme";
import type { MergeDocument } from "@/lib/types";
import { buildConflictModel } from "./conflictModel";
import {
  acceptBlockSpec,
  blockStatuses,
  conflictHistoryExtension,
  conflictStateField,
  createInitialConflictState,
  setActiveBlockEffect,
} from "./conflictRanges";
import {
  EDITOR_SYNTAX_PALETTES,
  createTineEditorAppearance,
} from "./editorTheme";

function makeConflictDoc(): MergeDocument {
  const resultText = [
    "const header = 1;",
    "<<<<<<< Ours",
    "const value = 'ours';",
    "=======",
    "const value = 'theirs';",
    ">>>>>>> Theirs",
    "export { header, value };",
    "",
  ].join("\n");
  const file = {
    path: "src/example.ts",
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
      path: "src/example.ts",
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
      theirs: { stage: 3, short: "Theirs", title: "Theirs · feat", description: "incoming", present: true },
      note: "note",
    },
    markerSize: 7,
    worktreeEol: { style: "lf", lfCount: 7, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true },
    bom: false,
  } as MergeDocument["file"];

  return {
    file,
    base: { text: "const value = 'base';\n", lineCount: 1, bytes: 22, eol: { style: "lf", lfCount: 1, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true }, bom: false },
    ours: { text: "const value = 'ours';\n", lineCount: 1, bytes: 22, eol: { style: "lf", lfCount: 1, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true }, bom: false },
    theirs: { text: "const value = 'theirs';\n", lineCount: 1, bytes: 24, eol: { style: "lf", lfCount: 1, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true }, bom: false },
    resultText,
    resultLineCount: 7,
    worktreeText: resultText,
    mapping: "worktree",
    blocks: [
      {
        id: "block-1",
        index: 0,
        baseRange: { start: 0, end: 1 },
        oursRange: { start: 0, end: 1 },
        theirsRange: { start: 0, end: 1 },
        baseText: "const value = 'base';\n",
        oursText: "const value = 'ours';\n",
        theirsText: "const value = 'theirs';\n",
        resultRange: { start: 1, end: 6 },
        assumedResolved: false,
      },
    ],
    eol: { style: "lf", lfCount: 7, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true },
    bom: false,
    notices: [],
  };
}

describe("CodeMirror dynamic theme & typography reconfiguration", () => {
  it("preserves unsaved content, selection, conflict status, and undo/redo across live theme and font changes", () => {
    const doc = makeConflictDoc();
    const model = buildConflictModel(doc);
    const appearance = new Compartment();

    let state = EditorState.create({
      doc: doc.resultText,
      extensions: [
        history(),
        appearance.of(
          createTineEditorAppearance("dark", {
            fontFamily: "default",
            fontSize: 12,
          }),
        ),
        conflictStateField.init(() => createInitialConflictState(model)),
        conflictHistoryExtension,
      ],
    });

    // 1. Resolve conflict block 1 with Ours, then add a custom user edit and set selection
    const acceptSpec = acceptBlockSpec(state, model.blocks[0], "ours");
    expect(acceptSpec).not.toBeNull();
    state = state.update(acceptSpec!).state;
    state = state.update({
      effects: setActiveBlockEffect.of("block-1"),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    state = state.update({
      changes: { from: state.doc.length, insert: "// custom user resolution\n" },
      selection: EditorSelection.single(6, 12),
    }).state;

    const textBeforeSwitch = state.doc.toString();
    expect(textBeforeSwitch).toContain("const value = 'ours';");
    expect(textBeforeSwitch).toContain("// custom user resolution");
    expect(blockStatuses(state)).toEqual({ "block-1": "resolved" });
    expect(state.field(conflictStateField).activeBlockId).toBe("block-1");
    expect(state.selection.main).toMatchObject({ from: 6, to: 12 });

    // 2. Dynamically reconfigure to Light theme + larger JetBrains Mono font (without history entry)
    state = state.update({
      effects: appearance.reconfigure(
        createTineEditorAppearance("light", {
          fontFamily: "jetbrains-mono",
          fontSize: 18,
        }),
      ),
      annotations: Transaction.addToHistory.of(false),
    }).state;

    // 3. Reconfigure back to Dark + 10px Fira Code
    state = state.update({
      effects: appearance.reconfigure(
        createTineEditorAppearance("dark", {
          fontFamily: "fira-code",
          fontSize: 10,
        }),
      ),
      annotations: Transaction.addToHistory.of(false),
    }).state;

    // All editor state must remain completely intact!
    expect(state.doc.toString()).toBe(textBeforeSwitch);
    expect(state.selection.main).toMatchObject({ from: 6, to: 12 });
    expect(blockStatuses(state)).toEqual({ "block-1": "resolved" });
    expect(state.field(conflictStateField).activeBlockId).toBe("block-1");

    // 4. Undo must undo the custom edit (NOT the theme switch), and Redo must restore it
    const target = {
      get state() {
        return state;
      },
      dispatch(tr: Transaction) {
        state = tr.state;
      },
    };
    expect(undo(target)).toBe(true);
    expect(state.doc.toString()).not.toContain("// custom user resolution");
    expect(state.doc.toString()).toContain("const value = 'ours';");

    expect(redo(target)).toBe(true);
    expect(state.doc.toString()).toBe(textBeforeSwitch);
  });

  it("ensures every Dark and Light syntax highlight color meets WCAG AA contrast (>= 4.5:1)", () => {
    for (const theme of ["dark", "light"] as const) {
      const bg = SEMANTIC_THEME_PALETTES[theme].editorBg;
      const palette = EDITOR_SYNTAX_PALETTES[theme];
      for (const [token, hex] of Object.entries(palette)) {
        const ratio = contrastRatio(hex, bg);
        expect(ratio, `${theme} syntax token '${token}' (${hex} on ${bg})`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
