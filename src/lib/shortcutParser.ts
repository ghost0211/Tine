import {
  formatParsedShortcut,
  isMacShortcutPlatform,
  MODIFIER_KEY_NAMES,
  serializeShortcut,
  SHORTCUT_KEY_SET,
  shortcutPlatformFingerprint,
  type ParsedShortcut,
  type ShortcutKeyToken,
} from "./shortcutModel";

const KEY_ALIASES: Readonly<Record<string, ShortcutKeyToken>> = {
  // Whitespace & control keys
  space: "Space",
  spacebar: "Space",
  " ": "Space",
  enter: "Enter",
  return: "Enter",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  iso_left_tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",

  // Navigation keys
  arrowup: "ArrowUp",
  up: "ArrowUp",
  arrowdown: "ArrowDown",
  down: "ArrowDown",
  arrowleft: "ArrowLeft",
  left: "ArrowLeft",
  arrowright: "ArrowRight",
  right: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",

  // Punctuation
  comma: "Comma",
  ",": "Comma",
  period: "Period",
  ".": "Period",
  slash: "Slash",
  "/": "Slash",
  backslash: "Backslash",
  "\\": "Backslash",
  semicolon: "Semicolon",
  ";": "Semicolon",
  quote: "Quote",
  "'": "Quote",
  bracketleft: "BracketLeft",
  "[": "BracketLeft",
  bracketright: "BracketRight",
  "]": "BracketRight",
  minus: "Minus",
  "-": "Minus",
  equal: "Equal",
  "=": "Equal",
  backquote: "Backquote",
  "`": "Backquote",

  // Numpad
  numpad0: "Numpad0",
  num0: "Numpad0",
  numpad1: "Numpad1",
  num1: "Numpad1",
  numpad2: "Numpad2",
  num2: "Numpad2",
  numpad3: "Numpad3",
  num3: "Numpad3",
  numpad4: "Numpad4",
  num4: "Numpad4",
  numpad5: "Numpad5",
  num5: "Numpad5",
  numpad6: "Numpad6",
  num6: "Numpad6",
  numpad7: "Numpad7",
  num7: "Numpad7",
  numpad8: "Numpad8",
  num8: "Numpad8",
  numpad9: "Numpad9",
  num9: "Numpad9",
  numpadadd: "NumpadAdd",
  "num+": "NumpadAdd",
  numpadsubtract: "NumpadSubtract",
  "num-": "NumpadSubtract",
  numpadmultiply: "NumpadMultiply",
  "num*": "NumpadMultiply",
  numpaddivide: "NumpadDivide",
  "num/": "NumpadDivide",
  numpaddecimal: "NumpadDecimal",
  "num.": "NumpadDecimal",
  numpadenter: "NumpadEnter",
  numenter: "NumpadEnter",
};

const CODE_TO_KEY_TOKEN: Readonly<Record<string, ShortcutKeyToken>> = {
  Space: "Space",
  Enter: "Enter",
  Escape: "Escape",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
  Backslash: "Backslash",
  Semicolon: "Semicolon",
  Quote: "Quote",
  BracketLeft: "BracketLeft",
  BracketRight: "BracketRight",
  Minus: "Minus",
  Equal: "Equal",
  Backquote: "Backquote",
  Numpad0: "Numpad0",
  Numpad1: "Numpad1",
  Numpad2: "Numpad2",
  Numpad3: "Numpad3",
  Numpad4: "Numpad4",
  Numpad5: "Numpad5",
  Numpad6: "Numpad6",
  Numpad7: "Numpad7",
  Numpad8: "Numpad8",
  Numpad9: "Numpad9",
  NumpadAdd: "NumpadAdd",
  NumpadSubtract: "NumpadSubtract",
  NumpadMultiply: "NumpadMultiply",
  NumpadDivide: "NumpadDivide",
  NumpadDecimal: "NumpadDecimal",
  NumpadEnter: "NumpadEnter",
};

export interface KeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
  defaultPrevented?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
  getModifierState?: (keyArg: "AltGraph") => boolean;
}

function normalizeKeyToken(raw: string): ShortcutKeyToken | null {
  const trimmed = raw === " " ? " " : raw.trim();
  if (!trimmed) return null;

  if (trimmed.length === 1) {
    if (trimmed >= "a" && trimmed <= "z") {
      return trimmed.toUpperCase() as ShortcutKeyToken;
    }
    if (trimmed >= "A" && trimmed <= "Z") {
      return trimmed as ShortcutKeyToken;
    }
    if (trimmed >= "0" && trimmed <= "9") {
      return trimmed as ShortcutKeyToken;
    }
  }

  const upper = trimmed.toUpperCase();
  if (/^F([1-9]|1[0-2])$/.test(upper)) {
    return upper as ShortcutKeyToken;
  }

  if (SHORTCUT_KEY_SET.has(trimmed)) {
    return trimmed as ShortcutKeyToken;
  }

  const lower = trimmed.toLowerCase();
  if (lower in KEY_ALIASES) {
    return KEY_ALIASES[lower];
  }

  return null;
}

