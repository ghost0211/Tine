import { create } from "zustand";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ALL_COMMAND_IDS,
  COMMAND_DEFINITION_MAP,
  isKnownCommandId,
} from "@/commands/commandDefinitions";
import { validateShortcutForCommand } from "@/commands/commandContext";
import type { CommandId } from "@/commands/commandTypes";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  appearanceEqual,
  computeEffectiveShortcuts,
  defaultAppearanceSettings,
  defaultShortcutSettings,
  normalizeAppearanceSettings,
  normalizeShortcutSettings,
  shortcutsEqual,
  validateAppearanceSettings,
  validateShortcutBindings,
} from "@/lib/settingsModel";
import { isMacShortcutPlatform } from "@/lib/shortcutModel";
import { formatShortcut, normalizeShortcutString } from "@/lib/shortcutParser";
import {
  applyAppearanceToDocument,
  detectMediaSystemTheme,
  resolveEffectiveTheme,
  subscribeSystemTheme,
} from "@/lib/theme";
import type {
  AppSettingsState,
  AppearanceSettings,
  ResolvedTheme,
  ShortcutSettings,
  ThemeMode,
} from "@/lib/types";

export type SettingsCategoryId =
  | "appearance"
  | "code"
  | "general"
  | "shortcuts"
  | "language"
  | "git"
  | "diff"
  | "updates"
  | "diagnostics";

export type SettingsSaveStatus = "idle" | "saving" | "saved" | "error";

