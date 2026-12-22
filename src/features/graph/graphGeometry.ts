import type { LaneSegment } from "@/lib/types";

export const ROW_HEIGHT = 32;
export const COL_WIDTH = 16;
export const GRAPH_PAD_X = 10;

export function columnX(col: number): number {
  return GRAPH_PAD_X + col * COL_WIDTH + COL_WIDTH / 2;
}

export function graphWidthForColumns(maxColumns: number): number {
  const clampedCols = Math.max(1, Math.min(maxColumns, 24));
  return GRAPH_PAD_X * 2 + clampedCols * COL_WIDTH;
}

/**
 * Builds an SVG path for either the top half (`0 -> ROW_HEIGHT / 2`) or
 * bottom half (`ROW_HEIGHT / 2 -> ROW_HEIGHT`) of a graph row.
 * Cubic Bézier curves maintain strictly vertical tangents at row boundaries so
 * adjacent rows join seamlessly without kinks.
 */
export function buildSegmentPath(
  seg: LaneSegment,
  half: "top" | "bottom",
  rowHeight = ROW_HEIGHT,
): string {
  const x1 = columnX(seg.fromCol);
  const x2 = columnX(seg.toCol);
  const midY = rowHeight / 2;
  const y1 = half === "top" ? 0 : midY;
  const y2 = half === "top" ? midY : rowHeight;

  if (x1 === x2) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }

  const ctrlY = half === "top" ? rowHeight * 0.25 : rowHeight * 0.75;
  return `M ${x1} ${y1} C ${x1} ${ctrlY}, ${x2} ${ctrlY}, ${x2} ${y2}`;
}
