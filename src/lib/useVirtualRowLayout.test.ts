import { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";
import { remeasureAtAnchor } from "./useVirtualRowLayout";

function makeList(count: number, estimateSize: (index: number) => number) {
  const list = new Virtualizer<HTMLDivElement, Element>({
    count,
    estimateSize,
    getScrollElement: () => null,
    observeElementRect: () => undefined,
    observeElementOffset: () => undefined,
    scrollToFn: () => undefined,
  });
  list.getTotalSize();
  return list;
}

describe("virtual row anchoring", () => {
  it("keeps the same commit at the top when enlarging and shrinking", () => {
    let height = 32;
    const list = makeList(500, () => height);
    height = 43;
    expect(remeasureAtAnchor(list, 45 * 32)).toBe(45 * 43);
    height = 28;
    expect(remeasureAtAnchor(list, 45 * 43)).toBe(45 * 28);
  });

  it("preserves partial lines after mixed diff headers and code rows", () => {
    let sizes = [28, 21, 21, 28, 21];
    const list = makeList(sizes.length, (index) => sizes[index]);
    sizes = [48, 41, 41, 48, 41];
    expect(remeasureAtAnchor(list, 70 + 14)).toBe(130 + 24);
  });

  it("handles empty and unscrolled lists", () => {
    expect(remeasureAtAnchor(makeList(0, () => 32), 25)).toBeNull();
    expect(remeasureAtAnchor(makeList(3, () => 32), 0)).toBeNull();
  });
});