export interface SettingsPersistenceAdapter {
  isDesktop: () => boolean;
  getAppSettings: (reload?: boolean) => Promise<AppSettingsState>;
  updateAppearanceSettings: (
    appearance: AppearanceSettings,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetAppearanceSettings: (clientSeq?: number) => Promise<AppSettingsState>;
  updateShortcutSettings?: (
    shortcuts: Pick<ShortcutSettings, "bindings">,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetShortcutSettings?: (
    commandIds?: readonly string[],
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  syncWindowTheme: (
    theme: ThemeMode,
  ) => Promise<{ systemTheme: ResolvedTheme | null }>;
}

const defaultAdapter: SettingsPersistenceAdapter = {
  isDesktop: () => ipc.isDesktop(),
  getAppSettings: (reload = false) => ipc.getAppSettings(reload),
  updateAppearanceSettings: (appearance, clientSeq) =>
    ipc.updateAppearanceSettings(appearance, clientSeq),
  resetAppearanceSettings: (clientSeq) =>
    ipc.resetAppearanceSettings(clientSeq),
  updateShortcutSettings: (shortcuts, clientSeq) =>
    ipc.updateShortcutSettings(shortcuts, clientSeq),
  resetShortcutSettings: (commandIds, clientSeq) =>
    ipc.resetShortcutSettings(commandIds, clientSeq),
  syncWindowTheme: (theme) => ipc.syncWindowTheme(theme),
};

interface SettingsStoreState {
  persisted: AppearanceSettings;
  appearance: AppearanceSettings;
  persistedShortcuts: ShortcutSettings;
  shortcuts: ShortcutSettings;
  effectiveShortcuts: Record<CommandId, string | null>;
  systemTheme: ResolvedTheme;
  resolvedTheme: ResolvedTheme;
  loaded: boolean;
  loading: boolean;
  revision: number;
  canSave: boolean;
  saveDisabledReason: string | null;
  loadNotice: string | null;
  appearanceSaveStatus: SettingsSaveStatus;
  appearanceSaveError: string | null;
  shortcutsSaveStatus: SettingsSaveStatus;
  shortcutsSaveError: string | null;
  saveStatus: SettingsSaveStatus;
  saveError: string | null;
  settingsOpen: boolean;
  activeCategory: SettingsCategoryId;

  loadSettings: (options?: { reload?: boolean }) => Promise<void>;
  updateAppearance: (
    patch: Partial<AppearanceSettings>,
    options?: { debounceMs?: number },
  ) => void;
  setTheme: (theme: ThemeMode) => void;
  resetAppearance: () => Promise<void>;
  setCommandShortcut: (
    commandId: CommandId,
    shortcut: string,
    options?: { unbindCommandIds?: readonly CommandId[] },
  ) => void;
  clearCommandShortcut: (commandId: CommandId) => void;
  resetCommandShortcut: (
    commandId: CommandId,
    options?: { unbindCommandIds?: readonly CommandId[] },
  ) => void;
  resetAllShortcuts: () => Promise<void>;
  retrySave: () => Promise<void>;
  revertToPersisted: () => void;
  revertAppearanceToPersisted: () => void;
  revertShortcutsToPersisted: () => void;
  setSystemTheme: (next: ResolvedTheme) => void;
  openSettings: (category?: SettingsCategoryId) => void;
  closeSettings: () => void;
  setActiveCategory: (category: SettingsCategoryId) => void;
  clearLoadNotice: () => void;
  flushPendingSave: () => Promise<void>;
}

let adapter: SettingsPersistenceAdapter = defaultAdapter;

// Shared monotonic sequence sent to Rust across ALL settings partitions.
let dispatchSeq = 0;

// Independent per-partition edit trackers coordinated by a single save queue.
let appearanceEditSeq = 0;
let appearancePersistedSeq = 0;
let appearancePending: "update" | "reset" | null = null;
let appearanceTimer: ReturnType<typeof setTimeout> | null = null;

let shortcutsEditSeq = 0;
let shortcutsPersistedSeq = 0;
let shortcutsPending: "update" | "reset" | null = null;
let shortcutsTimer: ReturnType<typeof setTimeout> | null = null;

let inFlightPromise: Promise<void> | null = null;
let windowSyncSeq = 0;
let syncingWindowOverride = false;
let systemThemeUnsubscribe: (() => void) | null = null;
let systemThemeSubscriberCount = 0;

function clearAppearanceTimer() {
  if (appearanceTimer !== null) {
    clearTimeout(appearanceTimer);
    appearanceTimer = null;
  }
}

function clearShortcutsTimer() {
  if (shortcutsTimer !== null) {
    clearTimeout(shortcutsTimer);
    shortcutsTimer = null;
  }
}

function deriveAggregateSaveState(
  appearanceStatus: SettingsSaveStatus,
  appearanceError: string | null,
  shortcutsStatus: SettingsSaveStatus,
  shortcutsError: string | null,
): { saveStatus: SettingsSaveStatus; saveError: string | null } {
  // Never allow one partition's success to mask the other partition's failure.
  if (appearanceStatus === "error" || shortcutsStatus === "error") {
    const messages = [appearanceError, shortcutsError].filter(
      (msg): msg is string => Boolean(msg),
    );
    const unique = [...new Set(messages)];
    return {
      saveStatus: "error",
      saveError: unique.length > 0 ? unique.join(" ") : "Failed to save settings.",
    };
  }
  if (appearanceStatus === "saving" || shortcutsStatus === "saving") {
    return { saveStatus: "saving", saveError: null };
  }
  if (appearanceStatus === "saved" || shortcutsStatus === "saved") {
    return { saveStatus: "saved", saveError: null };
  }
  return { saveStatus: "idle", saveError: null };
}

function setPartitionSaveState(patch: {
  appearanceSaveStatus?: SettingsSaveStatus;
  appearanceSaveError?: string | null;
  shortcutsSaveStatus?: SettingsSaveStatus;
  shortcutsSaveError?: string | null;
}) {
  useSettingsStore.setState((state) => {
    const aStatus = patch.appearanceSaveStatus ?? state.appearanceSaveStatus;
    const aError =
      patch.appearanceSaveError !== undefined
        ? patch.appearanceSaveError
        : state.appearanceSaveError;
    const sStatus = patch.shortcutsSaveStatus ?? state.shortcutsSaveStatus;
    const sError =
      patch.shortcutsSaveError !== undefined
        ? patch.shortcutsSaveError
        : state.shortcutsSaveError;
    return {
      appearanceSaveStatus: aStatus,
      appearanceSaveError: aError,
      shortcutsSaveStatus: sStatus,
      shortcutsSaveError: sError,
      ...deriveAggregateSaveState(aStatus, aError, sStatus, sError),
    };
  });
}

async function syncNativeWindowTheme(
  mode: ThemeMode,
  previousMode: ThemeMode | null,
): Promise<void> {
  if (!adapter.isDesktop()) return;
  if (previousMode === null && mode === "system") return;
  const seq = ++windowSyncSeq;
  const isFixedOverride = mode !== "system";
  syncingWindowOverride = isFixedOverride;
  try {
    const result = await adapter.syncWindowTheme(mode);
    if (seq !== windowSyncSeq) return;
    if (mode === "system") {
      await new Promise<void>((resolve) => {
        if (
          typeof window !== "undefined" &&
          typeof window.requestAnimationFrame === "function"
        ) {
          window.requestAnimationFrame(() => resolve());
        } else {
          setTimeout(resolve, 0);
        }
      });
      if (seq !== windowSyncSeq) return;
      const currentMode = useSettingsStore.getState().appearance.theme;
      if (currentMode === "system") {
        const mediaTheme = detectMediaSystemTheme();
        const nextSystem =
          typeof window !== "undefined" && typeof window.matchMedia === "function"
            ? mediaTheme
            : (result.systemTheme ?? mediaTheme);
        useSettingsStore.getState().setSystemTheme(nextSystem);
      }
    }
  } catch {
    // Native titlebar sync is best-effort; CSS theme remains fully functional.
  } finally {
    if (seq === windowSyncSeq && isFixedOverride) {
      syncingWindowOverride = false;
    }
  }
}

function hasReadyPendingWork(): boolean {
  return (
    (appearancePending !== null && appearanceTimer === null) ||
    (shortcutsPending !== null && shortcutsTimer === null)
  );
}

async function processAppearanceSave(): Promise<void> {
  const mode = appearancePending;
  appearancePending = null;
  if (!mode) return;

  const capturedEditSeq = appearanceEditSeq;
  const targetAppearance = { ...useSettingsStore.getState().appearance };

  const validationError = validateAppearanceSettings(targetAppearance);
  if (validationError) {
    setPartitionSaveState({
      appearanceSaveStatus: "error",
      appearanceSaveError: validationError,
    });
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    const reason =
      useSettingsStore.getState().saveDisabledReason ??
      "Saving settings is currently disabled.";
    setPartitionSaveState({
      appearanceSaveStatus: "error",
      appearanceSaveError: reason,
    });
    return;
  }

  setPartitionSaveState({
    appearanceSaveStatus: "saving",
    appearanceSaveError: null,
  });

  if (!adapter.isDesktop()) {
    appearancePersistedSeq = Math.max(appearancePersistedSeq, capturedEditSeq);
    const isLatest =
      appearanceEditSeq === capturedEditSeq && appearancePending === null;
    useSettingsStore.setState((state) => {
      const aStatus: SettingsSaveStatus = isLatest ? "saved" : "saving";
      return {
        persisted: targetAppearance,
        revision: state.revision + 1,
        appearanceSaveStatus: aStatus,
        appearanceSaveError: null,
        ...deriveAggregateSaveState(
          aStatus,
          null,
          state.shortcutsSaveStatus,
          state.shortcutsSaveError,
        ),
      };
    });
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset"
        ? await adapter.resetAppearanceSettings(clientSeq)
        : await adapter.updateAppearanceSettings(targetAppearance, clientSeq);
    const savedAppearance = normalizeAppearanceSettings(
      response.settings.appearance,
    );
    const savedShortcuts = normalizeShortcutSettings(
      response.settings.shortcuts,
    );
    appearancePersistedSeq = Math.max(appearancePersistedSeq, capturedEditSeq);

    const isLatestAppearance =
      appearanceEditSeq === capturedEditSeq && appearancePending === null;

    useSettingsStore.setState((state) => {
      const nextAppearance = isLatestAppearance
        ? savedAppearance
        : state.appearance;
      const nextResolved = resolveEffectiveTheme(
        nextAppearance.theme,
        state.systemTheme,
      );
      if (isLatestAppearance) {
        applyAppearanceToDocument(nextAppearance, nextResolved);
      }
      // Never overwrite an active/pending shortcuts preview from an appearance save response.
      const syncShortcutsPersisted =
        shortcutsPending === null &&
        shortcutsTimer === null &&
        state.shortcutsSaveStatus !== "saving" &&
        state.shortcutsSaveStatus !== "error";
      const aStatus: SettingsSaveStatus = isLatestAppearance
        ? "saved"
        : "saving";
      return {
        persisted: savedAppearance,
        appearance: nextAppearance,
        resolvedTheme: nextResolved,
        ...(syncShortcutsPersisted
          ? { persistedShortcuts: savedShortcuts }
          : {}),
        revision: response.revision,
        canSave: response.canSave,
        saveDisabledReason: response.saveDisabledReason,
        appearanceSaveStatus: aStatus,
        appearanceSaveError: null,
        ...deriveAggregateSaveState(
          aStatus,
          null,
          state.shortcutsSaveStatus,
          state.shortcutsSaveError,
        ),
      };
    });
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (appearanceEditSeq === capturedEditSeq) {
      setPartitionSaveState({
        appearanceSaveStatus: "error",
        appearanceSaveError: appErr.message,
      });
    }
  }
}

async function processShortcutsSave(): Promise<void> {
  const mode = shortcutsPending;
  shortcutsPending = null;
  if (!mode) return;

  const capturedEditSeq = shortcutsEditSeq;
  const targetBindings = { ...useSettingsStore.getState().shortcuts.bindings };

  const validationError = validateShortcutBindings(targetBindings);
  if (validationError) {
    setPartitionSaveState({
      shortcutsSaveStatus: "error",
      shortcutsSaveError: validationError,
    });
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    const reason =
      useSettingsStore.getState().saveDisabledReason ??
      "Saving settings is currently disabled.";
    setPartitionSaveState({
      shortcutsSaveStatus: "error",
      shortcutsSaveError: reason,
    });
    return;
  }

  setPartitionSaveState({
    shortcutsSaveStatus: "saving",
    shortcutsSaveError: null,
  });

  if (!adapter.isDesktop() || !adapter.updateShortcutSettings) {
    shortcutsPersistedSeq = Math.max(shortcutsPersistedSeq, capturedEditSeq);
    const isLatest =
      shortcutsEditSeq === capturedEditSeq && shortcutsPending === null;
    useSettingsStore.setState((state) => {
      const sStatus: SettingsSaveStatus = isLatest ? "saved" : "saving";
      return {
        persistedShortcuts: { bindings: targetBindings },
        revision: state.revision + 1,
        shortcutsSaveStatus: sStatus,
        shortcutsSaveError: null,
        ...deriveAggregateSaveState(
          state.appearanceSaveStatus,
          state.appearanceSaveError,
          sStatus,
          null,
        ),
      };
    });
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset" && adapter.resetShortcutSettings
        ? await adapter.resetShortcutSettings(ALL_COMMAND_IDS, clientSeq)
        : await adapter.updateShortcutSettings(
            { bindings: targetBindings },
            clientSeq,
          );
    const savedShortcuts = normalizeShortcutSettings(
      response.settings.shortcuts,
    );
    const savedAppearance = normalizeAppearanceSettings(
      response.settings.appearance,
    );
    shortcutsPersistedSeq = Math.max(shortcutsPersistedSeq, capturedEditSeq);

    const isLatestShortcuts =
      shortcutsEditSeq === capturedEditSeq && shortcutsPending === null;

    useSettingsStore.setState((state) => {
      const nextShortcuts = isLatestShortcuts ? savedShortcuts : state.shortcuts;
      const syncAppearancePersisted =
        appearancePending === null &&
        appearanceTimer === null &&
        state.appearanceSaveStatus !== "saving" &&
        state.appearanceSaveStatus !== "error";
      const sStatus: SettingsSaveStatus = isLatestShortcuts
        ? "saved"
        : "saving";
      return {
        persistedShortcuts: savedShortcuts,
        shortcuts: nextShortcuts,
        effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
        ...(syncAppearancePersisted ? { persisted: savedAppearance } : {}),
        revision: response.revision,
        canSave: response.canSave,
        saveDisabledReason: response.saveDisabledReason,
        shortcutsSaveStatus: sStatus,
        shortcutsSaveError: null,
        ...deriveAggregateSaveState(
          state.appearanceSaveStatus,
          state.appearanceSaveError,
          sStatus,
          null,
        ),
      };
    });
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (shortcutsEditSeq === capturedEditSeq) {
      setPartitionSaveState({
        shortcutsSaveStatus: "error",
        shortcutsSaveError: appErr.message,
      });
    }
  }
}

async function drainSaveQueue(): Promise<void> {
  if (inFlightPromise) {
    await inFlightPromise;
    if (hasReadyPendingWork()) {
      await drainSaveQueue();
    }
    return;
  }

  const run = async () => {
    while (hasReadyPendingWork()) {
      if (appearancePending !== null && appearanceTimer === null) {
        await processAppearanceSave();
      }
      if (shortcutsPending !== null && shortcutsTimer === null) {
        await processShortcutsSave();
      }
    }
  };

  inFlightPromise = run().finally(() => {
    inFlightPromise = null;
    if (hasReadyPendingWork()) {
      void drainSaveQueue();
    }
  });
  await inFlightPromise;
}

function enqueueAppearanceSave(mode: "update" | "reset", debounceMs = 0): void {
  appearancePending = mode;
  clearAppearanceTimer();
  if (debounceMs > 0) {
    setPartitionSaveState({
      appearanceSaveStatus: "saving",
      appearanceSaveError: null,
    });
    appearanceTimer = setTimeout(() => {
      appearanceTimer = null;
      void drainSaveQueue();
    }, debounceMs);
  } else {
    void drainSaveQueue();
  }
}

function enqueueShortcutsSave(mode: "update" | "reset", debounceMs = 0): void {
  shortcutsPending = mode;
  clearShortcutsTimer();
  if (debounceMs > 0) {
    setPartitionSaveState({
      shortcutsSaveStatus: "saving",
      shortcutsSaveError: null,
    });
    shortcutsTimer = setTimeout(() => {
      shortcutsTimer = null;
      void drainSaveQueue();
    }, debounceMs);
  } else {
    void drainSaveQueue();
  }
}

function cloneBindings(
  bindings: Readonly<Record<string, string | null>>,
): Record<string, string | null> {
  return { ...bindings };
}

const initialSystemTheme = detectMediaSystemTheme();
const initialAppearance = defaultAppearanceSettings();
const initialShortcuts = defaultShortcutSettings();

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  persisted: initialAppearance,
  appearance: initialAppearance,
  persistedShortcuts: initialShortcuts,
  shortcuts: initialShortcuts,
  effectiveShortcuts: computeEffectiveShortcuts(initialShortcuts),
  systemTheme: initialSystemTheme,
  resolvedTheme: resolveEffectiveTheme(
    initialAppearance.theme,
    initialSystemTheme,
  ),
  loaded: false,
  loading: false,
  revision: 0,
  canSave: true,
  saveDisabledReason: null,
  loadNotice: null,
  appearanceSaveStatus: "idle",
  appearanceSaveError: null,
  shortcutsSaveStatus: "idle",
  shortcutsSaveError: null,
  saveStatus: "idle",
  saveError: null,
  settingsOpen: false,
  activeCategory: "appearance",

  loadSettings: async (options) => {
    const reload = options?.reload ?? false;
    if (get().loading && !reload) return;
    set({ loading: true });

    const currentSystem = detectMediaSystemTheme();
    if (!adapter.isDesktop()) {
      const appearance = get().loaded
        ? get().appearance
        : defaultAppearanceSettings();
      const shortcuts = get().loaded
        ? get().shortcuts
        : defaultShortcutSettings();
      const resolvedTheme = resolveEffectiveTheme(
        appearance.theme,
        currentSystem,
      );
      applyAppearanceToDocument(appearance, resolvedTheme);
      set({
        persisted: appearance,
        appearance,
        persistedShortcuts: shortcuts,
        shortcuts,
        effectiveShortcuts: computeEffectiveShortcuts(shortcuts),
        systemTheme: currentSystem,
        resolvedTheme,
        loaded: true,
        loading: false,
        canSave: true,
        saveDisabledReason: null,
        loadNotice: null,
      });
      return;
    }

    try {
      const state = await adapter.getAppSettings(reload);
      // WebView reloads reset JS globals while the Rust store stays alive.
      dispatchSeq = Math.max(dispatchSeq, state.lastClientSeq);
      const appearance = normalizeAppearanceSettings(state.settings.appearance);
      const shortcuts = normalizeShortcutSettings(state.settings.shortcuts);
      const effectiveShortcuts = computeEffectiveShortcuts(shortcuts);
      const ignored = Object.entries(shortcuts.bindings)
        .filter(([id, value]) => isKnownCommandId(id) && effectiveShortcuts[id] !== value)
        .map(([id]) => id);
      const nativeOsTheme =
        state.systemTheme === "dark" || state.systemTheme === "light"
          ? state.systemTheme
          : null;
      const effectiveSystemTheme: ResolvedTheme =
        appearance.theme !== "system" && nativeOsTheme
          ? nativeOsTheme
          : currentSystem;
      const resolvedTheme = resolveEffectiveTheme(
        appearance.theme,
        effectiveSystemTheme,
      );
      applyAppearanceToDocument(appearance, resolvedTheme);
      set({
        persisted: appearance,
        appearance,
        persistedShortcuts: shortcuts,
        shortcuts,
        effectiveShortcuts,
        systemTheme: effectiveSystemTheme,
        resolvedTheme,
        loaded: true,
        loading: false,
        revision: state.revision,
        canSave: state.canSave,
        saveDisabledReason: state.saveDisabledReason,
        loadNotice: ignored.length
          ? [state.notice, `Unsupported shortcuts reverted to defaults: ${ignored.join(", ")}.`].filter(Boolean).join(" ")
          : state.notice,
        appearanceSaveStatus: "idle",
        appearanceSaveError: null,
        shortcutsSaveStatus: "idle",
        shortcutsSaveError: null,
        saveStatus: "idle",
        saveError: null,
      });
      if (appearance.theme !== "system") {
        void syncNativeWindowTheme(appearance.theme, null);
      }
    } catch (err) {
      const appErr = normalizeAppError(err);
      const fallback = defaultAppearanceSettings();
      const fallbackShortcuts = defaultShortcutSettings();
      const resolvedTheme = resolveEffectiveTheme(fallback.theme, currentSystem);
      applyAppearanceToDocument(fallback, resolvedTheme);
      set({
        persisted: fallback,
        appearance: fallback,
        persistedShortcuts: fallbackShortcuts,
        shortcuts: fallbackShortcuts,
        effectiveShortcuts: computeEffectiveShortcuts(fallbackShortcuts),
        systemTheme: currentSystem,
        resolvedTheme,
        loaded: true,
        loading: false,
        canSave: false,
        saveDisabledReason: appErr.message,
        loadNotice: `Failed to load application settings: ${appErr.message}. Using defaults.`,
        appearanceSaveStatus: "idle",
        appearanceSaveError: null,
        shortcutsSaveStatus: "idle",
        shortcutsSaveError: null,
        saveStatus: "idle",
        saveError: null,
      });
    }
  },

  updateAppearance: (patch, options) => {
    const state = get();
    const previousMode = state.appearance.theme;
    const next: AppearanceSettings = {
      ...state.appearance,
      ...patch,
    };
    const validationError = validateAppearanceSettings(next);
    if (validationError) {
      setPartitionSaveState({
        appearanceSaveStatus: "error",
        appearanceSaveError: validationError,
      });
      return;
    }
    if (
      appearanceEqual(state.appearance, next) &&
      state.appearanceSaveStatus !== "error"
    ) {
      return;
    }

    appearanceEditSeq += 1;
    const resolvedTheme = resolveEffectiveTheme(next.theme, state.systemTheme);
    applyAppearanceToDocument(next, resolvedTheme);
    set((current) => ({
      appearance: next,
      resolvedTheme,
      appearanceSaveError: null,
      ...deriveAggregateSaveState(
        current.appearanceSaveStatus === "error"
          ? "idle"
          : current.appearanceSaveStatus,
        null,
        current.shortcutsSaveStatus,
        current.shortcutsSaveError,
      ),
    }));
    if (next.theme !== previousMode) {
      void syncNativeWindowTheme(next.theme, previousMode);
    }
    enqueueAppearanceSave("update", options?.debounceMs ?? 0);
  },

  setTheme: (theme) => {
    get().updateAppearance({ theme }, { debounceMs: 0 });
  },

  resetAppearance: async () => {
    const state = get();
    const previousMode = state.appearance.theme;
    const defaults = defaultAppearanceSettings();
    appearanceEditSeq += 1;
    const resolvedTheme = resolveEffectiveTheme(
      defaults.theme,
      state.systemTheme,
    );
    applyAppearanceToDocument(defaults, resolvedTheme);
    set({
      appearance: defaults,
      resolvedTheme,
    });
    if (defaults.theme !== previousMode) {
      void syncNativeWindowTheme(defaults.theme, previousMode);
    }
    enqueueAppearanceSave("reset", 0);
    await drainSaveQueue();
  },

  setCommandShortcut: (commandId, shortcut, options) => {
    const def = COMMAND_DEFINITION_MAP.get(commandId);
    if (!def || !def.allowCustomShortcut) return;
    const canonical = normalizeShortcutString(shortcut);
    if (!canonical || validateShortcutForCommand(canonical, def).status === "error") {
      setPartitionSaveState({
        shortcutsSaveStatus: "error",
        shortcutsSaveError: `Invalid shortcut '${shortcut}'.`,
      });
      return;
    }

    const state = get();
    const nextBindings = cloneBindings(state.shortcuts.bindings);
    if (canonical === def.defaultShortcut) {
      delete nextBindings[commandId];
    } else {
      nextBindings[commandId] = canonical;
    }

    // Atomically unbind conflicting commands in the same persistence update.
    for (const otherId of options?.unbindCommandIds ?? []) {
      if (otherId === commandId) continue;
      const otherDef = COMMAND_DEFINITION_MAP.get(otherId);
      if (!otherDef) continue;
      if (otherDef.defaultShortcut === null) {
        delete nextBindings[otherId];
      } else {
        nextBindings[otherId] = null;
      }
    }

    const nextShortcuts: ShortcutSettings = { bindings: nextBindings };
    if (
      shortcutsEqual(state.shortcuts, nextShortcuts) &&
      state.shortcutsSaveStatus !== "error"
    ) {
      return;
    }

    shortcutsEditSeq += 1;
    set({
      shortcuts: nextShortcuts,
      effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
    });
    enqueueShortcutsSave("update", 0);
  },

  clearCommandShortcut: (commandId) => {
    const def = COMMAND_DEFINITION_MAP.get(commandId);
    if (!def || !def.allowCustomShortcut) return;

    const state = get();
    const nextBindings = cloneBindings(state.shortcuts.bindings);
    if (def.defaultShortcut === null) {
      delete nextBindings[commandId];
    } else {
      nextBindings[commandId] = null;
    }

    const nextShortcuts: ShortcutSettings = { bindings: nextBindings };
    if (
      shortcutsEqual(state.shortcuts, nextShortcuts) &&
      state.shortcutsSaveStatus !== "error"
    ) {
      return;
    }

    shortcutsEditSeq += 1;
    set({
      shortcuts: nextShortcuts,
      effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
    });
    enqueueShortcutsSave("update", 0);
  },

  resetCommandShortcut: (commandId, options) => {
    const def = COMMAND_DEFINITION_MAP.get(commandId);
    if (!def) return;

    const state = get();
    const nextBindings = cloneBindings(state.shortcuts.bindings);
    delete nextBindings[commandId];

    for (const otherId of options?.unbindCommandIds ?? []) {
      if (otherId === commandId) continue;
      const otherDef = COMMAND_DEFINITION_MAP.get(otherId);
      if (!otherDef) continue;
      if (otherDef.defaultShortcut === null) {
        delete nextBindings[otherId];
      } else {
        nextBindings[otherId] = null;
      }
    }

    const nextShortcuts: ShortcutSettings = { bindings: nextBindings };
    if (
      shortcutsEqual(state.shortcuts, nextShortcuts) &&
      state.shortcutsSaveStatus !== "error"
    ) {
      return;
    }

    shortcutsEditSeq += 1;
    set({
      shortcuts: nextShortcuts,
      effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
    });
    enqueueShortcutsSave("update", 0);
  },

  resetAllShortcuts: async () => {
    const state = get();
    // Preserve unrecognized future command IDs while restoring all known commands to defaults.
    const nextBindings: Record<string, string | null> = {};
    for (const [id, value] of Object.entries(state.shortcuts.bindings)) {
      if (!isKnownCommandId(id)) {
        nextBindings[id] = value;
      }
    }
    const nextShortcuts: ShortcutSettings = { bindings: nextBindings };
    shortcutsEditSeq += 1;
    set({
      shortcuts: nextShortcuts,
      effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
    });
    enqueueShortcutsSave("reset", 0);
    await drainSaveQueue();
  },

  retrySave: async () => {
    clearAppearanceTimer();
    clearShortcutsTimer();
    const state = get();
    const retryAppearance =
      state.appearanceSaveStatus === "error" ||
      !appearanceEqual(state.appearance, state.persisted);
    const retryShortcuts =
      state.shortcutsSaveStatus === "error" ||
      !shortcutsEqual(state.shortcuts, state.persistedShortcuts);

    if (retryAppearance) {
      appearanceEditSeq += 1;
      appearancePending = "update";
    }
    if (retryShortcuts) {
      shortcutsEditSeq += 1;
      shortcutsPending = "update";
    }
    if (!retryAppearance && !retryShortcuts) {
      appearanceEditSeq += 1;
      appearancePending = "update";
    }
    await drainSaveQueue();
  },

  revertAppearanceToPersisted: () => {
    clearAppearanceTimer();
    appearancePending = null;
    const state = get();
    const previousMode = state.appearance.theme;
    const restored = { ...state.persisted };
    appearanceEditSeq += 1;
    appearancePersistedSeq = appearanceEditSeq;
    const resolvedTheme = resolveEffectiveTheme(
      restored.theme,
      state.systemTheme,
    );
    applyAppearanceToDocument(restored, resolvedTheme);
    set((current) => ({
      appearance: restored,
      resolvedTheme,
      appearanceSaveStatus: "idle",
      appearanceSaveError: null,
      ...deriveAggregateSaveState(
        "idle",
        null,
        current.shortcutsSaveStatus,
        current.shortcutsSaveError,
      ),
    }));
    if (restored.theme !== previousMode) {
      void syncNativeWindowTheme(restored.theme, previousMode);
    }
  },

  revertShortcutsToPersisted: () => {
    clearShortcutsTimer();
    shortcutsPending = null;
    const state = get();
    const restored: ShortcutSettings = {
      bindings: cloneBindings(state.persistedShortcuts.bindings),
    };
    shortcutsEditSeq += 1;
    shortcutsPersistedSeq = shortcutsEditSeq;
    set((current) => ({
      shortcuts: restored,
      effectiveShortcuts: computeEffectiveShortcuts(restored),
      shortcutsSaveStatus: "idle",
      shortcutsSaveError: null,
      ...deriveAggregateSaveState(
        current.appearanceSaveStatus,
        current.appearanceSaveError,
        "idle",
        null,
      ),
    }));
  },

  revertToPersisted: () => {
    get().revertAppearanceToPersisted();
    get().revertShortcutsToPersisted();
  },

  setSystemTheme: (next) => {
    const state = get();
    const nextResolved = resolveEffectiveTheme(state.appearance.theme, next);
    if (state.systemTheme === next && state.resolvedTheme === nextResolved) {
      return;
    }
    if (state.appearance.theme === "system") {
      applyAppearanceToDocument(state.appearance, nextResolved);
    }
    set({
      systemTheme: next,
      resolvedTheme: nextResolved,
    });
  },

  openSettings: (category) =>
    set((state) => ({
      settingsOpen: true,
      activeCategory: category ?? state.activeCategory,
    })),

  closeSettings: () => set({ settingsOpen: false }),

  setActiveCategory: (category) => set({ activeCategory: category }),

  clearLoadNotice: () => set({ loadNotice: null }),

  flushPendingSave: async () => {
    const hadTimers = appearanceTimer !== null || shortcutsTimer !== null;
    clearAppearanceTimer();
    clearShortcutsTimer();
    if (hadTimers || hasReadyPendingWork()) {
      await drainSaveQueue();
    } else if (inFlightPromise) {
      await inFlightPromise;
      if (hasReadyPendingWork()) {
        await drainSaveQueue();
      }
    }
  },
}));

