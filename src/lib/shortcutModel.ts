export interface ParsedShortcut {
  /** Cross-platform primary modifier (Cmd on macOS, Ctrl on Windows/Linux). */
  mod: boolean;
  /** Physical Control modifier on all platforms (e.g., Ctrl+Tab). */
  ctrl: boolean;
  /** Alt / Option modifier. */
  alt: boolean;
  /** Shift modifier. */
  shift: boolean;
  /** Physical Meta / Command / Super modifier. */
  meta: boolean;
  /** Canonical normalized key token (e.g., "P", "Enter", "Comma", "F5", "ArrowLeft"). */
  key: ShortcutKeyToken;
}

export interface ResolvedModifiers {
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

export type ShortcutPlatform = "mac" | "other";

export type ShortcutKeyToken =
  | "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M"
  | "N" | "O" | "P" | "Q" | "R" | "S" | "T" | "U" | "V" | "W" | "X" | "Y" | "Z"
  | "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
  | "Numpad0" | "Numpad1" | "Numpad2" | "Numpad3" | "Numpad4"
  | "Numpad5" | "Numpad6" | "Numpad7" | "Numpad8" | "Numpad9"
  | "NumpadAdd" | "NumpadSubtract" | "NumpadMultiply" | "NumpadDivide"
  | "NumpadDecimal" | "NumpadEnter"
  | "F1" | "F2" | "F3" | "F4" | "F5" | "F6" | "F7" | "F8" | "F9" | "F10" | "F11" | "F12"
  | "Enter" | "Space" | "Escape" | "Tab" | "Backspace" | "Delete"
  | "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight"
  | "Home" | "End" | "PageUp" | "PageDown"
  | "Comma" | "Period" | "Slash" | "Backslash" | "Semicolon"
  | "Quote" | "BracketLeft" | "BracketRight" | "Minus" | "Equal" | "Backquote";

export const ALL_SHORTCUT_KEY_TOKENS: readonly ShortcutKeyToken[] = [
  "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M",
  "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
  "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
  "Numpad0", "Numpad1", "Numpad2", "Numpad3", "Numpad4",
  "Numpad5", "Numpad6", "Numpad7", "Numpad8", "Numpad9",
  "NumpadAdd", "NumpadSubtract", "NumpadMultiply", "NumpadDivide",
  "NumpadDecimal", "NumpadEnter",
  "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
  "Enter", "Space", "Escape", "Tab", "Backspace", "Delete",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Home", "End", "PageUp", "PageDown",
  "Comma", "Period", "Slash", "Backslash", "Semicolon",
  "Quote", "BracketLeft", "BracketRight", "Minus", "Equal", "Backquote",
] as const;

export const SHORTCUT_KEY_SET: ReadonlySet<string> = new Set(ALL_SHORTCUT_KEY_TOKENS);

export const FUNCTION_KEY_SET: ReadonlySet<string> = new Set([
  "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
]);

export const PRINTABLE_KEY_SET: ReadonlySet<string> = new Set([
  "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M",
  "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
  "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
  "Numpad0", "Numpad1", "Numpad2", "Numpad3", "Numpad4",
  "Numpad5", "Numpad6", "Numpad7", "Numpad8", "Numpad9",
  "NumpadAdd", "NumpadSubtract", "NumpadMultiply", "NumpadDivide", "NumpadDecimal",
  "Comma", "Period", "Slash", "Backslash", "Semicolon",
  "Quote", "BracketLeft", "BracketRight", "Minus", "Equal", "Backquote",
]);

export const MODIFIER_KEY_NAMES: ReadonlySet<string> = new Set([
  "Control",
  "Shift",
  "Alt",
  "Meta",
  "OS",
  "Super",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Fn",
  "FnLock",
  "Symbol",
  "SymbolLock",
  "Hyper",
]);

export function detectShortcutPlatform(
  nav: Pick<Navigator, "platform" | "userAgent"> | undefined =
    typeof navigator !== "undefined" ? navigator : undefined,
): ShortcutPlatform {
  if (!nav) return "other";
  const source = `${nav.platform ?? ""} ${nav.userAgent ?? ""}`;
  return /mac|iphone|ipad|ipod/i.test(source) ? "mac" : "other";
}

export function isMacShortcutPlatform(platform?: ShortcutPlatform): boolean {
  return (platform ?? detectShortcutPlatform()) === "mac";
}

/**
 * Resolve cross-platform modifiers into concrete physical flags for a platform.
 * On macOS: `Mod` -> `meta` (Command), `Ctrl` -> `ctrl` (Control).
 * On Windows/Linux: `Mod` -> `ctrl` (Control), `Meta` -> `meta` (Super/Win).
 */
export function resolveModifiersForPlatform(
  shortcut: Pick<ParsedShortcut, "mod" | "ctrl" | "alt" | "shift" | "meta">,
  mac = isMacShortcutPlatform(),
): ResolvedModifiers {
  return {
    ctrl: shortcut.ctrl || (!mac && shortcut.mod),
    meta: shortcut.meta || (mac && shortcut.mod),
    alt: shortcut.alt,
    shift: shortcut.shift,
  };
}

/**
 * Canonical platform-independent string representation used for storage & equality.
 * Modifier order is always: Mod -> Ctrl -> Alt -> Shift -> Meta -> Key.
 */
export function serializeShortcut(shortcut: ParsedShortcut): string {
  const parts: string[] = [];
  if (shortcut.mod) parts.push("Mod");
  if (shortcut.ctrl) parts.push("Ctrl");
  if (shortcut.alt) parts.push("Alt");
  if (shortcut.shift) parts.push("Shift");
  if (shortcut.meta) parts.push("Meta");
  parts.push(shortcut.key);
  return parts.join("+");
}

/**
 * Platform-resolved canonical fingerprint used for conflict & equivalence checks.
 * E.g. on Windows/Linux, `Mod+K` and `Ctrl+K` produce the exact same fingerprint.
 * On macOS, `Mod+K` and `Meta+K` match while `Ctrl+K` remains distinct.
 */
export function shortcutPlatformFingerprint(
  shortcut: ParsedShortcut,
  mac = isMacShortcutPlatform(),
): string {
  const resolved = resolveModifiersForPlatform(shortcut, mac);
  const parts: string[] = [];
  if (resolved.ctrl) parts.push("Ctrl");
  if (resolved.alt) parts.push("Alt");
  if (resolved.shift) parts.push("Shift");
  if (resolved.meta) parts.push("Meta");
  parts.push(shortcut.key);
  return parts.join("+");
}

const DISPLAY_KEY_OTHER: Partial<Record<ShortcutKeyToken, string>> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Escape: "Esc",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  NumpadAdd: "Num+",
  NumpadSubtract: "Num-",
  NumpadMultiply: "Num*",
  NumpadDivide: "Num/",
  NumpadDecimal: "Num.",
  NumpadEnter: "NumEnter",
  Numpad0: "Num0",
  Numpad1: "Num1",
  Numpad2: "Num2",
  Numpad3: "Num3",
  Numpad4: "Num4",
  Numpad5: "Num5",
  Numpad6: "Num6",
  Numpad7: "Num7",
  Numpad8: "Num8",
  Numpad9: "Num9",
};

