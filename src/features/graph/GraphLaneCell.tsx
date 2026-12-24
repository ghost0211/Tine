import { memo } from "react";
import { laneColor } from "@/lib/format";
import type { GraphRow } from "@/lib/types";
import { buildSegmentPath, columnX, ROW_HEIGHT } from "./graphGeometry";

interface GraphLaneCellProps {
  row: GraphRow;
  width: number;
  rowHeight?: number;
}

export const GraphLaneCell = memo(function GraphLaneCell({
  row,
  width,
  rowHeight = ROW_HEIGHT,
}: GraphLaneCellProps) {
  const cx = columnX(row.nodeColumn);
  const cy = rowHeight / 2;
  const nodeStroke = laneColor(row.nodeColor);

  return (
    <svg
      width={width}
      height={rowHeight}
      viewBox={`0 0 ${width} ${rowHeight}`}
      className="shrink-0 overflow-visible"
      aria-hidden="true"
    >
      {row.incomingLanes.map((seg, idx) => (
        <path
          key={`in-${idx}`}
          d={buildSegmentPath(seg, "top", rowHeight)}
          fill="none"
          stroke={laneColor(seg.color)}
          strokeWidth={2}
          strokeLinecap="butt"
        />
      ))}
      {row.outgoingLanes.map((seg, idx) => (
        <path
          key={`out-${idx}`}
          d={buildSegmentPath(seg, "bottom", rowHeight)}
          fill="none"
          stroke={laneColor(seg.color)}
          strokeWidth={2}
          strokeLinecap="butt"
        />
      ))}
      {row.isMerge ? (
        <g>
          <circle
            cx={cx}
            cy={cy}
            r={5}
            fill="var(--tine-bg)"
            stroke={nodeStroke}
            strokeWidth={2.25}
          />
          <circle cx={cx} cy={cy} r={2} fill={nodeStroke} />
        </g>
      ) : (
        <circle
          cx={cx}
          cy={cy}
          r={4}
          fill={nodeStroke}
          stroke="var(--tine-bg)"
          strokeWidth={1.5}
        />
      )}
    </svg>
  );
});