/**
 * Subscribe to the live formatted shortcut label for a command (e.g. `Ctrl+R` or `⌘R`).
 * Returns `null` when the command is unbound.
 */
export function useCommandShortcutLabel(
  commandId: CommandId,
  mac = isMacShortcutPlatform(),
): string | null {
  const canonical = useSettingsStore((s) => s.effectiveShortcuts[commandId]);
  return formatShortcut(canonical, mac);
}

/**
 * Imperatively read the current formatted shortcut label for a command
 * (used in non-React contexts such as watcher warnings).
 */
export function getFormattedCommandShortcut(
  commandId: CommandId,
  mac = isMacShortcutPlatform(),
): string | null {
  const canonical = useSettingsStore.getState().effectiveShortcuts[commandId];
  return formatShortcut(canonical, mac);
}

/**
 * Format a tooltip combining a base label with the live shortcut when bound.
 * Example: `formatShortcutTitle("Refresh", "repository.refresh")` -> `"Refresh (Ctrl+R)"` or `"Refresh"`.
 */
export function formatWithShortcut(
  label: string,
  shortcutLabel: string | null,
): string {
  return shortcutLabel ? `${label} (${shortcutLabel})` : label;
}

/**
 * Ref-counted OS theme subscription safe for React StrictMode double mounts.
 */