/**
 * Parse a shortcut string into a normalized `ParsedShortcut`.
 * Accepts canonical tokens (`Mod+Shift+P`, `Mod+Comma`, `Ctrl+Tab`, `Alt+ArrowLeft`)
 * as well as friendly aliases (`Primary+Shift+p`, `Cmd+,`, `Alt+Left`, `Ctrl+Esc`).
 * Rejects modifier-only strings, empty segments, multi-key chords, and unknown tokens.
 */
export function parseShortcut(raw: string): ParsedShortcut | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;

  // Reject leading/trailing `+` or empty `++` segments (note: `Num+` is handled specially).
  const tokens: string[] = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    const rest = trimmed.slice(cursor);
    if (/^num\+(?:$|\+)/i.test(rest)) {
      tokens.push("Num+");
      cursor += 4;
      if (trimmed[cursor] === "+") cursor += 1;
      continue;
    }
    const nextPlus = trimmed.indexOf("+", cursor);
    if (nextPlus === -1) {
      tokens.push(trimmed.slice(cursor));
      break;
    }
    const segment = trimmed.slice(cursor, nextPlus);
    if (!segment.trim()) return null;
    tokens.push(segment);
    cursor = nextPlus + 1;
    if (cursor === trimmed.length) return null;
  }

  if (tokens.length === 0) return null;

  let mod = false;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let key: ShortcutKeyToken | null = null;

  for (const part of tokens) {
    const cleaned = part === " " ? " " : part.trim();
    const lower = cleaned.toLowerCase();
    switch (lower) {
      case "mod":
      case "primary":
        mod = true;
        break;
      case "ctrl":
      case "control":
        ctrl = true;
        break;
      case "alt":
      case "option":
      case "opt":
        alt = true;
        break;
      case "shift":
        shift = true;
        break;
      case "meta":
      case "cmd":
      case "command":
      case "super":
      case "win":
        meta = true;
        break;
      default: {
        if (key !== null) {
          // Reject multi-key chords like "A+B"
          return null;
        }
        const normalized = normalizeKeyToken(cleaned);
        if (!normalized) return null;
        key = normalized;
      }
    }
  }

  if (!key) return null;

  return { mod, ctrl, alt, shift, meta, key };
}

/**
 * Parse and re-serialize a shortcut string into its canonical persisted form.
 * Returns `null` for invalid or modifier-only strings.
 */
export function normalizeShortcutString(raw: string): string | null {
  const parsed = parseShortcut(raw);
  return parsed ? serializeShortcut(parsed) : null;
}

/**
 * Format a shortcut string for UI display on the given platform.
 * Returns `null` if `raw` is `null`, empty, or invalid.
 */
export function formatShortcut(
  raw: string | null | undefined,
  mac = isMacShortcutPlatform(),
): string | null {
  if (!raw) return null;
  const parsed = parseShortcut(raw);
  if (!parsed) return null;
  return formatParsedShortcut(parsed, mac);
}

/**
 * Check whether two shortcut strings resolve to the same physical chord on a platform.
 */
export function areShortcutsEquivalent(
  a: string | null | undefined,
  b: string | null | undefined,
  mac = isMacShortcutPlatform(),
): boolean {
  if (!a || !b) return false;
  const parsedA = parseShortcut(a);
  const parsedB = parseShortcut(b);
  if (!parsedA || !parsedB) return false;
  return (
    shortcutPlatformFingerprint(parsedA, mac) ===
    shortcutPlatformFingerprint(parsedB, mac)
  );
}

/**
 * Detect whether a keyboard event is an AltGraph character-composition press
 * (common on European Windows/Linux layouts where AltGr sets ctrlKey+altKey).
 */
export function isAltGraphEvent(event: KeyboardEventLike): boolean {
  if (event.key === "AltGraph") return true;
  if (typeof event.getModifierState === "function") {
    try {
      if (event.getModifierState("AltGraph")) return true;
    } catch {
      // Ignore synthetic event errors.
    }
  }
  return false;
}

/**
 * Detect whether a keyboard event is part of an active IME composition.
 */
export function isImeEvent(
  event: Pick<KeyboardEventLike, "key" | "isComposing" | "keyCode" | "nativeEvent">,
): boolean {
  return (
    Boolean(event.isComposing) ||
    Boolean(event.nativeEvent?.isComposing) ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229 ||
    event.key === "Process" ||
    event.key === "Dead"
  );
}

/**
 * Extract the canonical key token from a DOM `KeyboardEvent`.
 *
 * Hybrid semantic + physical fallback policy:
 * 1. Numpad keys (`code` starts with `Numpad`) stay distinct from top-row digits.
 * 2. Special & navigation keys (`Tab`, `ISO_Left_Tab`, `Enter`, `Space`, `F1`-`F12`,
 *    arrows, etc.) resolve semantically with `event.code` rescue (e.g. WebKit `ISO_Left_Tab`).
 * 3. ASCII letters (`a`-`z` / `A`-`Z`) follow character semantics (`event.key`) so
 *    Dvorak / AZERTY users keep layout-natural shortcuts, falling back to `event.code`
 *    (`KeyA`-`KeyZ`) when Alt/Option or a non-Latin keyboard layout emits a symbol/CJK char.
 * 4. Top-row digits and punctuation resolve via `event.code` first when present (avoiding
 *    Shift+symbol ambiguity like `Shift+1 -> !` and full-width CJK punctuation `，` -> `Comma`),
 *    falling back to `event.key` for synthetic events without `code`.
 */
