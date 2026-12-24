import {
  FUNCTION_KEY_SET,
  hasAnyModifier,
  hasNonShiftModifier,
  isMacShortcutPlatform,
  PRINTABLE_KEY_SET,
  resolveModifiersForPlatform,
  shortcutPlatformFingerprint,
  type ParsedShortcut,
} from "@/lib/shortcutModel";
import { extractKeyTokenFromEvent, parseShortcut } from "@/lib/shortcutParser";
import type {
  CommandContextId,
  CommandDefinition,
  CommandId,
  FocusedSurface,
} from "./commandTypes";

export const CONTEXT_LABELS: Readonly<Record<CommandContextId, string>> = {
  global: "Global",
  welcome: "Welcome",
  repository: "Repository",
  repoTabs: "Repository Tabs",
  commitGraph: "Commit History",
  graphSearch: "Commit Search",
  localChanges: "Local Changes",
  changesFileList: "Changes File List",
  stagedList: "Staged Files",
  unstagedList: "Unstaged Files",
  commitMessage: "Commit Message",
  diff: "Diff Viewer",
  diffLineSelection: "Diff Line Selection",
  fileHistory: "File History",
  blame: "Blame",
  conflictEditor: "Conflict Editor",
};

export const CONTEXT_SPECIFICITY: Readonly<Record<CommandContextId, number>> = {
  conflictEditor: 60,
  commitMessage: 55,
  graphSearch: 55,
  diffLineSelection: 50,
  stagedList: 45,
  unstagedList: 45,
  changesFileList: 40,
  diff: 40,
  blame: 40,
  commitGraph: 30,
  localChanges: 30,
  fileHistory: 30,
  repository: 20,
  repoTabs: 20,
  welcome: 15,
  global: 10,
};

export function maxContextSpecificity(contexts: readonly CommandContextId[]): number {
  let max = 0;
  for (const ctx of contexts) {
    const score = CONTEXT_SPECIFICITY[ctx] ?? 0;
    if (score > max) max = score;
  }
  return max;
}

export function formatContextList(contexts: readonly CommandContextId[]): string {
  if (contexts.length === 0) return "Global";
  return contexts.map((ctx) => CONTEXT_LABELS[ctx]).join(" · ");
}

const MUTUALLY_EXCLUSIVE_CONTEXTS: Readonly<
  Record<CommandContextId, readonly CommandContextId[]>
> = {
  global: [],
  welcome: [
    "repository",
    "repoTabs",
    "commitGraph",
    "graphSearch",
    "localChanges",
    "changesFileList",
    "stagedList",
    "unstagedList",
    "commitMessage",
    "diff",
    "diffLineSelection",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  repository: ["welcome"],
  repoTabs: ["welcome"],
  commitGraph: [
    "welcome",
    "localChanges",
    "changesFileList",
    "stagedList",
    "unstagedList",
    "commitMessage",
    "diffLineSelection",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  graphSearch: [
    "welcome",
    "localChanges",
    "changesFileList",
    "stagedList",
    "unstagedList",
    "commitMessage",
    "diff",
    "diffLineSelection",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  localChanges: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  changesFileList: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "commitMessage",
    "diffLineSelection",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  stagedList: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "unstagedList",
    "commitMessage",
    "diffLineSelection",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  unstagedList: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "stagedList",
    "commitMessage",
    "diffLineSelection",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  commitMessage: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "changesFileList",
    "stagedList",
    "unstagedList",
    "diff",
    "diffLineSelection",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  diff: ["welcome", "graphSearch", "commitMessage", "blame", "conflictEditor"],
  diffLineSelection: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "changesFileList",
    "stagedList",
    "unstagedList",
    "commitMessage",
    "fileHistory",
    "blame",
    "conflictEditor",
  ],
  fileHistory: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "localChanges",
    "changesFileList",
    "stagedList",
    "unstagedList",
    "commitMessage",
    "diffLineSelection",
    "conflictEditor",
  ],
  blame: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "localChanges",
    "changesFileList",
    "stagedList",
    "unstagedList",
    "commitMessage",
    "diff",
    "diffLineSelection",
    "conflictEditor",
  ],
  conflictEditor: [
    "welcome",
    "commitGraph",
    "graphSearch",
    "localChanges",
    "changesFileList",
    "stagedList",
    "unstagedList",
    "commitMessage",
    "diff",
    "diffLineSelection",
    "fileHistory",
    "blame",
  ],
};

