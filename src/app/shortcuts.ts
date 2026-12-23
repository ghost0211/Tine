export interface ShortcutEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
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
  | { type: "open-repo" };

function hasPrimaryModifier(event: ShortcutEventLike): boolean {
  return event.ctrlKey || event.metaKey;
}

/**
 * Resolve Tine's global repository shortcuts while preserving focused editors,
 * open modal dialogs and the quick switcher's own keyboard handling.
 */
export function matchAppShortcut(
  event: ShortcutEventLike,
  context: ShortcutContext,
): AppShortcutAction | null {
  if (event.isComposing || event.repeat) return null;
  if (context.quickSwitcherOpen || context.modalOpen) return null;
  if (context.editable) return null;
  if (event.altKey) return null;
  if (!hasPrimaryModifier(event)) return null;

  const key = event.key;
  if (key === "Tab" || key === "ISO_Left_Tab" || event.code === "Tab") {
    return event.shiftKey ? { type: "prev-tab" } : { type: "next-tab" };
  }
  if (event.shiftKey) return null;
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
