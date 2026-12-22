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