export function attachSystemThemeListener(): () => void {
  systemThemeSubscriberCount += 1;
  if (systemThemeSubscriberCount === 1 && !systemThemeUnsubscribe) {
    const subscribeDesktopTheme = adapter.isDesktop()
      ? async (callback: (theme: ResolvedTheme) => void) => {
          const appWindow = getCurrentWindow();
          return appWindow.onThemeChanged(({ payload }) => {
            callback(payload === "dark" ? "dark" : "light");
          });
        }
      : undefined;

    systemThemeUnsubscribe = subscribeSystemTheme({
      getMode: () => useSettingsStore.getState().appearance.theme,
      isSyncingOverride: () => syncingWindowOverride,
      onSystemThemeChange: (next) => {
        useSettingsStore.getState().setSystemTheme(next);
      },
      subscribeDesktopTheme,
    });
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    systemThemeSubscriberCount = Math.max(0, systemThemeSubscriberCount - 1);
    if (systemThemeSubscriberCount === 0 && systemThemeUnsubscribe) {
      systemThemeUnsubscribe();
      systemThemeUnsubscribe = null;
    }
  };
}

/** Test-only helpers to inject deterministic IPC adapters and reset internal queues. */
export function __setSettingsAdapterForTests(
  next: SettingsPersistenceAdapter | null,
): void {
  adapter = next ?? defaultAdapter;
}

