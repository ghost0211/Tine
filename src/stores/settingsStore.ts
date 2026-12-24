import { create } from "zustand";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  appearanceEqual,
  defaultAppearanceSettings,
  normalizeAppearanceSettings,
  validateAppearanceSettings,
} from "@/lib/settingsModel";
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
  syncWindowTheme: (theme) => ipc.syncWindowTheme(theme),
};

interface SettingsStoreState {
  persisted: AppearanceSettings;
  appearance: AppearanceSettings;
  systemTheme: ResolvedTheme;
  resolvedTheme: ResolvedTheme;
  loaded: boolean;
  loading: boolean;
  revision: number;
  canSave: boolean;
  saveDisabledReason: string | null;
  loadNotice: string | null;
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
  retrySave: () => Promise<void>;
  revertToPersisted: () => void;
  setSystemTheme: (next: ResolvedTheme) => void;
  openSettings: (category?: SettingsCategoryId) => void;
  closeSettings: () => void;
  setActiveCategory: (category: SettingsCategoryId) => void;
  clearLoadNotice: () => void;
  flushPendingSave: () => Promise<void>;
}

let adapter: SettingsPersistenceAdapter = defaultAdapter;
let editSeq = 0;
let persistedSeq = 0;
let pendingSaveMode: "update" | "reset" | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightPromise: Promise<void> | null = null;
let windowSyncSeq = 0;
let syncingWindowOverride = false;
let systemThemeUnsubscribe: (() => void) | null = null;
let systemThemeSubscriberCount = 0;

