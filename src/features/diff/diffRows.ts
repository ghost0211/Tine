import type { DiffHunk, DiffLine } from "@/lib/types";

export type UnifiedDiffRow =
  | { kind: "hunk"; key: string; hunkIndex: number; header: string }
  | { kind: "line"; key: string; hunkIndex: number; lineIndex: number; line: DiffLine };

export type SplitDiffRow =
  | { kind: "hunk"; key: string; hunkIndex: number; header: string }
  | {
      kind: "pair";
      key: string;
      hunkIndex: number;
      leftIndex: number | null;
      rightIndex: number | null;
      left: DiffLine | null;
      right: DiffLine | null;
    };

export function buildUnifiedRows(hunks: DiffHunk[]): UnifiedDiffRow[] {
  const rows: UnifiedDiffRow[] = [];
  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const hunk = hunks[hIdx];
    rows.push({
      kind: "hunk",
      key: `h-${hIdx}`,
      hunkIndex: hIdx,
      header: hunk.header,
    });
    for (let lIdx = 0; lIdx < hunk.lines.length; lIdx++) {
      rows.push({
        kind: "line",
        key: `l-${hIdx}-${lIdx}`,
        hunkIndex: hIdx,
        lineIndex: lIdx,
        line: hunk.lines[lIdx],
      });
    }
  }
  return rows;
}

export function buildSplitRows(hunks: DiffHunk[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];

  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const hunk = hunks[hIdx];
    rows.push({
      kind: "hunk",
      key: `sh-${hIdx}`,
      hunkIndex: hIdx,
      header: hunk.header,
    });

    const lines = hunk.lines;
    let i = 0;
    let pairSeq = 0;

    while (i < lines.length) {
      const cur = lines[i];
      if (cur.kind === "context" || cur.kind === "noNewline") {
        rows.push({
          kind: "pair",
          key: `sp-${hIdx}-${pairSeq++}`,
          hunkIndex: hIdx,
          leftIndex: i,
          rightIndex: i,
          left: cur,
          right: cur,
        });
        i += 1;
        continue;
      }

      const delStart = i;
      while (i < lines.length && lines[i].kind === "deletion") i++;
      const addStart = i;
      while (i < lines.length && lines[i].kind === "addition") i++;

      const maxLen = Math.max(addStart - delStart, i - addStart);
      for (let k = 0; k < maxLen; k++) {
        const leftIndex = delStart + k < addStart ? delStart + k : null;
        const rightIndex = addStart + k < i ? addStart + k : null;
        rows.push({
          kind: "pair",
          key: `sp-${hIdx}-${pairSeq++}`,
          hunkIndex: hIdx,
          leftIndex,
          rightIndex,
          left: leftIndex === null ? null : lines[leftIndex],
          right: rightIndex === null ? null : lines[rightIndex],
        });
      }
    }
  }

  return rows;
}
