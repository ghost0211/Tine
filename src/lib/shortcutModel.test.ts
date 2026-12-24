import { describe, expect, it } from "vitest";
import {
  formatParsedShortcut,
  resolveModifiersForPlatform,
  serializeShortcut,
  shortcutPlatformFingerprint,
} from "./shortcutModel";
import {
  areShortcutsEquivalent,
  extractKeyTokenFromEvent,
  formatShortcut,
  isAltGraphEvent,
  isImeEvent,
  normalizeShortcutString,
  parseShortcut,
  shortcutFromKeyboardEvent,
  type KeyboardEventLike,
} from "./shortcutParser";
import { matchesParsedShortcut, matchesShortcutString } from "./shortcutMatcher";

function keyEvent(
  key: string,
  overrides: Partial<KeyboardEventLike> = {},
): KeyboardEventLike {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

describe("shortcut model, parser, and matcher", () => {
  it("parses and serializes canonical shortcuts and aliases round-trip", () => {
    const cases: Array<[string, string]> = [
      ["Mod+Shift+P", "Mod+Shift+P"],
      ["shift+mod+p", "Mod+Shift+P"],
      ["Primary+Shift+p", "Mod+Shift+P"],
      ["Mod+Comma", "Mod+Comma"],
      ["mod+,", "Mod+Comma"],
      ["Cmd+,", "Meta+Comma"],
      ["ctrl+ctrl+alt+a", "Ctrl+Alt+A"],
      ["Alt+Left", "Alt+ArrowLeft"],
      ["Option+Right", "Alt+ArrowRight"],
      ["Ctrl+Shift+Tab", "Ctrl+Shift+Tab"],
      ["Shift+F7", "Shift+F7"],
      ["f5", "F5"],
      ["Space", "Space"],
      ["Mod+Enter", "Mod+Enter"],
      ["Ctrl+Num1", "Ctrl+Numpad1"],
      ["Ctrl+Num+", "Ctrl+NumpadAdd"],
      ["Mod+`", "Mod+Backquote"],
      ["Mod+[", "Mod+BracketLeft"],
    ];

    for (const [input, expected] of cases) {
      const parsed = parseShortcut(input);
      expect(parsed, `failed to parse ${input}`).not.toBeNull();
      const serialized = serializeShortcut(parsed!);
      expect(serialized).toBe(expected);
      expect(normalizeShortcutString(serialized)).toBe(expected);
    }
  });

  it("rejects invalid, modifier-only, multi-key, and unsafe shortcut strings", () => {
    for (const invalid of [
      "",
      "   ",
      "Ctrl",
      "Mod+Shift",
      "Alt+Meta",
      "Mod+",
      "+K",
      "Mod++K",
      "Mod+A+B",
      "Mod+UnknownKey",
      "Ctrl+$(rm -rf /)",
      "F13",
      "F0",
      "a".repeat(80),
    ]) {
      expect(parseShortcut(invalid), `should reject ${invalid}`).toBeNull();
      expect(normalizeShortcutString(invalid)).toBeNull();
    }
  });

  it("maps Mod and explicit modifiers accurately per platform", () => {
    const modK = parseShortcut("Mod+K")!;
    expect(resolveModifiersForPlatform(modK, false)).toEqual({
      ctrl: true,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(resolveModifiersForPlatform(modK, true)).toEqual({
      ctrl: false,
      meta: true,
      alt: false,
      shift: false,
    });

    const ctrlTab = parseShortcut("Ctrl+Tab")!;
    expect(resolveModifiersForPlatform(ctrlTab, false).ctrl).toBe(true);
    expect(resolveModifiersForPlatform(ctrlTab, true).ctrl).toBe(true);
    expect(resolveModifiersForPlatform(ctrlTab, true).meta).toBe(false);

    // Equivalence checks across platforms
    expect(areShortcutsEquivalent("Mod+K", "Ctrl+K", false)).toBe(true);
    expect(areShortcutsEquivalent("Mod+K", "Ctrl+K", true)).toBe(false);
    expect(areShortcutsEquivalent("Mod+K", "Meta+K", true)).toBe(true);
    expect(areShortcutsEquivalent("Mod+K", "Meta+K", false)).toBe(false);
    expect(shortcutPlatformFingerprint(parseShortcut("Shift+Mod+P")!, true)).toBe(
      shortcutPlatformFingerprint(parseShortcut("Meta+Shift+p")!, true),
    );
  });

  it("formats cross-platform labels for Windows/Linux and macOS and handles unbound", () => {
    expect(formatShortcut("Mod+Shift+P", false)).toBe("Ctrl+Shift+P");
    expect(formatShortcut("Mod+Shift+P", true)).toBe("⇧⌘P");
    expect(formatShortcut("Mod+Enter", false)).toBe("Ctrl+Enter");
    expect(formatShortcut("Mod+Enter", true)).toBe("⌘↵");
    expect(formatShortcut("Mod+Comma", false)).toBe("Ctrl+,");
    expect(formatShortcut("Mod+Comma", true)).toBe("⌘,");
    expect(formatShortcut("Alt+ArrowLeft", false)).toBe("Alt+Left");
    expect(formatShortcut("Alt+ArrowLeft", true)).toBe("⌥←");
    expect(formatShortcut("Ctrl+Tab", false)).toBe("Ctrl+Tab");
    expect(formatShortcut("Ctrl+Tab", true)).toBe("⌃⇥");
    expect(formatShortcut("Ctrl+Shift+Tab", true)).toBe("⌃⇧⇥");
    expect(formatShortcut("Shift+F7", false)).toBe("Shift+F7");
    expect(formatShortcut("Shift+F7", true)).toBe("⇧F7");
    expect(formatShortcut("F5", true)).toBe("F5");
    expect(formatShortcut("Space", true)).toBe("Space");
    expect(formatShortcut(null, false)).toBeNull();
    expect(formatShortcut(undefined, true)).toBeNull();
    expect(formatShortcut("Invalid+Key", false)).toBeNull();
    expect(formatParsedShortcut(parseShortcut("Mod+Numpad1")!, false)).toBe(
      "Ctrl+Num1",
    );
  });

  it("handles Linux WebKit ISO_Left_Tab, CJK punctuation, digits vs numpad, and key/code fallback", () => {
    expect(
      extractKeyTokenFromEvent(
        keyEvent("ISO_Left_Tab", { ctrlKey: true, shiftKey: true }),
      ),
    ).toBe("Tab");
    expect(
      extractKeyTokenFromEvent(
        keyEvent("Unidentified", { code: "Tab", ctrlKey: true, shiftKey: true }),
      ),
    ).toBe("Tab");
    // Chinese full-width comma still maps to Comma via physical code
    expect(
      extractKeyTokenFromEvent(
        keyEvent("，", { code: "Comma", ctrlKey: true }),
      ),
    ).toBe("Comma");
    // Shift+1 emits '!' on US keyboards, Digit1 resolves cleanly to '1'
    expect(
      extractKeyTokenFromEvent(
        keyEvent("!", { code: "Digit1", ctrlKey: true, shiftKey: true }),
      ),
    ).toBe("1");
    // Numpad stays distinct from top-row digits
    expect(
      extractKeyTokenFromEvent(
        keyEvent("1", { code: "Numpad1", ctrlKey: true }),
      ),
    ).toBe("Numpad1");
    expect(
      matchesShortcutString(
        keyEvent("1", { code: "Numpad1", ctrlKey: true }),
        "Mod+1",
        { mac: false },
      ),
    ).toBe(false);
    expect(
      matchesShortcutString(
        keyEvent("1", { code: "Digit1", ctrlKey: true }),
        "Mod+1",
        { mac: false },
      ),
    ).toBe(true);
    // Alt+letter on macOS produces non-ASCII symbol; KeyP code rescues P
    expect(
      extractKeyTokenFromEvent(
        keyEvent("π", { code: "KeyP", altKey: true }),
      ),
    ).toBe("P");
  });

  it("ignores IME composition, keyCode 229, AltGraph, modifier-only, repeat, and prevented events", () => {
    expect(isImeEvent(keyEvent("Enter", { isComposing: true }))).toBe(true);
    expect(
      isImeEvent(keyEvent("Enter", { nativeEvent: { isComposing: true } })),
    ).toBe(true);
    expect(isImeEvent(keyEvent("k", { keyCode: 229 }))).toBe(true);
    expect(isImeEvent(keyEvent("Process"))).toBe(true);
    expect(isImeEvent(keyEvent("Dead"))).toBe(true);

    expect(isAltGraphEvent(keyEvent("AltGraph"))).toBe(true);
    expect(
      isAltGraphEvent(
        keyEvent("@", {
          ctrlKey: true,
          altKey: true,
          getModifierState: (mod) => mod === "AltGraph",
        }),
      ),
    ).toBe(true);

    expect(
      matchesShortcutString(
        keyEvent("k", { ctrlKey: true, isComposing: true }),
        "Mod+K",
        { mac: false },
      ),
    ).toBe(false);
    expect(
      matchesShortcutString(
        keyEvent("k", { ctrlKey: true, keyCode: 229 }),
        "Mod+K",
        { mac: false },
      ),
    ).toBe(false);
    expect(
      matchesShortcutString(
        keyEvent("q", {
          ctrlKey: true,
          altKey: true,
          getModifierState: (mod) => mod === "AltGraph",
        }),
        "Ctrl+Alt+Q",
        { mac: false },
      ),
    ).toBe(false);
    expect(
      matchesShortcutString(
        keyEvent("r", { ctrlKey: true, repeat: true }),
        "Mod+R",
        { mac: false },
      ),
    ).toBe(false);
    expect(
      matchesShortcutString(
        keyEvent("r", { ctrlKey: true, repeat: true }),
        "Mod+R",
        { mac: false, allowRepeat: true },
      ),
    ).toBe(true);
    expect(
      matchesParsedShortcut(
        keyEvent("r", { ctrlKey: true, defaultPrevented: true }),
        parseShortcut("Mod+R")!,
        { mac: false },
      ),
    ).toBe(false);

    // Modifier-only keys never yield a shortcut
    for (const modKey of ["Control", "Shift", "Alt", "Meta", "AltGraph"]) {
      expect(shortcutFromKeyboardEvent(keyEvent(modKey), false)).toBeNull();
    }
  });

  it("records portable Mod chords while keeping Ctrl+Tab as physical Ctrl", () => {
    const linuxCtrlR = shortcutFromKeyboardEvent(
      keyEvent("r", { code: "KeyR", ctrlKey: true }),
      false,
    );
    expect(linuxCtrlR && serializeShortcut(linuxCtrlR)).toBe("Mod+R");

    const macCmdR = shortcutFromKeyboardEvent(
      keyEvent("r", { code: "KeyR", metaKey: true }),
      true,
    );
    expect(macCmdR && serializeShortcut(macCmdR)).toBe("Mod+R");

    const macCtrlR = shortcutFromKeyboardEvent(
      keyEvent("r", { code: "KeyR", ctrlKey: true }),
      true,
    );
    expect(macCtrlR && serializeShortcut(macCtrlR)).toBe("Ctrl+R");

    const linuxCtrlTab = shortcutFromKeyboardEvent(
      keyEvent("Tab", { code: "Tab", ctrlKey: true }),
      false,
    );
    expect(linuxCtrlTab && serializeShortcut(linuxCtrlTab)).toBe("Ctrl+Tab");
  });
});