function clearSaveTimer() {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

async function syncNativeWindowTheme(
  mode: ThemeMode,
  previousMode: ThemeMode | null,
): Promise<void> {
  if (!adapter.isDesktop()) return;
  // Avoid touching native GTK/OS theme at initial load when already following System.
  if (previousMode === null && mode === "system") return;
  const seq = ++windowSyncSeq;
  // Only block self-triggered theme events when applying a fixed override.
  // When returning to System, allow onThemeChanged / matchMedia to deliver the real OS theme.
  const isFixedOverride = mode !== "system";
  if (isFixedOverride) {
    syncingWindowOverride = true;
  } else {
    syncingWindowOverride = false;
  }
  try {
    const result = await adapter.syncWindowTheme(mode);
    if (seq !== windowSyncSeq) return;
    if (mode === "system") {
      // Allow WebView media queries to settle after set_theme(None),
      // then reconcile the real OS theme so switching Dark -> System never gets stuck.
      await new Promise<void>((resolve) => {
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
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

async function drainSaveQueue(): Promise<void> {
  if (inFlightPromise) {
    await inFlightPromise;
    return;
  }

  const run = async () => {
    while (pendingSaveMode !== null) {
      const mode = pendingSaveMode;
      pendingSaveMode = null;
      const targetSeq = editSeq;
      const targetAppearance = { ...useSettingsStore.getState().appearance };

      const validationError = validateAppearanceSettings(targetAppearance);
      if (validationError) {
        useSettingsStore.setState({
          saveStatus: "error",
          saveError: validationError,
        });
        return;
      }

      if (!useSettingsStore.getState().canSave) {
        const reason =
          useSettingsStore.getState().saveDisabledReason ??
          "Saving settings is currently disabled.";
        useSettingsStore.setState({
          saveStatus: "error",
          saveError: reason,
        });
        return;
      }

      useSettingsStore.setState({ saveStatus: "saving", saveError: null });

      if (!adapter.isDesktop()) {
        persistedSeq = Math.max(persistedSeq, targetSeq);
        useSettingsStore.setState((state) => ({
          persisted: targetAppearance,
          revision: state.revision + 1,
          saveStatus: persistedSeq === editSeq ? "saved" : "saving",
          saveError: null,
        }));
        continue;
      }

      try {
        const response =
          mode === "reset"
            ? await adapter.resetAppearanceSettings(targetSeq)
            : await adapter.updateAppearanceSettings(targetAppearance, targetSeq);
        const savedAppearance = normalizeAppearanceSettings(
          response.settings.appearance,
        );
        persistedSeq = Math.max(persistedSeq, targetSeq);

        // Only update live appearance if no newer user edit arrived while saving.
        const isLatest = editSeq === targetSeq && pendingSaveMode === null;
        useSettingsStore.setState((state) => {
          const nextAppearance = isLatest ? savedAppearance : state.appearance;
          const nextResolved = resolveEffectiveTheme(
            nextAppearance.theme,
            state.systemTheme,
          );
          if (isLatest) {
            applyAppearanceToDocument(nextAppearance, nextResolved);
          }
          return {
            persisted: savedAppearance,
            appearance: nextAppearance,
            resolvedTheme: nextResolved,
            revision: response.revision,
            canSave: response.canSave,
            saveDisabledReason: response.saveDisabledReason,
            saveStatus: isLatest ? "saved" : "saving",
            saveError: null,
          };
        });
      } catch (err) {
        const appErr = normalizeAppError(err);
        // Stop draining on failure unless another edit explicitly re-queued a save.
        if (editSeq === targetSeq) {
          useSettingsStore.setState({
            saveStatus: "error",
            saveError: appErr.message,
          });
        }
      }
    }
  };

  inFlightPromise = run().finally(() => {
    inFlightPromise = null;
    if (pendingSaveMode !== null && saveTimer === null) {
      void drainSaveQueue();
    }
  });
  await inFlightPromise;
}

function enqueueSave(mode: "update" | "reset", debounceMs = 0): void {
  pendingSaveMode = mode;
  clearSaveTimer();
  if (debounceMs > 0) {
    useSettingsStore.setState({ saveStatus: "saving", saveError: null });
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void drainSaveQueue();
    }, debounceMs);
  } else {
    void drainSaveQueue();
  }
}

const initialSystemTheme = detectMediaSystemTheme();
const initialAppearance = defaultAppearanceSettings();

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  persisted: initialAppearance,
  appearance: initialAppearance,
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
      const appearance = get().loaded ? get().appearance : defaultAppearanceSettings();
      const resolvedTheme = resolveEffectiveTheme(
        appearance.theme,
        currentSystem,
      );
      applyAppearanceToDocument(appearance, resolvedTheme);
      set({
        persisted: appearance,
        appearance,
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
      editSeq = Math.max(editSeq, state.lastClientSeq);
      const appearance = normalizeAppearanceSettings(state.settings.appearance);
      // When Rust setup already applied a fixed Light/Dark window override before JS loaded,
      // matchMedia reflects the overridden window theme rather than the OS theme. Prefer the
      // un-overridden OS theme captured by Rust before set_theme() ran.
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
        systemTheme: effectiveSystemTheme,
        resolvedTheme,
        loaded: true,
        loading: false,
        revision: state.revision,
        canSave: state.canSave,
        saveDisabledReason: state.saveDisabledReason,
        loadNotice: state.notice,
        saveStatus: "idle",
        saveError: null,
      });
      if (appearance.theme !== "system") {
        void syncNativeWindowTheme(appearance.theme, null);
      }
    } catch (err) {
      const appErr = normalizeAppError(err);
      const fallback = defaultAppearanceSettings();
      const resolvedTheme = resolveEffectiveTheme(fallback.theme, currentSystem);
      applyAppearanceToDocument(fallback, resolvedTheme);
      set({
        persisted: fallback,
        appearance: fallback,
        systemTheme: currentSystem,
        resolvedTheme,
        loaded: true,
        loading: false,
        canSave: false,
        saveDisabledReason: appErr.message,
        loadNotice: `Failed to load application settings: ${appErr.message}. Using defaults.`,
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
      set({ saveStatus: "error", saveError: validationError });
      return;
    }
    if (appearanceEqual(state.appearance, next) && state.saveStatus !== "error") {
      return;
    }

    editSeq += 1;
    const resolvedTheme = resolveEffectiveTheme(next.theme, state.systemTheme);
    applyAppearanceToDocument(next, resolvedTheme);
    set({
      appearance: next,
      resolvedTheme,
      saveError: null,
    });
    if (next.theme !== previousMode) {
      void syncNativeWindowTheme(next.theme, previousMode);
    }
    enqueueSave("update", options?.debounceMs ?? 0);
  },

  setTheme: (theme) => {
    get().updateAppearance({ theme }, { debounceMs: 0 });
  },

  resetAppearance: async () => {
    const state = get();
    const previousMode = state.appearance.theme;
    const defaults = defaultAppearanceSettings();
    editSeq += 1;
    const resolvedTheme = resolveEffectiveTheme(
      defaults.theme,
      state.systemTheme,
    );
    applyAppearanceToDocument(defaults, resolvedTheme);
    set({
      appearance: defaults,
      resolvedTheme,
      saveError: null,
    });
    if (defaults.theme !== previousMode) {
      void syncNativeWindowTheme(defaults.theme, previousMode);
    }
    enqueueSave("reset", 0);
    await drainSaveQueue();
  },

  retrySave: async () => {
    clearSaveTimer();
    editSeq += 1;
    pendingSaveMode = "update";
    await drainSaveQueue();
  },

  revertToPersisted: () => {
    clearSaveTimer();
    pendingSaveMode = null;
    const state = get();
    const previousMode = state.appearance.theme;
    const restored = { ...state.persisted };
    editSeq += 1;
    persistedSeq = editSeq;
    const resolvedTheme = resolveEffectiveTheme(
      restored.theme,
      state.systemTheme,
    );
    applyAppearanceToDocument(restored, resolvedTheme);
    set({
      appearance: restored,
      resolvedTheme,
      saveStatus: "idle",
      saveError: null,
    });
    if (restored.theme !== previousMode) {
      void syncNativeWindowTheme(restored.theme, previousMode);
    }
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
    if (saveTimer !== null) {
      clearSaveTimer();
      await drainSaveQueue();
    } else if (inFlightPromise) {
      await inFlightPromise;
      if (pendingSaveMode !== null) {
        await drainSaveQueue();
      }
    }
  },
}));

/**
 * Ref-counted OS theme subscription safe for React StrictMode double mounts.
 * Ensures at most one active matchMedia + Tauri onThemeChanged listener exists.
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
  clearSaveTimer();
  pendingSaveMode = null;
  inFlightPromise = null;
  editSeq = 0;
  persistedSeq = 0;
  windowSyncSeq = 0;
  syncingWindowOverride = false;
  if (systemThemeUnsubscribe) {
    systemThemeUnsubscribe();
    systemThemeUnsubscribe = null;
  }
  systemThemeSubscriberCount = 0;
  const defaults = defaultAppearanceSettings();
  useSettingsStore.setState({
    persisted: defaults,
    appearance: defaults,
    systemTheme,
    resolvedTheme: resolveEffectiveTheme(defaults.theme, systemTheme),
    loaded: false,
    loading: false,
    revision: 0,
    canSave: true,
    saveDisabledReason: null,
    loadNotice: null,
    saveStatus: "idle",
    saveError: null,
    settingsOpen: false,
    activeCategory: "appearance",
  });
}