function singleContextsOverlap(a: CommandContextId, b: CommandContextId): boolean {
  if (a === b) return true;
  if (MUTUALLY_EXCLUSIVE_CONTEXTS[a].includes(b)) return false;
  if (MUTUALLY_EXCLUSIVE_CONTEXTS[b].includes(a)) return false;
  return true;
}

/**
 * Returns `true` when two context lists can be active simultaneously.
 * Mutually exclusive views (such as `commitGraph` and `conflictEditor`, or
 * `stagedList` and `unstagedList`) safely reuse the same shortcut without conflict.
 */
export function contextsCanOverlap(
  contextsA: readonly CommandContextId[],
  contextsB: readonly CommandContextId[],
): boolean {
  for (const a of contextsA) {
    for (const b of contextsB) {
      if (singleContextsOverlap(a, b)) return true;
    }
  }
  return false;
}

export interface ShortcutValidationResult {
  status: "ok" | "warning" | "error";
  message: string | null;
}

const EDITABLE_ONLY_CONTEXTS: ReadonlySet<CommandContextId> = new Set([
  "commitMessage",
  "graphSearch",
  "conflictEditor",
]);

const STANDARD_EDITING_KEYS: ReadonlySet<string> = new Set(["C", "X", "V", "A", "Z", "Y"]);

/**
 * Validate whether a recorded or persisted shortcut is safe and supported for a command.
 */
export function validateShortcutForCommand(
  rawShortcut: string,
  command: Pick<CommandDefinition, "contexts" | "allowInEditable">,
  mac = isMacShortcutPlatform(),
): ShortcutValidationResult {
  const parsed = parseShortcut(rawShortcut);
  if (!parsed) {
    return {
      status: "error",
      message: "Unsupported or incomplete key combination.",
    };
  }

  const resolved = resolveModifiersForPlatform(parsed, mac);
  const anyMod = resolved.ctrl || resolved.meta || resolved.alt || resolved.shift;
  const nonShiftMod = resolved.ctrl || resolved.meta || resolved.alt;

  // Escape and Tab / Shift+Tab are reserved for dialog dismissal and focus navigation.
  if (parsed.key === "Escape" && !anyMod) {
    return {
      status: "error",
      message: "Escape alone is reserved for closing dialogs and cancelling input.",
    };
  }
  if (parsed.key === "Tab" && !nonShiftMod) {
    return {
      status: "error",
      message: "Tab and Shift+Tab are reserved for keyboard focus navigation.",
    };
  }

  // OS-reserved application/window close combinations.
  if (!mac && resolved.alt && !resolved.ctrl && !resolved.meta && parsed.key === "F4") {
    return {
      status: "error",
      message: "Alt+F4 is reserved by the operating system to close windows.",
    };
  }
  if (mac && resolved.meta && !resolved.ctrl && !resolved.alt && !resolved.shift) {
    if (parsed.key === "Q" || parsed.key === "H" || parsed.key === "M") {
      return {
        status: "error",
        message: `⌘${parsed.key} is reserved by macOS for system window management.`,
      };
    }
  }

  // Never allow bare or Shift-only printable keys (letters, digits, punctuation) as shortcuts.
  if (PRINTABLE_KEY_SET.has(parsed.key) && !nonShiftMod) {
    return {
      status: "error",
      message:
        "Single printable characters cannot be used without Ctrl, Alt, or Cmd modifiers.",
    };
  }

  const inEditableContext =
    command.contexts.some((ctx) => EDITABLE_ONLY_CONTEXTS.has(ctx)) ||
    (command.allowInEditable !== undefined && command.allowInEditable !== "none");

  // Bare editing/navigation keys would break typing inside text areas & CodeMirror.
  if (
    inEditableContext &&
    !nonShiftMod &&
    !FUNCTION_KEY_SET.has(parsed.key)
  ) {
    return {
      status: "error",
      message:
        "Commands active inside text or conflict editors require a modifier key (Ctrl/Alt/Cmd) or a Function key (F1–F12).",
    };
  }

  // Protect standard clipboard / select-all / undo shortcuts.
  const isPrimaryOnly =
    (mac ? resolved.meta && !resolved.ctrl : resolved.ctrl && !resolved.meta) &&
    !resolved.alt &&
    (!resolved.shift || parsed.key === "Z");
  if (isPrimaryOnly && STANDARD_EDITING_KEYS.has(parsed.key)) {
    if (inEditableContext) {
      return {
        status: "error",
        message: `Standard editing shortcut (${mac ? "⌘" : "Ctrl+"}${parsed.key}) cannot be overridden inside editors.`,
      };
    }
    return {
      status: "warning",
      message: `${mac ? "⌘" : "Ctrl+"}${parsed.key} is a standard text editing shortcut; it will remain disabled while typing in inputs or editors.`,
    };
  }

  // Warn when binding bare Space/Enter/Backspace/Delete to broad scopes.
  const isBroadScope = command.contexts.some(
    (ctx) => ctx === "global" || ctx === "repository" || ctx === "repoTabs",
  );
  if (
    isBroadScope &&
    !hasNonShiftModifier(parsed) &&
    !FUNCTION_KEY_SET.has(parsed.key)
  ) {
    if (
      parsed.key === "Space" ||
      parsed.key === "Enter" ||
      parsed.key === "Backspace" ||
      parsed.key === "Delete"
    ) {
      return {
        status: "warning",
        message: `Binding ${parsed.key} at a broad scope will not override focused inputs, buttons, or checkboxes.`,
      };
    }
  }

  if (!hasAnyModifier(parsed) && !FUNCTION_KEY_SET.has(parsed.key) && parsed.key !== "Space" && parsed.key !== "Enter") {
    return {
      status: "warning",
      message: `Unmodified ${parsed.key} may overlap with list navigation in some views.`,
    };
  }

  return { status: "ok", message: null };
}

