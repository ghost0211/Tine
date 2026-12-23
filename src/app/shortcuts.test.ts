import { describe, expect, it } from "vitest";
import { matchAppShortcut, type ShortcutContext, type ShortcutEventLike } from "./shortcuts";

function event(
  key: string,
  overrides: Partial<ShortcutEventLike> = {},
): ShortcutEventLike {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

function context(overrides: Partial<ShortcutContext> = {}): ShortcutContext {
  return {
    editable: false,
    modalOpen: false,
    quickSwitcherOpen: false,
    repoCount: 4,
    ...overrides,
  };
}

describe("global repository shortcuts", () => {
  it("maps Ctrl+Tab / Ctrl+Shift+Tab and Cmd equivalents", () => {
    expect(matchAppShortcut(event("Tab", { ctrlKey: true }), context())).toEqual({
      type: "next-tab",
    });
    expect(
      matchAppShortcut(event("Tab", { ctrlKey: true, shiftKey: true }), context()),
    ).toEqual({ type: "prev-tab" });
    expect(matchAppShortcut(event("Tab", { metaKey: true }), context())).toEqual({
      type: "next-tab",
    });
    expect(
      matchAppShortcut(
        event("ISO_Left_Tab", { ctrlKey: true, shiftKey: true }),
        context(),
      ),
    ).toEqual({ type: "prev-tab" });
    expect(
      matchAppShortcut(
        event("Unidentified", { code: "Tab", ctrlKey: true, shiftKey: true }),
        context(),
      ),
    ).toEqual({ type: "prev-tab" });
  });

  it("maps Ctrl/Cmd+K, +O, +W and digit tab switching with bounds", () => {
    expect(matchAppShortcut(event("k", { ctrlKey: true }), context())).toEqual({
      type: "quick-switcher",
    });
    expect(matchAppShortcut(event("K", { metaKey: true }), context())).toEqual({
      type: "quick-switcher",
    });
    expect(matchAppShortcut(event("o", { ctrlKey: true }), context())).toEqual({
      type: "open-repo",
    });
    expect(matchAppShortcut(event("w", { metaKey: true }), context())).toEqual({
      type: "close-tab",
    });
    expect(matchAppShortcut(event("1", { ctrlKey: true }), context())).toEqual({
      type: "activate-tab",
      index: 0,
    });
    expect(matchAppShortcut(event("4", { metaKey: true }), context())).toEqual({
      type: "activate-tab",
      index: 3,
    });
    // Reject indexes outside the currently open tab count.
    expect(matchAppShortcut(event("5", { ctrlKey: true }), context())).toBeNull();
    expect(matchAppShortcut(event("9", { ctrlKey: true }), context())).toBeNull();
  });

  it("never steals shortcuts from editors, inputs, modals, the switcher or IME", () => {
    expect(
      matchAppShortcut(event("k", { ctrlKey: true }), context({ editable: true })),
    ).toBeNull();
    expect(
      matchAppShortcut(event("w", { ctrlKey: true }), context({ editable: true })),
    ).toBeNull();
    expect(
      matchAppShortcut(event("Tab", { ctrlKey: true }), context({ modalOpen: true })),
    ).toBeNull();
    expect(
      matchAppShortcut(
        event("Tab", { ctrlKey: true }),
        context({ quickSwitcherOpen: true }),
      ),
    ).toBeNull();
    expect(
      matchAppShortcut(
        event("k", { ctrlKey: true, isComposing: true }),
        context(),
      ),
    ).toBeNull();
    expect(
      matchAppShortcut(
        event("w", { ctrlKey: true, repeat: true }),
        context(),
      ),
    ).toBeNull();
    expect(
      matchAppShortcut(event("k", { ctrlKey: true, altKey: true }), context()),
    ).toBeNull();
    expect(
      matchAppShortcut(event("k", { ctrlKey: true, shiftKey: true }), context()),
    ).toBeNull();
    expect(matchAppShortcut(event("x", { ctrlKey: true }), context())).toBeNull();
    expect(matchAppShortcut(event("w", { ctrlKey: false }), context())).toBeNull();
  });
});
