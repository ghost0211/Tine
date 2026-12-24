import { useHistoryStore } from "@/features/history/historyStore";
import {
  isMacShortcutPlatform,
  resolveModifiersForPlatform,
  type ParsedShortcut,
} from "@/lib/shortcutModel";
import { matchesParsedShortcut } from "@/lib/shortcutMatcher";
import {
  extractKeyTokenFromEvent,
  isAltGraphEvent,
  isImeEvent,
  parseShortcut,
  type KeyboardEventLike,
} from "@/lib/shortcutParser";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import {
  canChordFireInEditable,
  detectFocusedSurface,
  getRepoRuntimeSurface,
  hasBlockingModalOrMenu,
  isCommandPaletteOpenState,
  isEditableDomTarget,
  isNativeInteractiveControl,
  isShortcutRecorderActive,
  maxContextSpecificity,
} from "./commandContext";
import { COMMAND_DEFINITIONS } from "./commandDefinitions";
import { executeCommand, getActiveCommandHandler } from "./commandRegistry";
import type {
  CommandContextId,
  CommandDefinition,
  CommandId,
  FocusedSurface,
} from "./commandTypes";

export interface DispatchEnvironment {
  activeRepoId: string | null;
  openRepoCount: number;
  activeView: "graph" | "changes" | null;
  hasConflictEditor: boolean;
  hasFileHistory: boolean;
  fileHistoryTab: string | null;
  changesSection: "staged" | "unstaged" | "untracked" | null;
  diffEditable: boolean;
  diffSelectedLineCount: number;
  settingsOpen: boolean;
  quickSwitcherOpen: boolean;
  commandPaletteOpen: boolean;
  shortcutRecorderActive: boolean;
  modalOrMenuOpen: boolean;
  editableTarget: boolean;
  nativeControlTarget: boolean;
  focusedSurface: FocusedSurface;
  mac: boolean;
}

export interface DispatchResolution {
  /** Whether the browser/WebView default should be prevented and propagation stopped. */
  intercept: boolean;
  /** Command chosen for execution, or `null` if blocked / unmatched. */
  commandId: CommandId | null;
  /** Diagnostic reason when intercepted or blocked without executing. */
  blockedBy?: "ime" | "recorder" | "modal" | "palette" | "editable" | "nativeControl" | "unavailable";
}

/**
 * Compute the set of currently active command contexts from live workspace state.
 */
export function computeActiveContexts(env: DispatchEnvironment): Set<CommandContextId> {
  const active = new Set<CommandContextId>(["global"]);

  if (!env.activeRepoId) {
    active.add("welcome");
    return active;
  }

  active.add("repository");
  if (env.openRepoCount > 0) {
    active.add("repoTabs");
  }

  if (env.hasFileHistory) {
    active.add("fileHistory");
    if (env.fileHistoryTab === "blame") {
      active.add("blame");
    } else if (env.fileHistoryTab === "changes") {
      active.add("diff");
    }
    return active;
  }

  if (env.hasConflictEditor) {
    active.add("conflictEditor");
    return active;
  }

  if (env.activeView === "graph") {
    active.add("commitGraph");
    if (env.focusedSurface === "graphSearch") {
      active.add("graphSearch");
    }
    active.add("diff");
    return active;
  }

  if (env.activeView === "changes") {
    active.add("localChanges");
    if (env.focusedSurface === "commitMessage") {
      active.add("commitMessage");
    } else if (env.focusedSurface === "diffViewer") {
      active.add("diff");
      if (env.diffEditable && env.diffSelectedLineCount > 0) {
        active.add("diffLineSelection");
      }
    } else if (env.focusedSurface === "changesFileList") {
      active.add("changesFileList");
      if (env.changesSection === "staged") {
        active.add("stagedList");
      } else if (
        env.changesSection === "unstaged" ||
        env.changesSection === "untracked"
      ) {
        active.add("unstagedList");
      }
      active.add("diff");
    }
  }

  return active;
}

/**
 * Keys that would trigger unwanted browser/WebView or background side effects
 * (like page reload, save-page dialog, or leaked conflict saves) if allowed to pass
 * through while a modal dialog is open and focus has moved to non-editable chrome.
 */
function shouldSuppressBrowserDefaultInModal(
  event: KeyboardEventLike,
  mac: boolean,
): boolean {
  const key = extractKeyTokenFromEvent(event);
  if (!key) return false;
  // Function keys F5 (reload) and F7 (caret browsing / conflict nav) never belong to modal text inputs.
  if (key === "F5" || key === "F7") return true;

  const primary = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!primary || event.altKey) return false;
  // Block Save (Mod+S / Mod+Shift+S), Reload (Mod+R), Print (Mod+P), Find (Mod+F) in modals.
  if (key === "S" || key === "R" || key === "P" || key === "F") return true;
  return false;
}