export interface ShortcutConflict {
  commandId: CommandId;
  conflictingCommandId: CommandId;
  shortcut: string;
  fingerprint: string;
}

/**
 * Compute all active binding conflicts for a given platform and binding map.
 * Context-aware: commands with mutually exclusive contexts do not conflict.
 */
export function detectAllBindingConflicts(
  definitions: readonly CommandDefinition[],
  effectiveBindings: Readonly<Record<string, string | null>>,
  mac = isMacShortcutPlatform(),
): Map<CommandId, CommandId[]> {
  const byFingerprint = new Map<string, CommandDefinition[]>();

  for (const def of definitions) {
    const binding = effectiveBindings[def.id];
    if (!binding) continue;
    const parsed = parseShortcut(binding);
    if (!parsed) continue;
    const fp = shortcutPlatformFingerprint(parsed, mac);
    const list = byFingerprint.get(fp);
    if (list) list.push(def);
    else byFingerprint.set(fp, [def]);
  }

  const conflicts = new Map<CommandId, CommandId[]>();
  for (const group of byFingerprint.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i];
        const b = group[j];
        if (!contextsCanOverlap(a.contexts, b.contexts)) continue;
        const listA = conflicts.get(a.id) ?? [];
        listA.push(b.id);
        conflicts.set(a.id, listA);
        const listB = conflicts.get(b.id) ?? [];
        listB.push(a.id);
        conflicts.set(b.id, listB);
      }
    }
  }

  return conflicts;
}

/**
 * Find commands whose current binding would conflict with assigning `candidateShortcut`
 * to `targetCommand`.
 */
export function findConflictsForCandidate(
  targetCommand: CommandDefinition,
  candidateShortcut: string | null,
  definitions: readonly CommandDefinition[],
  effectiveBindings: Readonly<Record<string, string | null>>,
  mac = isMacShortcutPlatform(),
): CommandDefinition[] {
  if (!candidateShortcut) return [];
  const parsed = parseShortcut(candidateShortcut);
  if (!parsed) return [];
  const candidateFp = shortcutPlatformFingerprint(parsed, mac);

  const result: CommandDefinition[] = [];
  for (const other of definitions) {
    if (other.id === targetCommand.id) continue;
    const otherBinding = effectiveBindings[other.id];
    if (!otherBinding) continue;
    const otherParsed = parseShortcut(otherBinding);
    if (!otherParsed) continue;
    if (shortcutPlatformFingerprint(otherParsed, mac) !== candidateFp) continue;
    if (!contextsCanOverlap(targetCommand.contexts, other.contexts)) continue;
    result.push(other);
  }
  return result;
}

