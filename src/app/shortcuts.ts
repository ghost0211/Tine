export interface ShortcutEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
}

export interface ShortcutContext {
  editable: boolean;
  modalOpen: boolean;
  quickSwitcherOpen: boolean;
  repoCount: number;
}

export type AppShortcutAction =
  | { type: "next-tab" }
  | { type: "prev-tab" }
  | { type: "close-tab" }
  | { type: "activate-tab"; index: number }
  | { type: "quick-switcher" }
  | { type: "open-repo" }
  | { type: "open-settings" };

function hasPrimaryModifier(event: ShortcutEventLike): boolean {
  return event.ctrlKey || event.metaKey;
}

// Clicking non-interactive dialog content may move focus to document.body.
// Block these window-level actions independently of the focused element.
export function blocksBackgroundShortcut(event: ShortcutEventLike): boolean {
  if (event.key === "F5" || event.key === "F7") return true;
  return hasPrimaryModifier(event) && ["s", "f"].includes(event.key.toLowerCase());
}

export function isMacPlatform(
  nav: Pick<Navigator, "platform" | "userAgent"> | undefined =
    typeof navigator !== "undefined" ? navigator : undefined,
): boolean {
  if (!nav) return false;
  const source = `${nav.platform ?? ""} ${nav.userAgent ?? ""}`;
  return /mac|iphone|ipad|ipod/i.test(source);
}

export function formatPrimaryShortcut(
  keyLabel: string,
  mac = isMacPlatform(),
): string {
  return mac ? `⌘${keyLabel}` : `Ctrl+${keyLabel}`;
}

/**
 * Resolve Tine's global application and repository shortcuts while preserving
 * focused editors, open modal dialogs, context menus, IME composition, and
 * the quick switcher's own keyboard handling.
 */
export function matchAppShortcut(
  event: ShortcutEventLike,
  context: ShortcutContext,
): AppShortcutAction | null {
  if (event.isComposing || event.keyCode === 229 || event.repeat) return null;
  if (context.quickSwitcherOpen || context.modalOpen) return null;
  if (context.editable) return null;
  if (event.altKey) return null;
  if (!hasPrimaryModifier(event)) return null;

  const key = event.key;
  if (key === "Tab" || key === "ISO_Left_Tab" || event.code === "Tab") {
    return event.shiftKey ? { type: "prev-tab" } : { type: "next-tab" };
  }
  if (event.shiftKey) return null;
  if (key === "," || event.code === "Comma") {
    return { type: "open-settings" };
  }
  const lower = key.toLowerCase();
  if (lower === "k") return { type: "quick-switcher" };
  if (lower === "o") return { type: "open-repo" };
  if (lower === "w") return { type: "close-tab" };
  if (/^[1-9]$/.test(key)) {
    const index = Number(key) - 1;
    if (index < context.repoCount) return { type: "activate-tab", index };
  }
  return null;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = element.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (element.isContentEditable) return true;
  if (typeof element.closest === "function") {
    return Boolean(
      element.closest(
        '.cm-editor, [contenteditable="true"], [contenteditable=""], [role="textbox"]',
      ),
    );
  }
  return false;
}

export function hasOpenModal(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      'dialog[open], [role="dialog"][aria-modal="true"], [data-tine-modal="true"], [role="menu"]',
    ),
  );
}
