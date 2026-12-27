import { useEffect, useRef } from "react";
import { useHistoryStore } from "@/features/history/historyStore";
import { getCommandUnavailableReason, t } from "@/i18n";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useUiStore } from "@/stores/uiStore";
import {
  detectFocusedSurface,
  getRepoRuntimeSurface,
  hasBlockingModalOrMenu,
} from "./commandContext";
import {
  COMMAND_DEFINITION_MAP,
  COMMAND_DEFINITIONS,
} from "./commandDefinitions";
import type {
  CommandAvailability,
  CommandExecutionResult,
  CommandExecutionSnapshot,
  CommandId,
  CommandRuntimeHandler,
} from "./commandTypes";

interface HandlerEntry {
  readonly token: number;
  readonly handler: CommandRuntimeHandler;
}

const MAX_RECENT_COMMANDS = 10;

let nextToken = 1;
const handlerStacks = new Map<CommandId, HandlerEntry[]>();
let recentCommandIds: CommandId[] = [];
const registryListeners = new Set<() => void>();

function notifyRegistryChange(): void {
  for (const listener of registryListeners) {
    listener();
  }
}

export function subscribeCommandRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

/**
 * Register a runtime command handler. StrictMode-safe: each mount gets a unique
 * token and cleanup unregisters only its own token without clobbering newer mounts.
 */
export function registerCommandHandler(
  commandId: CommandId,
  handler: CommandRuntimeHandler,
): () => void {
  const token = nextToken++;
  const stack = handlerStacks.get(commandId) ?? [];
  stack.push({ token, handler });
  handlerStacks.set(commandId, stack);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = handlerStacks.get(commandId);
    if (!current) return;
    const next = current.filter((entry) => entry.token !== token);
    if (next.length === 0) {
      handlerStacks.delete(commandId);
    } else {
      handlerStacks.set(commandId, next);
    }
  };
}

/**
 * Resolve the active runtime handler for a command.
 * Suspended repositories never expose an active executable handler: any handler
 * bound to a non-null `repoId` is strictly ignored unless `handler.repoId === activeRepoId`.
 */
export function getActiveCommandHandler(
  commandId: CommandId,
  activeRepoId: string | null = useUiStore.getState().activeRepoId,
): CommandRuntimeHandler | null {
  const stack = handlerStacks.get(commandId);
  if (!stack || stack.length === 0) return null;

  // Prefer the most recently mounted handler matching the active repo (or app-wide `null`).
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const candidate = stack[i].handler;
    if (candidate.repoId === null || candidate.repoId === activeRepoId) {
      return candidate;
    }
  }
  return null;
}

export function evaluateCommandAvailability(
  commandId: CommandId,
  snapshot?: CommandExecutionSnapshot,
): CommandAvailability {
  const def = COMMAND_DEFINITION_MAP.get(commandId);
  if (!def) {
    return { enabled: false, reason: t("command.reason.unknownCommand") };
  }
  const repoId =
    snapshot !== undefined ? snapshot.repoId : useUiStore.getState().activeRepoId;
  const handler = getActiveCommandHandler(commandId, repoId);
  const fallbackReason =
    getCommandUnavailableReason(commandId) ??
    def.unavailableReason ??
    t("command.reason.unavailableInContext");
  if (!handler) {
    return {
      enabled: false,
      reason: fallbackReason,
    };
  }
  try {
    return handler.getAvailability(snapshot);
  } catch {
    return {
      enabled: false,
      reason: fallbackReason,
    };
  }
}

