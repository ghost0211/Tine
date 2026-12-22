import type { DiffHunk, DiffLine, LineIndex } from "@/lib/types";

export type LineSelection = {
  anchor: LineIndex | null;
  lines: Map<string, LineIndex>;
};

export const emptySelection: LineSelection = { anchor: null, lines: new Map() };

export function selectable(line?: DiffLine | null) {
  return line?.kind === "addition" || line?.kind === "deletion";
}

export function toggleLine(
  hunks: DiffHunk[],
  selection: LineSelection,
  point: LineIndex,
  shift: boolean,
): LineSelection {
  const [h, i] = point;
  if (!selectable(hunks[h]?.lines[i])) return selection;
  const lines = new Map(selection.lines);
  if (!shift || !selection.anchor) {
    const key = point.join(":");
    if (lines.has(key)) lines.delete(key);
    else lines.set(key, point);
    return { anchor: lines.has(key) ? point : null, lines };
  }

  const [a, b] = selection.anchor;
  const [start, end] =
    a < h || (a === h && b <= i) ? [selection.anchor, point] : [point, selection.anchor];
  for (let block = start[0]; block <= end[0]; block++) {
    const from = block === start[0] ? start[1] : 0;
    const to = block === end[0] ? end[1] : hunks[block].lines.length - 1;
    for (let n = from; n <= to; n++) {
      if (selectable(hunks[block].lines[n])) lines.set(block + ":" + n, [block, n]);
    }
  }
  return { anchor: selection.anchor, lines };
}