/**
 * Pure resolution engine implementing the 8-layer shortcut priority model:
 * 1. IME / AltGraph / already-prevented events -> pass through untouched.
 * 2. Shortcut Recorder active -> never dispatch app commands.
 * 3. Top-level modal dialogs (Settings, Confirmations, etc.) -> block all background commands,
 *    suppress browser defaults like F5 / Mod+S / Mod+R. Never fall back to lower contexts!
 * 4. Command Palette / Quick Switcher / Context Menus -> block all background commands.
 * 5. Editable inputs & CodeMirror -> block unless command explicitly permits that editable surface.
 * 6. Native controls (buttons, checkboxes, links) -> protect bare Space / Enter.
 * 7. Most-specific active feature context wins (higher specificity beats lower specificity).
 * 8. If a higher-specificity active context claims the chord (even if currently busy/disabled),
 *    never fall back to a lower-specificity command on the same chord!
 */
export function resolveKeydownCommand(
  event: KeyboardEventLike,
  env: DispatchEnvironment,
  effectiveBindings: Readonly<Record<string, string | null>>,
  definitions: readonly CommandDefinition[] = COMMAND_DEFINITIONS,
): DispatchResolution {
  // Layer 1: IME, AltGraph, already handled
  if (event.defaultPrevented || isImeEvent(event) || isAltGraphEvent(event)) {
    return { intercept: false, commandId: null, blockedBy: "ime" };
  }

  // Layer 2: Shortcut recorder owns all keyboard input
  if (env.shortcutRecorderActive) {
    return { intercept: false, commandId: null, blockedBy: "recorder" };
  }

  // Layer 3 & 4: Modals, Settings, QuickSwitcher, Command Palette, Context Menus
  if (
    env.settingsOpen ||
    env.quickSwitcherOpen ||
    env.commandPaletteOpen ||
    env.modalOrMenuOpen
  ) {
    const suppress = shouldSuppressBrowserDefaultInModal(event, env.mac);
    return {
      intercept: suppress,
      commandId: null,
      blockedBy:
        env.commandPaletteOpen || env.quickSwitcherOpen ? "palette" : "modal",
    };
  }

  // Never let a removed/blocked refresh binding reload the entire WebView.
  const key = extractKeyTokenFromEvent(event);
  // Bare activation keys belong to the focused button or checkbox, even
  // when the previous file selection is still visible.
  if (env.nativeControlTarget && (key === "Space" || key === "Enter") &&
      !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    return { intercept: false, commandId: null, blockedBy: "nativeControl" };
  }
  const preventReload = key === "F5" ||
    (key === "R" && !event.altKey && (env.mac ? event.metaKey : event.ctrlKey));
  const activeContexts = computeActiveContexts(env);
  const candidates: Array<{
    def: CommandDefinition;
    parsed: ParsedShortcut;
    specificity: number;
  }> = [];

  for (const def of definitions) {
    const binding = effectiveBindings[def.id];
    if (!binding) continue;
    const parsed = parseShortcut(binding);
    if (!parsed) continue;
    if (!matchesParsedShortcut(event, parsed, { mac: env.mac, allowRepeat: false })) {
      continue;
    }

    // Check whether at least one of this command's contexts is currently active.
    const matchingContexts = def.contexts.filter((ctx) => activeContexts.has(ctx));
    if (matchingContexts.length === 0) continue;

    candidates.push({
      def,
      parsed,
      specificity: maxContextSpecificity(matchingContexts),
    });
  }

  if (candidates.length === 0) {
    // Also suppress repeated keydown for bound mutating/app shortcuts so holding Space/Enter/F5
    // doesn't trigger browser scrolling or duplicate actions!
    if (event.repeat) {
      for (const def of definitions) {
        const binding = effectiveBindings[def.id];
        if (!binding) continue;
        const parsed = parseShortcut(binding);
        if (!parsed) continue;
        if (!matchesParsedShortcut(event, parsed, { mac: env.mac, allowRepeat: true })) {
          continue;
        }
        const matchingContexts = def.contexts.filter((ctx) => activeContexts.has(ctx));
        if (matchingContexts.length === 0) continue;
        if (
          env.editableTarget &&
          !canChordFireInEditable(
            parsed,
            def,
            env.focusedSurface,
            env.hasConflictEditor,
            env.mac,
          )
        ) {
          continue;
        }
        return { intercept: true, commandId: null, blockedBy: "unavailable" };
      }
    }
    return { intercept: preventReload, commandId: null };
  }

  // Sort by highest specificity first (stable order otherwise).
  candidates.sort((a, b) => b.specificity - a.specificity);

  // Evaluate the highest-specificity matching candidate(s) first.
  // Never fall back from a blocked high-priority context to a lower-priority command.
  const topSpecificity = candidates[0].specificity;
  const topCandidates = candidates.filter((c) => c.specificity === topSpecificity);

  // Imported bindings may collide on a different platform. Never choose
  // between equally specific actions based on registration order.
  if (topCandidates.length > 1) {
    return { intercept: preventReload || !env.editableTarget, commandId: null, blockedBy: "unavailable" };
  }

  for (const candidate of topCandidates) {
    // Layer 5: Editable input / CodeMirror protection.
    if (env.editableTarget) {
      if (
        !canChordFireInEditable(
          candidate.parsed,
          candidate.def,
          env.focusedSurface,
          env.hasConflictEditor,
          env.mac,
        )
      ) {
        continue;
      }
    }

    const resolved = resolveModifiersForPlatform(candidate.parsed, env.mac);
    // Verify a live runtime handler exists and is available.
    const handler = getActiveCommandHandler(candidate.def.id, env.activeRepoId);
    if (!handler) continue;
    const availability = handler.getAvailability();
    if (!availability.enabled) {
      // High-specificity active context matched this chord (e.g., Ctrl+Enter in Commit Message
      // while message is empty, or Space on a busy file list): consume the event cleanly
      // if it is a modified shortcut or commit/conflict shortcut so browser default doesn't leak,
      // and do NOT fall back to lower-priority commands!
      const suppressUnavailable =
        resolved.ctrl ||
        resolved.meta ||
        resolved.alt ||
        candidate.parsed.key === "F5" ||
        candidate.parsed.key === "F7" ||
        candidate.parsed.key === "Space";
      return {
        intercept: suppressUnavailable,
        commandId: null,
        blockedBy: "unavailable",
      };
    }

    return {
      intercept: true,
      commandId: candidate.def.id,
    };
  }

  return {
    intercept: preventReload,
    commandId: null,
    blockedBy: env.editableTarget ? "editable" : "unavailable",
  };
}