export function captureCommandSnapshot(
  activeElement: Element | null = typeof document !== "undefined"
    ? document.activeElement
    : null,
): CommandExecutionSnapshot {
  const ui = useUiStore.getState();
  const activeRepoId = ui.activeRepoId;
  const activeRepo =
    ui.openRepos.find((repo) => repo.repoId === activeRepoId) ?? null;
  const workspace = getWorkspaceOrDefault(ui.workspaces, activeRepoId);
  const historyState = useHistoryStore.getState();
  const historyWs = activeRepoId
    ? (historyState.entries[activeRepoId]?.workspace ?? null)
    : null;
  const surface = getRepoRuntimeSurface(activeRepoId);

  return {
    capturedAt: Date.now(),
    repoId: activeRepoId,
    repoRootPath: activeRepo?.info.rootPath ?? null,
    activeView: activeRepoId ? workspace.activeView : null,
    hasConflictEditor: Boolean(surface?.conflictPath),
    conflictPath: surface?.conflictPath ?? null,
    hasFileHistory: Boolean(historyWs && historyWs.repoId === activeRepoId),
    fileHistoryTab: historyWs?.activeTab ?? null,
    selectedCommitOid: workspace.selectedCommitOid,
    changesSelection: workspace.changesSelection
      ? { ...workspace.changesSelection }
      : null,
    diffTargetKey: surface?.diffTargetKey ?? null,
    diffPatchId: surface?.diffPatchId ?? null,
    diffSelectedLineCount: surface?.diffSelectedLineCount ?? 0,
    diffSelection: surface?.diffSelection ?? null,
    diffIsStaged: surface?.diffIsStaged ?? false,
    focusedSurface: detectFocusedSurface(activeElement),
    previousActiveElement:
      typeof HTMLElement !== "undefined" && activeElement instanceof HTMLElement
        ? activeElement
        : null,
  };
}

export function recordRecentCommand(commandId: CommandId): void {
  const def = COMMAND_DEFINITION_MAP.get(commandId);
  if (!def || !def.showInPalette) return;
  recentCommandIds = [
    commandId,
    ...recentCommandIds.filter((id) => id !== commandId),
  ].slice(0, MAX_RECENT_COMMANDS);
  notifyRegistryChange();
}

export function getRecentCommandIds(): readonly CommandId[] {
  return recentCommandIds;
}

export interface ExecuteCommandOptions {
  snapshot?: CommandExecutionSnapshot;
  /** Ignore only the palette itself until React unmounts it. */
  fromPalette?: boolean;
  onBlocked?: (reason: string) => void;
  onError?: (error: unknown) => void;
}

/**
 * Execute a registered command with live re-validation and stale-snapshot protection.
 */