/**
 * Runtime non-rendering state updated by mounted feature surfaces
 * (conflict editor, diff viewer, shortcut recorder, command palette).
 * Keyed by repoId for repo-scoped surfaces so switching repositories never leaks stale metadata.
 */
export interface RepoRuntimeSurface {
  conflictPath: string | null;
  diffTargetKey: string | null;
  diffPatchId: string | null;
  diffSelectedLineCount: number;
  diffSelection: object | null;
  diffIsStaged: boolean;
  diffEditable: boolean;
}

const repoSurfaces = new Map<string, RepoRuntimeSurface>();
let shortcutRecorderCount = 0;
let commandPaletteOpenFlag = false;

function getOrCreateRepoSurface(repoId: string): RepoRuntimeSurface {
  let entry = repoSurfaces.get(repoId);
  if (!entry) {
    entry = {
      conflictPath: null,
      diffTargetKey: null,
      diffPatchId: null,
      diffSelectedLineCount: 0,
      diffSelection: null,
      diffIsStaged: false,
      diffEditable: false,
    };
    repoSurfaces.set(repoId, entry);
  }
  return entry;
}

export function updateRepoRuntimeSurface(
  repoId: string,
  patch: Partial<RepoRuntimeSurface>,
): void {
  const entry = getOrCreateRepoSurface(repoId);
  Object.assign(entry, patch);
}

export function clearRepoRuntimeSurface(repoId: string): void {
  repoSurfaces.delete(repoId);
}

export function getRepoRuntimeSurface(
  repoId: string | null | undefined,
): RepoRuntimeSurface | null {
  if (!repoId) return null;
  return repoSurfaces.get(repoId) ?? null;
}

export function acquireShortcutRecorderLock(): () => void {
  shortcutRecorderCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    shortcutRecorderCount = Math.max(0, shortcutRecorderCount - 1);
  };
}

export function isShortcutRecorderActive(): boolean {
  if (shortcutRecorderCount > 0) return true;
  if (typeof document !== "undefined") {
    return Boolean(document.querySelector('[data-tine-shortcut-recorder="true"]'));
  }
  return false;
}

export function setCommandPaletteOpenState(open: boolean): void {
  commandPaletteOpenFlag = open;
}

export function isCommandPaletteOpenState(): boolean {
  return commandPaletteOpenFlag;
}

export function __resetRuntimeSurfacesForTests(): void {
  repoSurfaces.clear();
  shortcutRecorderCount = 0;
  commandPaletteOpenFlag = false;
}

export interface DomTargetLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

function asDomTarget(target: EventTarget | null): DomTargetLike | null {
  if (!target || typeof target !== "object") return null;
  return target as DomTargetLike;
}

export function isEditableDomTarget(target: EventTarget | null): boolean {
  const el = asDomTarget(target);
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  if (tag === "input") {
    const type = el.type?.toLowerCase();
    // Non-text inputs (checkbox/radio/button/range) are interactive controls, not text editors.
    if (
      type === "checkbox" ||
      type === "radio" ||
      type === "button" ||
      type === "submit" ||
      type === "reset" ||
      type === "range"
    ) {
      return false;
    }
    return true;
  }
  if (tag === "textarea" || tag === "select") return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function") {
    return Boolean(
      el.closest(
        '.cm-editor, [contenteditable="true"], [contenteditable=""], [role="textbox"]',
      ),
    );
  }
  return false;
}

export function isNativeInteractiveControl(target: EventTarget | null): boolean {
  const el = asDomTarget(target);
  if (!el) return false;
  if (typeof el.closest === "function") {
    // Explicit custom list items handle Space/Enter through their own workflow semantics.
    if (
      el.closest(
        "[data-tine-changes-item], [data-tine-diff-row], [data-tine-graph-row]",
      )
    ) {
      // Still protect nested action buttons inside a row (e.g. discard / stage icon buttons).
      const tag = el.tagName?.toLowerCase();
      if (tag === "button" || tag === "a" || tag === "input") return true;
      return false;
    }
    if (
      el.closest(
        'button, a[href], summary, input, textarea, select, [role="button"], [role="checkbox"], [role="radio"], [role="tab"], [role="switch"], [role="menuitem"]',
      )
    ) {
      return true;
    }
  }
  const tag = el.tagName?.toLowerCase();
  return tag === "button" || tag === "a" || tag === "input" || tag === "select" || tag === "summary";
}

