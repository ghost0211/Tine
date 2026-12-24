import {
  isMacShortcutPlatform,
  resolveModifiersForPlatform,
  type ParsedShortcut,
} from "./shortcutModel";
import {
  extractKeyTokenFromEvent,
  isAltGraphEvent,
  isImeEvent,
  parseShortcut,
  type KeyboardEventLike,
} from "./shortcutParser";

export interface MatchShortcutOptions {
  mac?: boolean;
  /** Whether auto-repeated keydown events (`event.repeat === true`) are allowed. Defaults to `false`. */
  allowRepeat?: boolean;
}

/**
 * Match a DOM `KeyboardEvent` against a parsed shortcut using exact modifier
 * matching resolved for the active platform.
 */
export function matchesParsedShortcut(
  event: KeyboardEventLike,
  shortcut: ParsedShortcut,
  options: MatchShortcutOptions = {},
): boolean {
  if (event.defaultPrevented) return false;
  if (!options.allowRepeat && event.repeat) return false;
  if (isImeEvent(event) || isAltGraphEvent(event)) return false;

  const key = extractKeyTokenFromEvent(event);
  if (!key || key !== shortcut.key) return false;

  const mac = options.mac ?? isMacShortcutPlatform();
  const expected = resolveModifiersForPlatform(shortcut, mac);

  return (
    Boolean(event.ctrlKey) === expected.ctrl &&
    Boolean(event.metaKey) === expected.meta &&
    Boolean(event.altKey) === expected.alt &&
    Boolean(event.shiftKey) === expected.shift
  );
}

/**
 * Match a DOM `KeyboardEvent` against a canonical or alias shortcut string.
 */
export function matchesShortcutString(
  event: KeyboardEventLike,
  shortcutStr: string | null | undefined,
  options: MatchShortcutOptions = {},
): boolean {
  if (!shortcutStr) return false;
  const parsed = parseShortcut(shortcutStr);
  if (!parsed) return false;
  return matchesParsedShortcut(event, parsed, options);
}