export function readLiveDispatchEnvironment(
  target: EventTarget | null,
  mac = isMacShortcutPlatform(),
): DispatchEnvironment {
  const ui = useUiStore.getState();
  const settings = useSettingsStore.getState();
  const activeRepoId = ui.activeRepoId;
  const workspace = getWorkspaceOrDefault(ui.workspaces, activeRepoId);
  const historyState = useHistoryStore.getState();
  const historyWs = activeRepoId
    ? (historyState.entries[activeRepoId]?.workspace ?? null)
    : null;
  const surface = getRepoRuntimeSurface(activeRepoId);

  return {
    activeRepoId,
    openRepoCount: ui.openRepos.length,
    activeView: activeRepoId ? workspace.activeView : null,
    hasConflictEditor: Boolean(surface?.conflictPath),
    hasFileHistory: Boolean(historyWs && historyWs.repoId === activeRepoId),
    fileHistoryTab: historyWs?.activeTab ?? null,
    changesSection: workspace.changesSelection?.section ?? null,
    diffEditable: Boolean(surface?.diffEditable),
    diffSelectedLineCount: surface?.diffSelectedLineCount ?? 0,
    settingsOpen: settings.settingsOpen,
    quickSwitcherOpen: ui.quickSwitcherOpen,
    commandPaletteOpen: ui.commandPaletteOpen || isCommandPaletteOpenState(),
    shortcutRecorderActive: isShortcutRecorderActive(),
    modalOrMenuOpen: hasBlockingModalOrMenu(),
    editableTarget: isEditableDomTarget(target),
    nativeControlTarget: isNativeInteractiveControl(target),
    focusedSurface: detectFocusedSurface(target),
    mac,
  };
}

let activeDispatcherRefs = 0;
let activeDispatcherCleanup: (() => void) | null = null;

/**
 * Attach the single application-wide keydown listener (capture phase).
 * Ref-counted so React StrictMode double mounts never install duplicate listeners.
 */
export function attachGlobalCommandDispatcher(options?: {
  onError?: (error: unknown) => void;
}): () => void {
  activeDispatcherRefs += 1;
  if (activeDispatcherRefs === 1 && !activeDispatcherCleanup) {
    const onKeyDown = (event: KeyboardEvent) => {
      const env = readLiveDispatchEnvironment(event.target);
      const effectiveBindings = useSettingsStore.getState().effectiveShortcuts;
      const resolution = resolveKeydownCommand(event, env, effectiveBindings);

      if (resolution.intercept) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (resolution.commandId) {
        void executeCommand(resolution.commandId, {
          onError: options?.onError,
        });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    activeDispatcherCleanup = () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeDispatcherRefs = Math.max(0, activeDispatcherRefs - 1);
    if (activeDispatcherRefs === 0 && activeDispatcherCleanup) {
      activeDispatcherCleanup();
      activeDispatcherCleanup = null;
    }
  };
}

export function getActiveDispatcherCount(): number {
  return activeDispatcherRefs;
}