export function __resetSettingsStoreForTests(
  systemTheme: ResolvedTheme = "dark",
): void {
  clearAppearanceTimer();
  clearShortcutsTimer();
  appearancePending = null;
  shortcutsPending = null;
  inFlightPromise = null;
  dispatchSeq = 0;
  appearanceEditSeq = 0;
  appearancePersistedSeq = 0;
  shortcutsEditSeq = 0;
  shortcutsPersistedSeq = 0;
  windowSyncSeq = 0;
  syncingWindowOverride = false;
  if (systemThemeUnsubscribe) {
    systemThemeUnsubscribe();
    systemThemeUnsubscribe = null;
  }
  systemThemeSubscriberCount = 0;
  const defaults = defaultAppearanceSettings();
  const defaultShortcuts = defaultShortcutSettings();
  useSettingsStore.setState({
    persisted: defaults,
    appearance: defaults,
    persistedShortcuts: defaultShortcuts,
    shortcuts: defaultShortcuts,
    effectiveShortcuts: computeEffectiveShortcuts(defaultShortcuts),
    systemTheme,
    resolvedTheme: resolveEffectiveTheme(defaults.theme, systemTheme),
    loaded: false,
    loading: false,
    revision: 0,
    canSave: true,
    saveDisabledReason: null,
    loadNotice: null,
    appearanceSaveStatus: "idle",
    appearanceSaveError: null,
    shortcutsSaveStatus: "idle",
    shortcutsSaveError: null,
    saveStatus: "idle",
    saveError: null,
    settingsOpen: false,
    activeCategory: "appearance",
  });
}
