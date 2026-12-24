import { describe, expect, it } from "vitest";
import {
  blocksBackgroundShortcut,
  formatPrimaryShortcut,
  isEditableTarget,
  isMacPlatform,
  matchAppShortcut,
  type ShortcutContext,
  type ShortcutEventLike,
} from "./shortcuts";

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

  it("maps Ctrl/Cmd+K, +O, +W, +, and digit tab switching with bounds", () => {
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
    expect(matchAppShortcut(event(",", { ctrlKey: true }), context())).toEqual({
      type: "open-settings",
    });
    expect(matchAppShortcut(event(",", { metaKey: true }), context())).toEqual({
      type: "open-settings",
    });
    expect(
      matchAppShortcut(event("，", { code: "Comma", ctrlKey: true }), context({ repoCount: 0 })),
    ).toEqual({ type: "open-settings" });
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

  it("blocks window-level conflict and refresh actions while preserving dialog keys", () => {
    for (const key of [
      event("s", { ctrlKey: true }),
      event("S", { metaKey: true, shiftKey: true }),
      event("f", { metaKey: true }),
      event("F7", { shiftKey: true }),
      event("F5"),
    ]) {
      expect(blocksBackgroundShortcut(key)).toBe(true);
    }
    for (const key of ["Tab", "Escape", "ArrowDown", "s"]) {
      expect(blocksBackgroundShortcut(event(key))).toBe(false);
    }
  });

  it("ignores legacy IME composition events for Settings", () => {
    expect(matchAppShortcut(event(",", { ctrlKey: true, keyCode: 229 }), context())).toBeNull();
  });

  it("never steals shortcuts from editors, inputs, modals, the switcher or IME", () => {
    expect(
      matchAppShortcut(event("k", { ctrlKey: true }), context({ editable: true })),
    ).toBeNull();
    expect(
      matchAppShortcut(event("w", { ctrlKey: true }), context({ editable: true })),
    ).toBeNull();
    expect(
      matchAppShortcut(event(",", { ctrlKey: true }), context({ editable: true })),
    ).toBeNull();
    expect(
      matchAppShortcut(event(",", { ctrlKey: true }), context({ modalOpen: true })),
    ).toBeNull();
    expect(
      matchAppShortcut(event(",", { ctrlKey: true }), context({ quickSwitcherOpen: true })),
    ).toBeNull();
    expect(
      matchAppShortcut(event(",", { ctrlKey: true, isComposing: true }), context()),
    ).toBeNull();
    expect(
      matchAppShortcut(event(",", { ctrlKey: true, repeat: true }), context()),
    ).toBeNull();
    expect(
      matchAppShortcut(event(",", { ctrlKey: true, shiftKey: true }), context()),
    ).toBeNull();
    expect(
      matchAppShortcut(event(",", { ctrlKey: true, altKey: true }), context()),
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
    expect(matchAppShortcut(event(",", { ctrlKey: false }), context())).toBeNull();
  });

  it("detects editable targets and formats platform shortcut hints", () => {
    expect(isEditableTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "TEXTAREA" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableTarget({
        tagName: "DIV",
        closest: (selector: string) => selector.includes(".cm-editor"),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableTarget({
        tagName: "BUTTON",
        isContentEditable: false,
        closest: () => null,
      } as unknown as EventTarget),
    ).toBe(false);
    expect(isEditableTarget(null)).toBe(false);

    expect(isMacPlatform({ platform: "MacIntel", userAgent: "Mozilla/5.0" })).toBe(true);
    expect(isMacPlatform({ platform: "Linux x86_64", userAgent: "Mozilla/5.0" })).toBe(false);
    expect(isMacPlatform({ platform: "Win32", userAgent: "Mozilla/5.0" })).toBe(false);
    expect(formatPrimaryShortcut(",", true)).toBe("⌘,");
    expect(formatPrimaryShortcut(",", false)).toBe("Ctrl+,");
  });
});
