import { describe, expect, it } from "vitest";
import {
  buildSegmentPath,
  columnX,
  graphWidthForColumns,
  ROW_HEIGHT,
} from "./graphGeometry";

describe("graphGeometry", () => {
  it("builds vertical straight paths when fromCol === toCol", () => {
    const path = buildSegmentPath(
      { fromCol: 0, toCol: 0, color: 0, kind: "straight" },
      "top",
    );
    expect(path).toBe(`M ${columnX(0)} 0 L ${columnX(0)} ${ROW_HEIGHT / 2}`);
  });

  it("builds smooth cubic Bezier paths with vertical boundary tangents for curves", () => {
    const x0 = columnX(0);
    const x2 = columnX(2);
    const bottomCurve = buildSegmentPath(
      { fromCol: 0, toCol: 2, color: 1, kind: "branchOut" },
      "bottom",
    );
    expect(bottomCurve).toBe(
      `M ${x0} ${ROW_HEIGHT / 2} C ${x0} ${ROW_HEIGHT * 0.75}, ${x2} ${ROW_HEIGHT * 0.75}, ${x2} ${ROW_HEIGHT}`,
    );
  });

  it("clamps graph width within reasonable bounds", () => {
    expect(graphWidthForColumns(0)).toBe(graphWidthForColumns(1));
    expect(graphWidthForColumns(50)).toBe(graphWidthForColumns(24));
  });
});