export async function executeCommand(
  commandId: CommandId,
  options: ExecuteCommandOptions = {},
): Promise<CommandExecutionResult> {
  const def = COMMAND_DEFINITION_MAP.get(commandId);
  if (!def) {
    const reason = t("command.reason.unknownCommandWithId", { id: commandId });
    options.onBlocked?.(reason);
    return { ok: false, commandId, reason };
  }

  const { snapshot } = options;
  const ui = useUiStore.getState();
  const liveRepoId = ui.activeRepoId;

  // Guard against another modal taking control before execution.
  if (hasBlockingModalOrMenu(options.fromPalette)) {
    const reason = t("command.reason.closeActiveDialog");
    options.onBlocked?.(reason);
    return { ok: false, commandId, reason };
  }

  // Stale repository guard for Command Palette executions.
  if (snapshot) {
    const isRepoScoped = !def.contexts.includes("global") && !def.contexts.includes("welcome");
    if (isRepoScoped) {
      if (snapshot.repoId !== liveRepoId) {
        const reason = t("command.reason.activeRepoChanged");
        options.onBlocked?.(reason);
        return { ok: false, commandId, reason };
      }
      if (
        snapshot.repoId &&
        !ui.openRepos.some((repo) => repo.repoId === snapshot.repoId)
      ) {
        const reason = t("command.reason.targetRepoClosed");
        options.onBlocked?.(reason);
        return { ok: false, commandId, reason };
      }
      const liveSurface = getRepoRuntimeSurface(liveRepoId);
      if (snapshot.hasConflictEditor && liveSurface?.conflictPath !== snapshot.conflictPath) {
        const reason = t("command.reason.conflictFileChanged");
        options.onBlocked?.(reason);
        return { ok: false, commandId, reason };
      }
      if (def.affectsRepoState && snapshot.statusStillCurrent && !snapshot.statusStillCurrent()) {
        const reason = t("command.reason.repoStatusChanged");
        options.onBlocked?.(reason);
        return { ok: false, commandId, reason };
      }
      const lineAction = def.contexts.includes("diffLineSelection");
      if (
        (lineAction || commandId === "changes.stageSelected" || commandId === "changes.unstageSelected") &&
        ((liveSurface?.diffPatchId ?? null) !== snapshot.diffPatchId ||
          (liveSurface?.diffTargetKey ?? null) !== snapshot.diffTargetKey ||
          (lineAction && ((liveSurface?.diffSelection ?? null) !== snapshot.diffSelection ||
            liveSurface?.diffSelectedLineCount !== snapshot.diffSelectedLineCount)))
      ) {
        const reason = t("command.reason.diffChanged");
        options.onBlocked?.(reason);
        return { ok: false, commandId, reason };
      }
    }
  }

  const localizedUnavailable =
    getCommandUnavailableReason(commandId) ?? def.unavailableReason;

  const handler = getActiveCommandHandler(commandId, liveRepoId);
  if (!handler) {
    const reason =
      localizedUnavailable ?? t("command.reason.notAvailableRightNow");
    options.onBlocked?.(reason);
    return { ok: false, commandId, reason };
  }

  // Handler-specific stale snapshot validation.
  if (snapshot && handler.validateSnapshot) {
    const staleReason = handler.validateSnapshot(snapshot);
    if (staleReason) {
      options.onBlocked?.(staleReason);
      return { ok: false, commandId, reason: staleReason };
    }
  }

  // Re-verify live availability right before executing.
  const availability = handler.getAvailability(snapshot);
  if (!availability.enabled) {
    const reason =
      availability.reason ??
      localizedUnavailable ??
      t("palette.defaultUnavailable");
    options.onBlocked?.(reason);
    return { ok: false, commandId, reason };
  }

  try {
    await handler.execute(snapshot);
    recordRecentCommand(commandId);
    return { ok: true, commandId };
  } catch (err) {
    options.onError?.(err);
    return {
      ok: false,
      commandId,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export type ScopedCommandHandlerMap = Partial<
  Record<CommandId, Omit<CommandRuntimeHandler, "repoId">>
>;

/**
 * Register a map of runtime command handlers for the lifetime of a component.
 * Uses a ref so callbacks always read fresh React state without re-registering on every render
 * and without triggering Git queries or global store updates.
 */
export function useCommandHandlers(
  repoId: string | null,
  handlers: ScopedCommandHandlerMap,
  enabled = true,
): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  // Stable key of registered command IDs so StrictMode & re-renders never thrash registrations.
  const commandIdsKey = enabled
    ? (Object.keys(handlers) as CommandId[]).sort().join(",")
    : "";

  useEffect(() => {
    if (!enabled || !commandIdsKey) return;
    const ids = commandIdsKey.split(",") as CommandId[];
    const unregisters = ids.map((id) =>
      registerCommandHandler(id, {
        repoId,
        getAvailability: (snapshot) => {
          const current = handlersRef.current[id];
          if (!current) {
            return {
              enabled: false,
              reason:
                getCommandUnavailableReason(id) ??
                COMMAND_DEFINITION_MAP.get(id)?.unavailableReason ??
                t("common.unavailable"),
            };
          }
          return current.getAvailability(snapshot);
        },
        validateSnapshot: (snapshot) =>
          handlersRef.current[id]?.validateSnapshot?.(snapshot) ?? null,
        execute: (snapshot) => handlersRef.current[id]?.execute(snapshot),
      }),
    );

    return () => {
      for (const unregister of unregisters) unregister();
    };
  }, [commandIdsKey, enabled, repoId]);
}

export function getRegisteredHandlerCount(commandId?: CommandId): number {
  if (commandId) {
    return handlerStacks.get(commandId)?.length ?? 0;
  }
  let total = 0;
  for (const stack of handlerStacks.values()) {
    total += stack.length;
  }
  return total;
}

export function listAllCommandDefinitions() {
  return COMMAND_DEFINITIONS;
}

export function __resetCommandRegistryForTests(): void {
  handlerStacks.clear();
  recentCommandIds = [];
  nextToken = 1;
}
