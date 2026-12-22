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
          left: cur,
          right: cur,
        });
        i += 1;
        continue;
      }

      const dels: DiffLine[] = [];
      const adds: DiffLine[] = [];

      while (i < lines.length && lines[i].kind === "deletion") {
        dels.push(lines[i]);
        i += 1;
      }
      while (i < lines.length && lines[i].kind === "addition") {
        adds.push(lines[i]);
        i += 1;
      }

      const maxLen = Math.max(dels.length, adds.length);
      for (let k = 0; k < maxLen; k++) {
        rows.push({
          kind: "pair",
          key: `sp-${hIdx}-${pairSeq++}`,
          hunkIndex: hIdx,
          left: dels[k] ?? null,
          right: adds[k] ?? null,
        });
      }
    }
  }

  return rows;
}
