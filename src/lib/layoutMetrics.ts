import { clampCodeFontSize, clampUiFontSize } from "@/lib/settingsModel";

/**
 * Row height for CommitGraphView virtual rows and GraphLaneCell SVG geometry.
 * Returns exactly 32px at the default 13px UI font size and scales smoothly
 * without clipping or disconnecting lane curves across 11-18px.
 */
export function commitGraphRowHeight(uiFontSize: number): number {
  const size = clampUiFontSize(uiFontSize);
  if (size === 13) return 32;
  return Math.max(28, Math.round(size * 2.15 + 4));
}

/**
 * Row height for individual DiffViewer code lines (Unified and Split views).
 * Returns exactly 21px at the default 12px code font size.
 */
export function diffLineRowHeight(codeFontSize: number): number {
  const size = clampCodeFontSize(codeFontSize);
  if (size === 12) return 21;
  return Math.max(18, Math.round(size * 1.65 + 1));
}

/**
 * Row height for DiffViewer hunk header bars (including stage/discard buttons).
 * Returns exactly 28px at the default 12px code / 13px UI font sizes.
 */
export function diffHunkRowHeight(
  codeFontSize: number,
  uiFontSize: number,
): number {
  const code = clampCodeFontSize(codeFontSize);
  const ui = clampUiFontSize(uiFontSize);
  if (code === 12 && ui === 13) return 28;
  return Math.max(26, Math.round(Math.max(code, ui) * 1.85 + 4));
}

/**
 * Gutter width in pixels for DiffViewer line number columns so multi-digit
 * line numbers never clip at larger code font sizes.
 */
export function diffLineNumberWidth(codeFontSize: number, compact = false): number {
  const size = clampCodeFontSize(codeFontSize);
  const base = compact ? 40 : 44;
  return Math.max(base, Math.round(size * (compact ? 3.35 : 3.7)));
}

/**
 * Row height for BlameViewer virtualized rows.
 * Returns exactly 22px at the default 12px code / 13px UI font sizes.
 */
export function blameRowHeight(
  codeFontSize: number,
  uiFontSize: number,
): number {
  const code = clampCodeFontSize(codeFontSize);
  const ui = clampUiFontSize(uiFontSize);
  if (code === 12 && ui === 13) return 22;
  return Math.max(19, Math.round(Math.max(code, ui - 1) * 1.7 + 1.6));
}

export interface BlameColumnMetrics {
  author: number;
  date: number;
  commit: number;
  line: number;
  totalMeta: number;
}

/**
 * Sticky metadata column widths for BlameViewer that scale gently with font size
 * while preserving horizontal space for code on compact windows.
 */
export function blameColumnMetrics(
  uiFontSize: number,
  codeFontSize: number,
): BlameColumnMetrics {
  const ui = clampUiFontSize(uiFontSize);
  const code = clampCodeFontSize(codeFontSize);
  const metaScale = Math.max(1, (Math.max(ui, code) - 12) * 0.055 + 1);
  const author = Math.round(86 * metaScale);
  const date = Math.round(68 * metaScale);
  const commit = Math.round(60 * metaScale);
  const line = Math.max(36, Math.round(36 * metaScale));
  return {
    author,
    date,
    commit,
    line,
    totalMeta: author + date + commit + line,
  };
}

/**
 * Row height for FileHistoryList virtualized entries (3 compact lines per item).
 * Returns exactly 58px at the default 13px UI font size.
 */
export function historyListRowHeight(uiFontSize: number): number {
  const size = clampUiFontSize(uiFontSize);
  if (size === 13) return 58;
  return Math.max(52, Math.round(size * 3.85 + 8));
}

/**
 * Row height for LfsManagerDialog virtualized file list items (2 lines per item).
 * Returns exactly 40px at the default 13px UI font size.
 */
export function lfsFileRowHeight(uiFontSize: number): number {
  const size = clampUiFontSize(uiFontSize);
  if (size === 13) return 40;
  return Math.max(36, Math.round(size * 2.6 + 6));
}
