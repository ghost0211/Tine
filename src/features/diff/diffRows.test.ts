import { emptySelection, toggleLine } from "./selection";
import { describe, expect, it } from "vitest";
import type { DiffHunk } from "@/lib/types";
import { buildSplitRows, buildUnifiedRows } from "./diffRows";

const sampleHunk: DiffHunk = {
  header: "@@ -1,3 +1,4 @@",
  oldStart: 1,
  oldLines: 3,
  newStart: 1,
  newLines: 4,
  lines: [
    { kind: "context", oldLineNo: 1, newLineNo: 1, content: "const a = 1;", eol: "\n" },
    { kind: "deletion", oldLineNo: 2, newLineNo: null, content: "const b = 2;", eol: "\n" },
    { kind: "addition", oldLineNo: null, newLineNo: 2, content: "const b = 20;", eol: "\n" },
    { kind: "addition", oldLineNo: null, newLineNo: 3, content: "const c = 30;", eol: "\n" },
    { kind: "context", oldLineNo: 3, newLineNo: 4, content: "export { a };", eol: "\n" },
  ],
};

describe("diffRows", () => {
  it("flattens unified rows with hunk header + all lines", () => {
    const rows = buildUnifiedRows([sampleHunk]);
    expect(rows).toHaveLength(6);
    expect(rows[0].kind).toBe("hunk");
    expect(rows[1].kind).toBe("line");
  });

  it("pairs consecutive deletions and additions in split mode", () => {
    const rows = buildSplitRows([sampleHunk]);
    expect(rows).toHaveLength(5); // hunk + ctx + 2 paired change rows + ctx
    expect(rows[0].kind).toBe("hunk");

    const changeRow1 = rows[2];
    expect(changeRow1.kind).toBe("pair");
    if (changeRow1.kind === "pair") {
      expect(changeRow1.left?.content).toBe("const b = 2;");
      expect(changeRow1.right?.content).toBe("const b = 20;");
    }

    const changeRow2 = rows[3];
    expect(changeRow2.kind).toBe("pair");
    if (changeRow2.kind === "pair") {
      expect(changeRow2.left).toBeNull();
      expect(changeRow2.right?.content).toBe("const c = 30;");
    }
  });
});

describe("patch selection", () => {
  it("maps split cells back to separate source lines, including an unmatched addition", () => {
    const [, , pair, extra] = buildSplitRows([sampleHunk]);
    expect(pair).toMatchObject({ leftIndex: 1, rightIndex: 2 });
    expect(extra).toMatchObject({ leftIndex: null, rightIndex: 3 });
  });

  it("keeps independent line selections and supports clearing them", () => {
    const hunks = [sampleHunk];
    const first = toggleLine(hunks, emptySelection, [0, 1], false);
    const second = toggleLine(hunks, first, [0, 2], false);
    expect([...second.lines.values()]).toEqual([
      [0, 1],
      [0, 2],
    ]);
    const third = toggleLine(hunks, second, [0, 1], false);
    expect([...third.lines.values()]).toEqual([[0, 2]]);
    expect(toggleLine(hunks, third, [0, 2], false).lines.size).toBe(0);
    expect(emptySelection.lines.size).toBe(0);
  });

  it("selects across hunks in either direction and skips context and EOF markers", () => {
    const marked: DiffHunk = {
      ...sampleHunk,
      lines: [
        ...sampleHunk.lines,
        { kind: "noNewline", oldLineNo: null, newLineNo: null, content: "marker", eol: "\n" },
      ],
    };
    const hunks = [marked, sampleHunk];
    for (const reverse of [true, false]) {
      const first = toggleLine(hunks, emptySelection, reverse ? [1, 2] : [0, 2], false);
      const last = toggleLine(hunks, first, reverse ? [0, 2] : [1, 2], true);
      expect([...last.lines.keys()].sort()).toEqual(["0:2", "0:3", "1:1", "1:2"]);
      expect(toggleLine(hunks, last, [0, 5], false)).toBe(last);
    }
  });
});
