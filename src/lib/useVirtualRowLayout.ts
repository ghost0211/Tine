import type { Virtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef } from "react";

type List = Virtualizer<HTMLDivElement, Element>;

// TanStack caches estimates by index. Preserve the top visible item, including
// the fraction already scrolled, across changes to both line and hunk heights.
export function remeasureAtAnchor(list: List, top: number): number | null {
  const row = list.getVirtualItemForOffset(top);
  const fraction = row && row.size > 0 ? (top - row.start) / row.size : 0;
  list.measure();
  if (!row || top <= 0) return null;

  // Rebuild the measurements before looking up the new start position.
  list.getTotalSize();
  const next = list.measurementsCache[row.index];
  return next ? Math.round(next.start + next.size * fraction) : null;
}

export function useVirtualRowLayout(
  list: List,
  height: number,
  headerHeight?: number,
  rows?: readonly unknown[],
) {
  const pending = useRef<number | null>(null);
  const previous = useRef({ height, headerHeight, rows });

  useLayoutEffect(() => {
    // measure() triggers a render. Apply the offset after the new spacer is
    // committed so the browser cannot clamp it to the old scroll extent.
    if (pending.current !== null) {
      list.scrollToOffset(pending.current);
      pending.current = null;
    }
    const old = previous.current;
    previous.current = { height, headerHeight, rows };
    if (old.height !== height || old.headerHeight !== headerHeight) {
      pending.current = remeasureAtAnchor(list, list.scrollElement?.scrollTop ?? 0);
    } else if (old.rows !== rows) {
      // Different diffs can have the same row count but different hunk positions.
      list.measure();
    }
  });
}