const DISPLAY_KEY_MAC: Partial<Record<ShortcutKeyToken, string>> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Enter: "↵",
  Tab: "⇥",
  Backspace: "⌫",
  Delete: "⌦",
  Escape: "Esc",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  NumpadAdd: "Num+",
  NumpadSubtract: "Num-",
  NumpadMultiply: "Num*",
  NumpadDivide: "Num/",
  NumpadDecimal: "Num.",
  NumpadEnter: "Num↵",
  Numpad0: "Num0",
  Numpad1: "Num1",
  Numpad2: "Num2",
  Numpad3: "Num3",
  Numpad4: "Num4",
  Numpad5: "Num5",
  Numpad6: "Num6",
  Numpad7: "Num7",
  Numpad8: "Num8",
  Numpad9: "Num9",
};

export function formatParsedShortcut(
  shortcut: ParsedShortcut,
  mac = isMacShortcutPlatform(),
): string {
  const resolved = resolveModifiersForPlatform(shortcut, mac);
  if (mac) {
    // Apple HIG modifier symbol order: Control (⌃), Option (⌥), Shift (⇧), Command (⌘)
    const mods =
      (resolved.ctrl ? "⌃" : "") +
      (resolved.alt ? "⌥" : "") +
      (resolved.shift ? "⇧" : "") +
      (resolved.meta ? "⌘" : "");
    const keyLabel = DISPLAY_KEY_MAC[shortcut.key] ?? shortcut.key;
    return mods ? `${mods}${keyLabel}` : keyLabel;
  }
  const parts: string[] = [];
  if (resolved.ctrl) parts.push("Ctrl");
  if (resolved.alt) parts.push("Alt");
  if (resolved.shift) parts.push("Shift");
  if (resolved.meta) parts.push("Meta");
  parts.push(DISPLAY_KEY_OTHER[shortcut.key] ?? shortcut.key);
  return parts.join("+");
}

export function hasAnyModifier(
  shortcut: Pick<ParsedShortcut, "mod" | "ctrl" | "alt" | "shift" | "meta">,
): boolean {
  return shortcut.mod || shortcut.ctrl || shortcut.alt || shortcut.shift || shortcut.meta;
}

export function hasNonShiftModifier(
  shortcut: Pick<ParsedShortcut, "mod" | "ctrl" | "alt" | "meta">,
): boolean {
  return shortcut.mod || shortcut.ctrl || shortcut.alt || shortcut.meta;
}