export function extractKeyTokenFromEvent(
  event: KeyboardEventLike,
): ShortcutKeyToken | null {
  if (isImeEvent(event) || isAltGraphEvent(event)) return null;
  if (MODIFIER_KEY_NAMES.has(event.key)) return null;

  const code = event.code ?? "";
  const key = event.key ?? "";

  // 1. Numpad keys stay explicitly distinct from top-row digits and punctuation.
  if (code.startsWith("Numpad") && code in CODE_TO_KEY_TOKEN) {
    return CODE_TO_KEY_TOKEN[code];
  }

  // 2. Linux WebKitGTK emits ISO_Left_Tab (or Unidentified with code Tab) on Shift+Tab.
  if (key === "Tab" || key === "ISO_Left_Tab" || code === "Tab") {
    return "Tab";
  }

  // 3. Function keys F1-F12.
  if (/^F([1-9]|1[0-2])$/i.test(key)) {
    return key.toUpperCase() as ShortcutKeyToken;
  }
  if (/^F([1-9]|1[0-2])$/.test(code)) {
    return code as ShortcutKeyToken;
  }

  // 4. Special non-printable keys (semantic first, then code).
  if (key === " " || key === "Spacebar" || code === "Space") return "Space";
  if (key === "Enter" || code === "Enter") return "Enter";
  if (key === "Escape" || key === "Esc" || code === "Escape") return "Escape";
  if (key === "Backspace" || code === "Backspace") return "Backspace";
  if (key === "Delete" || key === "Del" || code === "Delete") return "Delete";
  if (
    key === "ArrowUp" ||
    key === "ArrowDown" ||
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "Home" ||
    key === "End" ||
    key === "PageUp" ||
    key === "PageDown"
  ) {
    return key;
  }
  if (code in CODE_TO_KEY_TOKEN) {
    const mapped = CODE_TO_KEY_TOKEN[code];
    // For punctuation codes (`Comma`, `Period`, etc.), `code` is stable across Shift
    // and IME full-width variants (`，` -> `Comma`).
    if (
      mapped === "ArrowUp" ||
      mapped === "ArrowDown" ||
      mapped === "ArrowLeft" ||
      mapped === "ArrowRight" ||
      mapped === "Home" ||
      mapped === "End" ||
      mapped === "PageUp" ||
      mapped === "PageDown" ||
      mapped === "Comma" ||
      mapped === "Period" ||
      mapped === "Slash" ||
      mapped === "Backslash" ||
      mapped === "Semicolon" ||
      mapped === "Quote" ||
      mapped === "BracketLeft" ||
      mapped === "BracketRight" ||
      mapped === "Minus" ||
      mapped === "Equal" ||
      mapped === "Backquote"
    ) {
      return mapped;
    }
  }

  // 5. Top-row digits: `Digit0`-`Digit9` works reliably even with Shift held.
  const digitCodeMatch = /^Digit([0-9])$/.exec(code);
  if (digitCodeMatch) {
    return digitCodeMatch[1] as ShortcutKeyToken;
  }

  // 6. ASCII letters: prefer `event.key` for keyboard-layout fidelity, fall back to `KeyA`-`KeyZ`.
  if (key.length === 1 && /^[a-zA-Z]$/.test(key)) {
    return key.toUpperCase() as ShortcutKeyToken;
  }
  const keyCodeMatch = /^Key([A-Z])$/.exec(code);
  if (keyCodeMatch) {
    return keyCodeMatch[1] as ShortcutKeyToken;
  }

  // 7. Synthetic events without `code`: fallback to `event.key` for digits and punctuation.
  return normalizeKeyToken(key);
}

/**
 * Convert a live DOM `KeyboardEvent` into a portable `ParsedShortcut` suitable for recording.
 * Maps the platform's primary modifier (`Ctrl` on Windows/Linux, `Cmd` on macOS) to `Mod`
 * except for `Ctrl+Tab` / `Ctrl+Shift+Tab`, which stay `Ctrl` across all platforms.
 */
export function shortcutFromKeyboardEvent(
  event: KeyboardEventLike,
  mac = isMacShortcutPlatform(),
): ParsedShortcut | null {
  const key = extractKeyTokenFromEvent(event);
  if (!key) return null;

  let mod = false;
  let ctrl = Boolean(event.ctrlKey);
  const alt = Boolean(event.altKey);
  const shift = Boolean(event.shiftKey);
  let meta = Boolean(event.metaKey);

  // Promote primary modifier to portable `Mod` (except Ctrl+Tab which is physical Ctrl everywhere).
  if (mac) {
    if (meta && !ctrl) {
      mod = true;
      meta = false;
    }
  } else if (ctrl && !meta && key !== "Tab") {
    mod = true;
    ctrl = false;
  }

  return { mod, ctrl, alt, shift, meta, key };
}