export function detectFocusedSurface(target: EventTarget | null): FocusedSurface {
  const el = asDomTarget(target);
  if (!el) return "none";

  if (typeof el.closest === "function") {
    if (el.closest('[data-tine-context="commit-message"]')) return "commitMessage";
    if (el.closest('[data-tine-context="graph-search"]')) return "graphSearch";
    if (el.closest('[data-tine-context="conflict-editor"]')) return "conflictEditor";
    if (el.closest('[data-tine-context="diff-viewer"]')) {
      return isEditableDomTarget(target) ? "editable" : "diffViewer";
    }
    if (el.closest('[data-tine-context="changes-file-list"]')) {
      return isNativeInteractiveControl(target) ? "nativeControl" : "changesFileList";
    }
    if (el.closest('[data-tine-context="commit-graph-list"]')) {
      return isNativeInteractiveControl(target) ? "nativeControl" : "commitGraphList";
    }
  }

  if (isEditableDomTarget(target)) return "editable";
  if (isNativeInteractiveControl(target)) return "nativeControl";
  return "none";
}

/**
 * Detect whether a modal dialog, confirmation dialog, or context menu is currently open.
 */
export function hasBlockingModalOrMenu(ignorePalette = false): boolean {
  if (typeof document === "undefined") return false;
  const selector = 'dialog[open], [role="dialog"][aria-modal="true"], [data-tine-modal="true"], [role="menu"]';
  if (!ignorePalette) return Boolean(document.querySelector(selector));
  return Array.from(document.querySelectorAll(selector)).some(
    (el) => !el.hasAttribute("data-tine-command-palette"),
  );
}

/**
 * Determine whether a shortcut chord is allowed to bypass editable-input protection
 * for a given command. Bare keys and standard text-editing shortcuts are never allowed
 * to hijack text inputs even on editable-allowed commands.
 */
export function canChordFireInEditable(
  parsed: ParsedShortcut,
  command: CommandDefinition,
  focusedSurface: FocusedSurface,
  hasConflictEditor: boolean,
  mac = isMacShortcutPlatform(),
): boolean {
  const allowance = command.allowInEditable ?? "none";
  if (allowance === "none") return false;

  // Match the specific allowed editable surface.
  if (allowance === "commitMessage" && focusedSurface !== "commitMessage") {
    return false;
  }
  if (allowance === "graphSearch" && focusedSurface !== "graphSearch") {
    return false;
  }
  if (allowance === "conflictEditor" && (!hasConflictEditor || focusedSurface !== "conflictEditor")) {
    return false;
  }

  // Even for editable-allowed commands, never hijack bare keys or standard Cut/Copy/Paste/Undo/SelectAll.
  const resolved = resolveModifiersForPlatform(parsed, mac);
  const nonShiftMod = resolved.ctrl || resolved.meta || resolved.alt;
  if (!nonShiftMod && !FUNCTION_KEY_SET.has(parsed.key)) {
    return false;
  }
  const isPrimaryOnly =
    (mac ? resolved.meta && !resolved.ctrl : resolved.ctrl && !resolved.meta) &&
    !resolved.alt &&
    (!resolved.shift || parsed.key === "Z");
  if (isPrimaryOnly && STANDARD_EDITING_KEYS.has(parsed.key)) {
    return false;
  }

  return true;
}

/** Wrap Tab inside the active dialog, including WebKitGTK's Shift+Tab events. */
export function trapCommandDialogTab(event: KeyboardEvent, dialog: HTMLElement | null) {
  if (!dialog || (extractKeyTokenFromEvent(event) !== "Tab" && event.keyCode !== 9)) return;
  const controls = dialog.querySelectorAll<HTMLElement>(
    'input:enabled, select:enabled, button:enabled:not([tabindex="-1"])',
  );
  if (!controls.length) return;
  const first = controls[0];
  const last = controls[controls.length - 1];
  const backward = event.shiftKey || event.key === "ISO_Left_Tab";
  if (document.activeElement === (backward ? first : last) ||
      document.activeElement === dialog || !dialog.contains(document.activeElement)) {
    event.preventDefault();
    (backward ? last : first).focus();
  }
}
