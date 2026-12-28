import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AlertCircle,
  AlertTriangle,
  Command,
  Copy,
  Download,
  Loader2,
  RefreshCw,
  Settings,
  Terminal,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ConflictDialog,
  dialogDangerButton,
  dialogSecondaryButton,
} from "@/features/conflict/ConflictDialog";
import {
  guardConflictLeave,
  guardConflictLeaveMany,
  useConflictGuardStore,
} from "@/features/conflict/conflictGuard";
import {
  refreshRelatedWorktrees,
  suspendRepoQueries,
  useRepoWatch,
} from "@/lib/repoRefresh";
import { SyncControls } from "@/features/sync/SyncControls";
import { Sidebar } from "@/features/branches/Sidebar";
import type { ChangesPanelHandle } from "@/features/changes/ChangesPanel";
import { CommandLogDrawer } from "@/features/command-log/CommandLogDrawer";
import { CommitGraphView } from "@/features/graph/CommitGraphView";
import { useHistoryStore } from "@/features/history/historyStore";
import { closeAllHistoryForRepo } from "@/features/history/openHistory";
import { RebaseMessageDialog } from "@/features/rebase/RebaseMessageDialog";
import { RepoOperationBanner } from "@/features/rebase/RepoOperationBanner";
import { RepoTabBar } from "@/features/repos/RepoTabBar";
import { WelcomeScreen } from "@/features/repos/WelcomeScreen";
import type { QuickSwitcherItem } from "@/features/repos/quickSwitcherModel";
import { AppMenuBar } from "@/features/titlebar/AppMenuBar";
import { WindowControls } from "@/features/titlebar/WindowControls";
import {
  buildPersistedConfig,
  defaultRepoConfig,
  mergeLegacyRecent,
  type HistorySnapshotPair,
} from "@/lib/configModel";
import {
  clearRepoRuntimeSurface,
} from "@/commands/commandContext";
import { attachGlobalCommandDispatcher } from "@/commands/commandDispatcher";
import {
  captureCommandSnapshot,
  useCommandHandlers,
  type ScopedCommandHandlerMap,
} from "@/commands/commandRegistry";
import type { CommandExecutionSnapshot, CommandId } from "@/commands/commandTypes";
import { automaticNotice, checkDue } from "@/lib/updatePolicy";
import { repoStateLabel } from "@/lib/format";
import {
  attachSystemLanguageListener,
  t as translateStatic,
  useI18n,
} from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { redactSensitiveText } from "@/lib/proxyModel";
import type {
  AppError,
  RebaseOutcome,
  RebaseSessionUpdate,
  UpdateChannel,
} from "@/lib/types";
import {
  getWorkspaceOrDefault,
  workspaceFromPersisted,
} from "@/lib/workspaceModel";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import {
  attachSystemThemeListener,
  formatWithShortcut,
  useCommandShortcutLabel,
  useSettingsStore,
} from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";

const CommandPalette = lazy(() =>
  import("@/features/commands/CommandPalette").then((module) => ({
    default: module.CommandPalette,
  })),
);

const RebasePlanDialog = lazy(() =>
  import("@/features/rebase/RebasePlanDialog").then((module) => ({ default: module.RebasePlanDialog })),
);

const ChangesPanel = lazy(() =>
  import("@/features/changes/ChangesPanel").then((module) => ({ default: module.ChangesPanel })),
);

const QuickSwitcher = lazy(() =>
  import("@/features/repos/QuickSwitcher").then((module) => ({ default: module.QuickSwitcher })),
);

const RepoManagerDialog = lazy(() =>
  import("@/features/repos/RepoManagerDialog").then((module) => ({ default: module.RepoManagerDialog })),
);

const RepoNetworkDialog = lazy(() =>
  import("@/features/sync/RepoNetworkDialog").then((module) => ({
    default: module.RepoNetworkDialog,
  })),
);

const FileHistoryView = lazy(() =>
  import("@/features/history/FileHistoryView").then((module) => ({
    default: module.FileHistoryView,
  })),
);

const SettingsDialog = lazy(() =>
  import("@/features/settings/SettingsDialog").then((module) => ({
    default: module.SettingsDialog,
  })),
);

const AboutDialog = lazy(() =>
  import("@/features/titlebar/AboutDialog").then((module) => ({
    default: module.AboutDialog,
  })),
);

const LEGACY_RECENT_REPOS_KEY = "tine:recent-repos:v1";

function readLegacyRecentPaths(): string[] {
  try {
    const raw = localStorage.getItem(LEGACY_RECENT_REPOS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

function removeLegacyRecentPaths(): void {
  try {
    localStorage.removeItem(LEGACY_RECENT_REPOS_KEY);
  } catch {
    // Ignore storage access errors.
  }
}

function rebaseOutcomeMessage(outcome: RebaseOutcome): string {
  switch (outcome) {
    case "completed":
      return translateStatic("app.rebaseOutcome.completed");
    case "cancelled":
      return translateStatic("app.rebaseOutcome.cancelled");
    case "aborted":
      return translateStatic("app.rebaseOutcome.aborted");
    case "failed":
      return translateStatic("app.rebaseOutcome.failed");
  }
}

export function App() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const isDesktop = ipc.isDesktop();

  const openRepos = useUiStore((s) => s.openRepos);
  const activeRepoId = useUiStore((s) => s.activeRepoId);
  const activeWorkspace = useUiStore((s) =>
    getWorkspaceOrDefault(s.workspaces, s.activeRepoId),
  );
  const activeView = activeWorkspace.activeView;
  const workspaces = useUiStore((s) => s.workspaces);
  const commandLogOpen = useUiStore((s) => s.commandLogOpen);
  const lastError = useUiStore((s) => s.lastError);
  const quickSwitcherOpen = useUiStore((s) => s.quickSwitcherOpen);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const repoManagerOpen = useUiStore((s) => s.repoManagerOpen);
  const settingsOpen = useSettingsStore((s) => s.settingsOpen);
  const settingsSaveError = useSettingsStore((s) => s.saveError);
  const settingsLoadNotice = useSettingsStore((s) => s.loadNotice);
  const customGitPath = useSettingsStore((s) => s.persistedGit.customGitPath);
  const settingsNotice = settingsSaveError
    ? t("app.settingsSaveFailed", { error: settingsSaveError })
    : settingsLoadNotice;

  const config = useRepoConfigStore((s) => s.config);
  const configLoaded = useRepoConfigStore((s) => s.loaded);
  const historyEntries = useHistoryStore((s) => s.entries);
  const historyWorkspace = activeRepoId
    ? (historyEntries[activeRepoId]?.workspace ?? null)
    : null;

  const changesPanel = useRef<ChangesPanelHandle>(null);
  const [pathInput, setPathInput] = useState("");
  const [opening, setOpening] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [networkDialogRepoId, setNetworkDialogRepoId] = useState<string | null>(null);
  const [paletteSnapshot, setPaletteSnapshot] =
    useState<CommandExecutionSnapshot | null>(null);
  const [notice, setNotice] = useState<{
    message: string;
    tone: "success" | "warning";
  } | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<{
    version: string;
    channel: UpdateChannel;
    isPrerelease: boolean;
  } | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const settingsCanSave = useSettingsStore(
    (s) => s.loaded && !s.loading && s.canSave,
  );
  const updates = useSettingsStore((s) => s.persistedUpdates);
  const liveUpdates = useSettingsStore((s) => s.updates);
  useEffect(() => {
    if (!isDesktop || !settingsLoaded || !updates.autoCheck) return;
    let cancelled = false;
    const check = async () => {
      const key = `tine.lastUpdateCheck.${updates.channel}`;
      let last: string | null = null;
      try { last = localStorage.getItem(key); } catch { /* Storage is optional. */ }
      if (!checkDue(last, Date.now())) return;
      const status = await ipc.getUpdaterConfigStatus();
      if (cancelled || !status.configured || !status.autoCheck) return;
      const result = await ipc.checkForUpdates(updates.channel, true);
      if (cancelled || result.status === "error" || result.status === "unconfigured") return;
      try { localStorage.setItem(key, String(Date.now())); } catch { /* Session only. */ }
      const version = automaticNotice(result, useSettingsStore.getState().updates);
      if (version && result.available) {
        setAvailableUpdate({
          version: version.replace(/^v/i, ""),
          channel: result.channel,
          isPrerelease: result.available.isPrerelease,
        });
        setUpdateBannerDismissed(false);
      }
    };
    // Background failures must not interfere with opening a local repository.
    const timer = window.setTimeout(() => void check().catch(() => {}), 4000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [isDesktop, settingsLoaded, updates.autoCheck, updates.channel]);

  useEffect(() => {
    if (!availableUpdate) return;
    const normalizedAvailable = availableUpdate.version.replace(/^v/i, "");
    const normalizedSkipped =
      liveUpdates.skippedVersion?.replace(/^v/i, "") ?? null;
    if (
      liveUpdates.channel !== availableUpdate.channel ||
      normalizedSkipped === normalizedAvailable
    ) {
      setAvailableUpdate(null);
      setUpdateBannerDismissed(false);
    }
  }, [availableUpdate, liveUpdates.channel, liveUpdates.skippedVersion]);

  const pendingLeave = useConflictGuardStore((s) => s.pendingLeave);
  const confirmLeave = useConflictGuardStore((s) => s.confirmLeave);
  const cancelLeave = useConflictGuardStore((s) => s.cancelLeave);

  const bootstrapStartedRef = useRef(false);
  const legacyMigrationPendingRef = useRef(false);
  const lastSavedConfigRef = useRef<string | null>(null);
  const savingConfigRef = useRef<Promise<void> | null>(null);
  const configSaveTimerRef = useRef<number | null>(null);
  const flushConfigRef = useRef<(strict?: boolean) => Promise<void>>(async () => {});
  const previousActiveRepoRef = useRef<string | null>(null);

  useRepoWatch(activeRepoId);

  // Subscribe once to OS theme & language changes (StrictMode-safe ref-counted listeners).
  useEffect(() => attachSystemThemeListener(), []);
  useEffect(() => attachSystemLanguageListener(), []);

  useLayoutEffect(() => {
    useHistoryStore.getState().setActiveRepo(activeRepoId);
  }, [activeRepoId]);

  // Boot: load repos.json, migrate legacy localStorage recents and restore tabs.
  useEffect(() => {
    if (bootstrapStartedRef.current) return;
    bootstrapStartedRef.current = true;
    void (async () => {
      const legacy = readLegacyRecentPaths();
      if (!isDesktop) {
        const merged = mergeLegacyRecent(
          defaultRepoConfig(),
          legacy,
          Date.now(),
        );
        useRepoConfigStore.getState().hydrate(
          { config: merged.config, notice: null, missingPaths: [] },
          [],
        );
        useRepoConfigStore.getState().setLoaded(true);
        return;
      }
      try {
        const result = await ipc.loadRepoConfig(legacy);
        useRepoConfigStore.getState().hydrate(result, legacy);
        if (legacy.length > 0) legacyMigrationPendingRef.current = true;
        if (result.notice) {
          setNotice({ message: result.notice, tone: "warning" });
        }
        const restoredConfig = useRepoConfigStore.getState().config;
        if (
          restoredConfig.restoreWorkspace &&
          restoredConfig.openTabs.length > 0
        ) {
          const activePath = restoredConfig.activeTabPath;
          const ordered =
            activePath && restoredConfig.openTabs.includes(activePath)
              ? [
                  activePath,
                  ...restoredConfig.openTabs.filter(
                    (path) => path !== activePath,
                  ),
                ]
              : [...restoredConfig.openTabs];
          const failures: string[] = [];
          const openedByPath = new Map<string, (typeof openRepos)[number]>();
          let activeRestored = false;
          for (const path of ordered) {
            try {
              const opened = await ipc.openRepo(path);
              openedByPath.set(path, opened);
              const persisted = restoredConfig.workspaces[path];
              const workspace = workspaceFromPersisted(persisted);
              if (persisted?.history || persisted?.suspendedHistory) {
                useHistoryStore
                  .getState()
                  .restoreForRepo(
                    opened.repoId,
                    persisted.history,
                    persisted.suspendedHistory,
                  );
              }
              const activate = !activeRestored;
              useUiStore.getState().upsertOpenedRepo(opened, {
                activate,
                workspace,
              });
              if (activate) activeRestored = true;
              useRepoConfigStore
                .getState()
                .clearMissing(opened.info.rootPath);
            } catch {
              failures.push(path);
              useRepoConfigStore.getState().markMissing(path);
            }
          }
          // Open the active repository first for responsiveness, then restore
          // the user's original tab order without changing the active tab.
          const restoredOrder = restoredConfig.openTabs
            .map((path) => openedByPath.get(path)?.repoId)
            .filter((repoId): repoId is string => Boolean(repoId));
          if (restoredOrder.length > 0) {
            useUiStore.getState().setOpenReposOrder(restoredOrder);
          }
          if (failures.length > 0) {
            setNotice({
              message:
                failures.length === 1
                  ? translateStatic("app.reopenSingleFailed", {
                      path: failures[0],
                    })
                  : translateStatic("app.reopenMultipleFailed", {
                      count: failures.length,
                    }),
              tone: "warning",
            });
          }
        }
        useRepoConfigStore.getState().setLoaded(true);
      } catch (err) {
        const error = normalizeAppError(err);
        const merged = mergeLegacyRecent(
          defaultRepoConfig(),
          legacy,
          Date.now(),
        );
        useRepoConfigStore.getState().hydrate(
          { config: merged.config, notice: null, missingPaths: [] },
          [],
          translateStatic("app.configLoadFailed", { error: error.message }),
        );
        // Keep persistence off when the file could not be safely loaded.
        // The legacy browser record must also survive this startup.
      }
    })();
  }, [isDesktop]);

  // Suspended repositories release heavy query data and in-flight read tasks.
  useEffect(() => {
    const previous = previousActiveRepoRef.current;
    previousActiveRepoRef.current = activeRepoId;
    if (!previous || previous === activeRepoId) return;
    const stillOpen = useUiStore
      .getState()
      .openRepos.some((repo) => repo.repoId === previous);
    if (stillOpen) {
      clearRepoRuntimeSurface(previous);
      void suspendRepoQueries(queryClient, previous);
      useHistoryStore.getState().detachSessionsForRepo(previous);
    }
  }, [activeRepoId, queryClient]);

  const activeRepo =
    openRepos.find((repo) => repo.repoId === activeRepoId) ?? null;

  // Native window close can bypass beforeunload; guard all dirty conflict editors
  // and flush the debounced repository configuration before destroying the window.
  useEffect(() => {
    if (!isDesktop) return;
    const appWindow = getCurrentWindow();
    const unlisten = appWindow.onCloseRequested((event) => {
      event.preventDefault();
      const finish = () => {
        void (async () => {
          await Promise.all([
            flushConfigRef.current(),
            useSettingsStore.getState().flushPendingSave(),
          ]);
          await ipc.checkExit();
          await appWindow.destroy();
        })().catch((err) => useUiStore.getState().setLastError(normalizeAppError(err)));
      };
      const guard = useConflictGuardStore.getState();
      const dirtyRepos = Object.keys(guard.dirty);
      if (dirtyRepos.length > 0) {
        guard.requestLeaveMany(
          dirtyRepos,
          translateStatic("app.quitTine"),
          finish,
        );
      } else {
        finish();
      }
    });
    void unlisten.catch((err) =>
      useUiStore.getState().setLastError(normalizeAppError(err)),
    );
    return () => {
      void unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [isDesktop]);

  const { data: windowChromeInfo } = useQuery({
    queryKey: ["windowChromeInfo"],
    queryFn: () => ipc.getWindowChromeInfo(),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const chromeInfo = windowChromeInfo ?? {
    platform: isDesktop ? "unknown" : "web",
    customTitlebar: false,
  };

  const handleRequestExit = useCallback(() => {
    if (!isDesktop) return;
    void getCurrentWindow()
      .close()
      .catch((err) => {
        const error = normalizeAppError(err);
        const ui = useUiStore.getState();
        if (ui.activeRepoId) ui.setRepoError(ui.activeRepoId, error);
        else ui.setLastError(error);
      });
  }, [isDesktop]);

  const {
    data: gitEnv,
    error: gitEnvError,
    isFetching: gitEnvFetching,
    refetch: refetchGitEnv,
  } = useQuery({
    queryKey: ["gitEnv", customGitPath ?? ""],
    queryFn: () => ipc.detectGitEnv(customGitPath ?? undefined),
    enabled: isDesktop,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  const {
    data: overview,
    refetch: refetchOverview,
    isFetching: overviewFetching,
  } = useQuery({
    queryKey: ["repo", activeRepoId, "overview"],
    queryFn: () => ipc.getRepoOverview(activeRepoId!),
    enabled: Boolean(activeRepoId) && isDesktop,
    staleTime: 15_000,
  });

  const {
    data: status,
    isLoading: statusLoading,
    isFetching: statusFetching,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: ["repo", activeRepoId, "status"],
    queryFn: () => ipc.getStatus(activeRepoId!),
    enabled: Boolean(activeRepoId) && isDesktop,
    staleTime: 10_000,
  });

  const { data: rebaseState } = useQuery({
    queryKey: ["repo", activeRepoId, "rebaseState"],
    queryFn: () => ipc.getRebaseState(activeRepoId!),
    enabled: Boolean(activeRepoId) && isDesktop,
    staleTime: 0,
  });

  useEffect(() => {
    if (!overview) return;
    useUiStore.getState().updateRepoOverview(overview);
  }, [overview]);

  useEffect(() => {
    if (!activeRepoId) return;
    if (status) {
      useUiStore.getState().updateRepoRuntime(activeRepoId, {
        changesCount:
          status.staged.length + status.unstaged.length + status.untracked.length,
        conflictCount: status.conflicted.length,
      });
    }
  }, [activeRepoId, status]);

  useEffect(() => {
    if (!activeRepoId || !rebaseState) return;
    useUiStore.getState().updateRepoRuntime(activeRepoId, {
      operation: rebaseState.operation,
    });
  }, [activeRepoId, rebaseState]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Reset transient foreground notices when switching tabs and surface any
  // background result attached to the newly activated repository.
  useEffect(() => {
    setNotice(null);
    if (!activeRepoId) return;
    const runtime =
      useUiStore.getState().repoRuntime[activeRepoId] ?? null;
    if (runtime?.backgroundNotice) {
      setNotice({ message: runtime.backgroundNotice, tone: "success" });
    }
  }, [activeRepoId]);

  // Subscribe once to repository-scoped rebase / commit-operation events.
  useEffect(() => {
    if (!isDesktop) return;
    let disposed = false;
    const unlisten = listen<{ repoId: string; update: RebaseSessionUpdate }>(
      "repo://rebase",
      ({ payload }) => {
        if (disposed) return;
        const { repoId, update } = payload;
        const open = useUiStore
          .getState()
          .openRepos.some((repo) => repo.repoId === repoId);
        if (!open) return;
        queryClient.setQueryData(["repo", repoId, "rebaseState"], update.state);
        const isActive = useUiStore.getState().activeRepoId === repoId;
        useUiStore.getState().updateRepoRuntime(repoId, {
          operation: update.state.operation ?? null,
          ...(update.kind !== "messageRequested" && !isActive
            ? { pendingRefresh: true }
            : {}),
        });
        if (update.kind !== "messageRequested") {
          if (isActive) {
            void refreshRelatedWorktrees(queryClient, repoId, true);
          }
          void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
        }
        if (update.error) {
          useUiStore.getState().setRepoError(repoId, update.error);
        }
        if (update.outcome) {
          const message = rebaseOutcomeMessage(update.outcome);
          if (isActive) {
            setNotice({
              message,
              tone: update.outcome === "completed" ? "success" : "warning",
            });
          } else {
            useUiStore.getState().updateRepoRuntime(repoId, {
              backgroundNotice: message,
            });
          }
        }
      },
    );
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [isDesktop, queryClient]);

  // Debounced, serialized repos.json persistence.
  useEffect(() => {
    if (!isDesktop || !configLoaded) {
      flushConfigRef.current = async () => {};
      return;
    }
    const buildPayload = () => {
      const ui = useUiStore.getState();
      const historyState = useHistoryStore.getState();
      const historyByRepo: Record<string, HistorySnapshotPair> = {};
      for (const repo of ui.openRepos) {
        const snapshot = historyState.snapshotForRepo(repo.repoId);
        historyByRepo[repo.repoId] = {
          workspace: snapshot?.workspace ?? null,
          suspended: snapshot?.suspended ?? null,
        };
      }
      return buildPersistedConfig({
        config: useRepoConfigStore.getState().config,
        tabs: ui.openRepos.map((repo) => ({
          repoId: repo.repoId,
          path: repo.info.rootPath,
        })),
        activeRepoId: ui.activeRepoId,
        workspaces: ui.workspaces,
        historyByRepo,
      });
    };
    const schedule = () => {
      if (configSaveTimerRef.current !== null) {
        window.clearTimeout(configSaveTimerRef.current);
      }
      configSaveTimerRef.current = window.setTimeout(() => {
        configSaveTimerRef.current = null;
        void flush();
      }, 350);
    };
    const flush = async (strict = false) => {
      // A quit-time flush must wait for the in-flight write and then
      // re-read the stores, even when the earlier effect has unmounted.
      while (savingConfigRef.current) await savingConfigRef.current;
      const payload = buildPayload();
      const serialized = JSON.stringify(payload);
      if (serialized === lastSavedConfigRef.current) return;
      const write = ipc.saveRepoConfig(payload).then(() => {
        lastSavedConfigRef.current = serialized;
        if (legacyMigrationPendingRef.current) {
          removeLegacyRecentPaths();
          legacyMigrationPendingRef.current = false;
        }
      }).catch((err) => {
        useRepoConfigStore.getState().setNotice(
          translateStatic("app.configSaveFailed", {
            error: normalizeAppError(err).message,
          }),
        );
      }).finally(() => {
        savingConfigRef.current = null;
      });
      savingConfigRef.current = write;
      await write;
      if (strict && lastSavedConfigRef.current !== serialized) {
        throw new Error(useRepoConfigStore.getState().notice ?? translateStatic("settings.saveFailed"));
      }
    };
    flushConfigRef.current = async (strict = false) => {
      if (configSaveTimerRef.current !== null) {
        window.clearTimeout(configSaveTimerRef.current);
        configSaveTimerRef.current = null;
      }
      await flush(strict);
    };
    schedule();
    return () => {
      if (configSaveTimerRef.current !== null) {
        window.clearTimeout(configSaveTimerRef.current);
        configSaveTimerRef.current = null;
      }
    };
    // Workspaces and history entries drive the debounced payload builder.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRepoId, config, configLoaded, historyEntries, isDesktop, openRepos, workspaces]);

  const currentRepo = overview ?? activeRepo;

  const openPathDirect = useCallback(
    async (targetPath: string): Promise<AppError | null> => {
      const trimmed = targetPath.trim();
      if (!trimmed) return null;
      setOpening(true);
      try {
        const opened = await ipc.openRepo(trimmed);
        useUiStore.getState().upsertOpenedRepo(opened, { activate: true });
        useRepoConfigStore
          .getState()
          .recordRecent(opened.info.rootPath, opened.info.name);
        useRepoConfigStore.getState().clearMissing(opened.info.rootPath);
        setPathInput("");
        return null;
      } catch (err) {
        const error = normalizeAppError(err);
        const ui = useUiStore.getState();
        if (ui.activeRepoId) ui.setRepoError(ui.activeRepoId, error);
        else ui.setLastError(error);
        if (
          error.code === "notARepo" ||
          error.code === "ioError" ||
          error.code === "invalidInput"
        ) {
          useRepoConfigStore.getState().markMissing(trimmed);
        }
        return error;
      } finally {
        setOpening(false);
      }
    },
    [],
  );

  const requestOpenPath = useCallback(
    (targetPath: string): Promise<boolean> => {
      const trimmed = targetPath.trim();
      if (!trimmed) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const done = (value: boolean) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const run = () => {
          void openPathDirect(trimmed).then(
            (error) => done(error === null),
            () => done(false),
          );
        };
        guardConflictLeave(
          useUiStore.getState().activeRepoId,
          translateStatic("app.openAnotherRepo"),
          run,
          () => done(false),
        );
      });
    },
    [openPathDirect],
  );

  const handleOpenPath = useCallback(
    (targetPath: string) => {
      void requestOpenPath(targetPath);
    },
    [requestOpenPath],
  );

  const handleBrowseAndOpen = useCallback(async () => {
    try {
      const selected = await ipc.pickDirectory();
      if (selected) {
        await requestOpenPath(selected);
      }
    } catch (err) {
      const error = normalizeAppError(err);
      const ui = useUiStore.getState();
      if (ui.activeRepoId) ui.setRepoError(ui.activeRepoId, error);
      else ui.setLastError(error);
    }
  }, [requestOpenPath]);

  const closeTabs = useCallback(
    async (repoIds: string[]) => {
      if (isDesktop) {
        try {
          await ipc.closeRepos(repoIds);
        } catch (err) {
          setNotice({ message: normalizeAppError(err).message, tone: "warning" });
          return;
        }
      }
      for (const repoId of repoIds) {
        // Removing the query also cancels its in-flight fetch.
        setNetworkDialogRepoId((current) => (current === repoId ? null : current));
        clearRepoRuntimeSurface(repoId);
        closeAllHistoryForRepo(repoId);
        useConflictGuardStore.getState().clearRepo(repoId);
        queryClient.removeQueries({ queryKey: ["repo", repoId] });
        useUiStore.getState().removeOpenedRepo(repoId);
      }
    },
    [isDesktop, queryClient],
  );

  const handleCloseTab = useCallback(
    (repoId: string) => {
      guardConflictLeave(repoId, translateStatic("app.closeRepoTab"), () => {
        void closeTabs([repoId]);
      });
    },
    [closeTabs],
  );

  const handleCloseMany = useCallback(
    (repoIds: string[], purpose: string) => {
      const unique = [...new Set(repoIds)].filter((repoId) =>
        useUiStore.getState().openRepos.some((repo) => repo.repoId === repoId),
      );
      if (unique.length === 0) return;
      guardConflictLeaveMany(unique, purpose, () => void closeTabs(unique));
    },
    [closeTabs],
  );

  const handleSwitchTab = useCallback((repoId: string) => {
    const ui = useUiStore.getState();
    if (ui.activeRepoId === repoId) return;
    if (!ui.openRepos.some((repo) => repo.repoId === repoId)) return;
    guardConflictLeave(ui.activeRepoId, translateStatic("app.switchRepo"), () => {
      const current = useUiStore.getState();
      if (current.openRepos.some((repo) => repo.repoId === repoId)) {
        current.setActiveRepoId(repoId);
      }
    });
  }, []);

  const handleRefresh = useCallback(() => {
    const repoId = useUiStore.getState().activeRepoId;
    if (!repoId) return;
    void refetchOverview();
    void refetchStatus();
    for (const scope of [
      "stashes",
      "remotes",
      "graph",
      "diff",
      "rebaseState",
      "worktreeBlame",
      "submodules",
      "submoduleDetail",
      "worktrees",
      "worktreeDetail",
    ]) {
      void queryClient.invalidateQueries({ queryKey: ["repo", repoId, scope] });
    }
    void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
  }, [queryClient, refetchOverview, refetchStatus]);

  const openCommandPalette = useCallback(() => {
    const snapshot = captureCommandSnapshot(
      typeof document !== "undefined" ? document.activeElement : null,
    );
    // A watcher refresh may keep identical status paths while file contents
    // or the index have changed. Track the query generation, not just its data.
    const key = ["repo", snapshot.repoId, "status"];
    const opened = queryClient.getQueryState(key);
    setPaletteSnapshot({
      ...snapshot,
      statusStillCurrent: () => {
        const live = queryClient.getQueryState(key);
        return live?.status === "success" && live.fetchStatus === "idle" &&
          !live.isInvalidated && live.dataUpdateCount === opened?.dataUpdateCount &&
          live.dataUpdatedAt === opened.dataUpdatedAt;
      },
    });
    useUiStore.getState().setCommandPaletteOpen(true);
  }, [queryClient]);

  const closeCommandPalette = useCallback(() => {
    useUiStore.getState().setCommandPaletteOpen(false);
    setPaletteSnapshot(null);
  }, []);

  const switchActiveView = useCallback((view: "graph" | "changes") => {
    const repoId = useUiStore.getState().activeRepoId;
    if (!repoId) return;
    guardConflictLeave(repoId, translateStatic("app.switchViews"), () => {
      closeAllHistoryForRepo(repoId);
      useUiStore.getState().updateWorkspace(repoId, { activeView: view });
    });
  }, []);

  const cycleRepoTab = useCallback(
    (direction: 1 | -1) => {
      const ui = useUiStore.getState();
      if (ui.openRepos.length < 2) return;
      const index = ui.openRepos.findIndex(
        (repo) => repo.repoId === ui.activeRepoId,
      );
      const nextIndex =
        index < 0
          ? 0
          : (index + direction + ui.openRepos.length) % ui.openRepos.length;
      const next = ui.openRepos[nextIndex];
      if (next) handleSwitchTab(next.repoId);
    },
    [handleSwitchTab],
  );

  const tabCommandHandlers: ScopedCommandHandlerMap = {};
  for (let i = 0; i < 9; i += 1) {
    const id = `repository.activateTab${i + 1}` as CommandId;
    const index = i;
    tabCommandHandlers[id] = {
      getAvailability: () => {
        const count = useUiStore.getState().openRepos.length;
        return count > index
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateStatic("command.reason.tabNotOpen", {
                num: index + 1,
              }),
            };
      },
      execute: () => {
        const target = useUiStore.getState().openRepos[index];
        if (target) handleSwitchTab(target.repoId);
      },
    };
  }

  useCommandHandlers(null, {
    "app.openCommandPalette": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: openCommandPalette,
    },
    "app.openSettings": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useSettingsStore.getState().openSettings(),
    },
    "app.openKeyboardShortcuts": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useSettingsStore.getState().openSettings("shortcuts"),
    },
    "repository.open": {
      getAvailability: () =>
        isDesktop
          ? { enabled: true, reason: null }
          : { enabled: false, reason: translateStatic("command.reason.desktopOnly") },
      execute: () => void handleBrowseAndOpen(),
    },
    "app.manageRepositories": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useUiStore.getState().setRepoManagerOpen(true),
    },
    "repository.quickSwitch": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useUiStore.getState().setQuickSwitcherOpen(true),
    },
    "view.commandLog": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useUiStore.getState().toggleCommandLog(),
    },
    "app.themeLight": {
      getAvailability: () => {
        const settings = useSettingsStore.getState();
        if (!settings.canSave) {
          return {
            enabled: false,
            reason:
              settings.saveDisabledReason ??
              translateStatic("command.reason.settingsReadOnly"),
          };
        }
        return { enabled: true, reason: null };
      },
      execute: () => useSettingsStore.getState().setTheme("light"),
    },
    "app.themeDark": {
      getAvailability: () => {
        const settings = useSettingsStore.getState();
        if (!settings.canSave) {
          return {
            enabled: false,
            reason:
              settings.saveDisabledReason ??
              translateStatic("command.reason.settingsReadOnly"),
          };
        }
        return { enabled: true, reason: null };
      },
      execute: () => useSettingsStore.getState().setTheme("dark"),
    },
    "app.themeSystem": {
      getAvailability: () => {
        const settings = useSettingsStore.getState();
        if (!settings.canSave) {
          return {
            enabled: false,
            reason:
              settings.saveDisabledReason ??
              translateStatic("command.reason.settingsReadOnly"),
          };
        }
        return { enabled: true, reason: null };
      },
      execute: () => useSettingsStore.getState().setTheme("system"),
    },
    "app.openLanguageSettings": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useSettingsStore.getState().openSettings("language"),
    },
    "app.languageSystem": {
      getAvailability: () => {
        const settings = useSettingsStore.getState();
        if (!settings.canSave) {
          return {
            enabled: false,
            reason:
              settings.saveDisabledReason ??
              translateStatic("command.reason.settingsReadOnly"),
          };
        }
        return { enabled: true, reason: null };
      },
      execute: () => useSettingsStore.getState().setLocale("system"),
    },
    "app.languageEnglish": {
      getAvailability: () => {
        const settings = useSettingsStore.getState();
        if (!settings.canSave) {
          return {
            enabled: false,
            reason:
              settings.saveDisabledReason ??
              translateStatic("command.reason.settingsReadOnly"),
          };
        }
        return { enabled: true, reason: null };
      },
      execute: () => useSettingsStore.getState().setLocale("en"),
    },
    "app.languageZhCn": {
      getAvailability: () => {
        const settings = useSettingsStore.getState();
        if (!settings.canSave) {
          return {
            enabled: false,
            reason:
              settings.saveDisabledReason ??
              translateStatic("command.reason.settingsReadOnly"),
          };
        }
        return { enabled: true, reason: null };
      },
      execute: () => useSettingsStore.getState().setLocale("zh-CN"),
    },
    "app.openGitSettings": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useSettingsStore.getState().openSettings("git"),
    },
    "app.openDiagnostics": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useSettingsStore.getState().openSettings("diagnostics"),
    },
    "app.checkForUpdates": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => useSettingsStore.getState().openUpdatesAndCheck(),
    },
    "repository.refresh": {
      getAvailability: () =>
        useUiStore.getState().activeRepoId
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateStatic("command.reason.openRepoFirst"),
            },
      execute: handleRefresh,
    },
    "repository.close": {
      getAvailability: () =>
        useUiStore.getState().activeRepoId
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateStatic("command.reason.noRepoToClose"),
            },
      execute: () => {
        const id = useUiStore.getState().activeRepoId;
        if (id) handleCloseTab(id);
      },
    },
    "repository.nextTab": {
      getAvailability: () =>
        useUiStore.getState().openRepos.length >= 2
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateStatic("command.reason.needTwoRepos"),
            },
      execute: () => cycleRepoTab(1),
    },
    "repository.previousTab": {
      getAvailability: () =>
        useUiStore.getState().openRepos.length >= 2
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateStatic("command.reason.needTwoRepos"),
            },
      execute: () => cycleRepoTab(-1),
    },
    ...tabCommandHandlers,
    "view.localChanges": {
      getAvailability: () =>
        useUiStore.getState().activeRepoId
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateStatic("command.reason.openRepoFirst"),
            },
      execute: () => switchActiveView("changes"),
    },
    "view.commitHistory": {
      getAvailability: () =>
        useUiStore.getState().activeRepoId
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateStatic("command.reason.openRepoFirst"),
            },
      execute: () => switchActiveView("graph"),
    },
    "repository.openNetworkSettings": {
      getAvailability: () =>
        useUiStore.getState().activeRepoId
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateStatic("command.reason.openRepoFirst"),
            },
      execute: () => {
        const id = useUiStore.getState().activeRepoId;
        if (id) setNetworkDialogRepoId(id);
      },
    },
  });

  // Single application-wide keyboard dispatcher (ref-counted for React StrictMode).
  useEffect(
    () =>
      attachGlobalCommandDispatcher({
        onError: (err) => {
          const error = normalizeAppError(err);
          const ui = useUiStore.getState();
          if (ui.activeRepoId) ui.setRepoError(ui.activeRepoId, error);
          else ui.setLastError(error);
        },
      }),
    [],
  );

  const handlePathSubmit = (e: FormEvent) => {
    e.preventDefault();
    handleOpenPath(pathInput);
  };

  const handleQuickChoose = (item: QuickSwitcherItem) => {
    useUiStore.getState().setQuickSwitcherOpen(false);
    if (item.isOpen && item.repoId) {
      if (item.isCurrent) return;
      handleSwitchTab(item.repoId);
      return;
    }
    handleOpenPath(item.path);
  };

  const changesCount =
    (status?.staged.length ?? 0) +
    (status?.unstaged.length ?? 0) +
    (status?.untracked.length ?? 0);
  const conflictCount = status?.conflicted.length ?? 0;
  const stateTag = currentRepo ? repoStateLabel(currentRepo.info.state) : null;
  const isRefreshing = overviewFetching || statusFetching;
  const configNotice = useRepoConfigStore((s) => s.notice);

  const settingsShortcut = useCommandShortcutLabel("app.openSettings");
  const paletteShortcut = useCommandShortcutLabel("app.openCommandPalette");
  const refreshShortcut = useCommandShortcutLabel("repository.refresh");

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg text-text">
      {/* Plan A single-row integrated titlebar, menu bar, tabs & actions */}
      <header
        data-tauri-drag-region={chromeInfo.customTitlebar ? "" : undefined}
        className={`flex shrink-0 items-center justify-between gap-1.5 border-b border-border bg-chrome select-none ${
          chromeInfo.customTitlebar ? "h-11 py-0 pr-0 pl-2" : "min-h-11 px-2 py-1"
        }`}
      >
        <div className="flex shrink-0 items-center gap-1.5 self-stretch">
          <div
            data-tauri-drag-region={chromeInfo.customTitlebar ? "deep" : undefined}
            className="flex shrink-0 items-center gap-1.5 px-1"
          >
            <img
              src="/tine-icon.svg"
              alt={t("app.name")}
              className="pointer-events-none h-5 w-5 shrink-0"
            />
            {openRepos.length === 0 && (
              <span className="pointer-events-none text-sm font-semibold tracking-tight text-text-strong">
                {t("app.name")}
              </span>
            )}
          </div>

          <AppMenuBar
            onRequestExit={handleRequestExit}
            onOpenAbout={() => setAboutOpen(true)}
            onBlocked={(reason) => setNotice({ message: reason, tone: "warning" })}
            onError={(err) => {
              const error = normalizeAppError(err);
              const ui = useUiStore.getState();
              if (ui.activeRepoId) ui.setRepoError(ui.activeRepoId, error);
              else ui.setLastError(error);
            }}
          />

          <div
            className="mx-0.5 h-4 w-px shrink-0 bg-border"
            aria-hidden="true"
          />
        </div>

        <RepoTabBar
          customTitlebar={chromeInfo.customTitlebar}
          onSwitch={handleSwitchTab}
          onCloseTab={handleCloseTab}
          onCloseMany={handleCloseMany}
          onOpenAnother={() => void handleBrowseAndOpen()}
          onOpenQuickSwitcher={() =>
            useUiStore.getState().setQuickSwitcherOpen(true)
          }
          onOpenNetworkSettings={(repoId) => setNetworkDialogRepoId(repoId)}
        />

        <div
          data-tauri-drag-region={chromeInfo.customTitlebar ? "" : undefined}
          className="flex shrink-0 items-center gap-1.5 self-stretch pl-1"
        >
          {openRepos.map((repo) => {
            const active = repo.repoId === activeRepoId;
            return (
              <SyncControls
                key={repo.repoId}
                active={active}
                repo={active ? (currentRepo ?? repo) : repo}
                status={active ? status : undefined}
                onOpenNetworkSettings={(repoId) => setNetworkDialogRepoId(repoId)}
              />
            );
          })}

          {currentRepo && stateTag && (
            <span className="hidden rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro font-semibold text-warning-text md:inline">
              {stateTag}
            </span>
          )}

          <button
            type="button"
            onClick={openCommandPalette}
            title={formatWithShortcut(t("app.commandPalette"), paletteShortcut)}
            aria-label={formatWithShortcut(
              t("app.openCommandPalette"),
              paletteShortcut,
            )}
            data-testid="open-command-palette-button"
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
              commandPaletteOpen
                ? "border-accent-border bg-accent-soft text-accent-text"
                : "border-border bg-control-bg text-text-secondary hover:border-border-strong hover:bg-control-hover hover:text-text-strong"
            }`}
          >
            <Command className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">{t("app.commands")}</span>
          </button>

          <button
            type="button"
            onClick={() => useSettingsStore.getState().openSettings()}
            title={
              availableUpdate
                ? `${formatWithShortcut(t("app.settings"), settingsShortcut)} · ${t("app.updateBanner.available", { version: availableUpdate.version })}`
                : formatWithShortcut(t("app.settings"), settingsShortcut)
            }
            aria-label={
              availableUpdate
                ? `${formatWithShortcut(t("app.openSettings"), settingsShortcut)} (${t("app.updateBanner.available", { version: availableUpdate.version })})`
                : formatWithShortcut(t("app.openSettings"), settingsShortcut)
            }
            data-testid="open-settings-button"
            className={`relative inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
              settingsOpen
                ? "border-accent-border bg-accent-soft text-accent-text"
                : "border-border bg-control-bg text-text-secondary hover:border-border-strong hover:bg-control-hover hover:text-text-strong"
            }`}
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">{t("app.settings")}</span>
            {availableUpdate && (
              <span
                aria-hidden="true"
                data-testid="settings-update-indicator"
                className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent ring-2 ring-chrome"
              />
            )}
          </button>

          {currentRepo && (
            <button
              type="button"
              onClick={handleRefresh}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-control-bg px-2 py-1 text-xs text-text-secondary transition hover:border-border-strong hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              title={formatWithShortcut(t("app.refresh"), refreshShortcut)}
              aria-label={formatWithShortcut(
                t("app.refreshRepo"),
                refreshShortcut,
              )}
              data-testid="refresh-repo-button"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin text-accent-icon" : ""}`}
              />
              <span className="hidden 2xl:inline">{t("app.refresh")}</span>
            </button>
          )}

          {chromeInfo.customTitlebar && (
            <>
              <div
                className="ml-0.5 h-4 w-px shrink-0 bg-border"
                aria-hidden="true"
              />
              <WindowControls onRequestClose={handleRequestExit} />
            </>
          )}
        </div>
      </header>

      {/* Interactive startup update banner */}
      {availableUpdate && !updateBannerDismissed && (
        <div
          role="status"
          data-testid="update-available-banner"
          className="flex flex-wrap items-center justify-between gap-2.5 border-b border-accent-border bg-accent-soft px-4 py-1.5 text-xs text-text"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Download className="h-3.5 w-3.5 shrink-0 text-accent-icon" />
            <span className="font-semibold text-text-strong">
              {t("app.updateBanner.available", {
                version: availableUpdate.version,
              })}
            </span>
            {availableUpdate.isPrerelease && (
              <span className="rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro font-medium text-warning-text">
                {t("settings.updates.prereleaseBadge")}
              </span>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                useSettingsStore.getState().openUpdatesAndCheck()
              }
              data-testid="update-banner-view-button"
              className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-caption font-semibold text-accent-fg transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {t("app.updateBanner.viewAndUpdate")}
            </button>
            <button
              type="button"
              disabled={!settingsCanSave}
              onClick={() =>
                useSettingsStore
                  .getState()
                  .updateUpdates({ skippedVersion: availableUpdate.version })
              }
              data-testid="update-banner-skip-button"
              className="rounded-md border border-border-strong bg-control-bg px-2.5 py-1 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-45"
            >
              {t("app.updateBanner.skipVersion")}
            </button>
            <button
              type="button"
              onClick={() => setUpdateBannerDismissed(true)}
              aria-label={t("app.updateBanner.laterAria")}
              title={t("app.updateBanner.later")}
              data-testid="update-banner-dismiss-button"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-caption font-medium text-text-muted transition hover:bg-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <X className="h-3.5 w-3.5" />
              <span>{t("app.updateBanner.later")}</span>
            </button>
          </div>
        </div>
      )}

      {/* Repository operation status banner */}
      {currentRepo && rebaseState?.operation && !rebaseState.busy && (
        <RepoOperationBanner
          key={JSON.stringify([
            currentRepo.repoId,
            rebaseState.operation,
            conflictCount,
          ])}
          repoId={currentRepo.repoId}
          operation={rebaseState.operation}
          conflictCount={conflictCount}
          onOpenChanges={() => {
            closeAllHistoryForRepo(currentRepo.repoId);
            useUiStore.getState().updateWorkspace(currentRepo.repoId, {
              activeView: "changes",
            });
          }}
          onCompleted={(message) => setNotice({ message, tone: "success" })}
          onLeaveConflict={() => {
            changesPanel.current?.closeConflict();
            setNotice(null);
          }}
        />
      )}

      {(isDesktop &&
        Boolean(currentRepo) &&
        (gitEnvError ||
          (gitEnv && (!gitEnv.supported || Boolean(gitEnv.customPathError))))) && (
        <div
          role="alert"
          className={`flex flex-wrap items-start justify-between gap-3 border-b px-4 py-2 text-xs ${
            gitEnvError || (gitEnv && !gitEnv.supported)
              ? "border-danger-border bg-danger-soft text-danger-text"
              : "border-warning-border bg-warning-soft text-warning-text"
          }`}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            {gitEnvError || (gitEnv && !gitEnv.supported) ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-icon" />
            )}
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold">
                {gitEnvError && !gitEnv
                  ? t("welcome.gitMissingTitle")
                  : gitEnv && !gitEnv.supported
                    ? t("welcome.gitOutdatedTitle", {
                        version: `${gitEnv.major}.${gitEnv.minor}.${gitEnv.patch}`,
                      })
                    : t("welcome.gitCustomPathInvalidTitle")}
              </p>
              <p className="break-words text-caption opacity-90">
                {gitEnvError && !gitEnv
                  ? t("welcome.gitMissingDescription", { minVersion: "2.30.0" })
                  : gitEnv && !gitEnv.supported
                    ? t("welcome.gitOutdatedDescription", {
                        minVersion: gitEnv.minSupported,
                      })
                    : t("welcome.gitCustomPathInvalidDescription", {
                        path: gitEnv?.customPath ?? customGitPath ?? "",
                        error: gitEnv?.customPathError ?? "",
                      })}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => useSettingsStore.getState().openSettings("git")}
              className="rounded border border-border-strong bg-surface px-2.5 py-1 text-caption font-medium text-text hover:bg-control-hover"
            >
              {t("welcome.gitConfigurePathButton")}
            </button>
            <button
              type="button"
              disabled={gitEnvFetching}
              onClick={() => void refetchGitEnv()}
              className="inline-flex items-center gap-1 rounded border border-border-strong bg-surface px-2 py-1 text-caption font-medium text-text hover:bg-control-hover disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3 w-3 ${gitEnvFetching ? "animate-spin text-accent-icon" : ""}`}
              />
              {t("welcome.gitRedetectButton")}
            </button>
          </div>
        </div>
      )}

      {(settingsNotice || configNotice || lastError) && (
        <div className="flex flex-col">
          {settingsNotice && (
            <div className="flex items-start justify-between gap-3 border-b border-warning-border bg-warning-soft px-4 py-2 text-xs text-warning-text">
              <div className="flex min-w-0 items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning-icon" />
                <p className="min-w-0 break-words">{settingsNotice}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => useSettingsStore.getState().openSettings()}
                  className="rounded border border-warning-border bg-surface px-2 py-0.5 text-caption font-medium text-text hover:bg-control-hover"
                >
                  {t("app.settings")}
                </button>
                <button
                  type="button"
                  hidden={Boolean(settingsSaveError)}
                  onClick={() => useSettingsStore.getState().clearLoadNotice()}
                  className="shrink-0 rounded px-1.5 py-0.5 text-warning-text hover:bg-hover"
                >
                  {t("common.dismiss")}
                </button>
              </div>
            </div>
          )}
          {configNotice && (
            <div className="flex items-start justify-between gap-3 border-b border-warning-border bg-warning-soft px-4 py-2 text-xs text-warning-text">
              <div className="flex min-w-0 items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning-icon" />
                <p className="min-w-0 break-words">{configNotice}</p>
              </div>
              <button
                type="button"
                onClick={() => useRepoConfigStore.getState().setNotice(null)}
                className="shrink-0 rounded px-1.5 py-0.5 text-warning-text hover:bg-hover"
              >
                {t("common.dismiss")}
              </button>
            </div>
          )}
          {lastError && (
            <div className="flex items-start justify-between gap-3 border-b border-danger-border bg-danger-soft px-4 py-2 text-xs text-danger-text">
              <div className="flex min-w-0 items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
                <div className="min-w-0">
                  <p className="font-medium">{redactSensitiveText(lastError.message)}</p>
                  {lastError.command && (
                    <p className="mt-0.5 truncate font-mono text-caption opacity-85">
                      $ {redactSensitiveText(lastError.command)}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const payload = [
                      `[${lastError.code}] ${redactSensitiveText(lastError.message)}`,
                      lastError.command
                        ? `Command: ${redactSensitiveText(lastError.command)}`
                        : null,
                      lastError.stderr
                        ? `Stderr:\n${redactSensitiveText(lastError.stderr)}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join("\n");
                    void ipc.copyText(payload).catch((err) => {
                      const ui = useUiStore.getState();
                      if (ui.activeRepoId)
                        ui.setRepoError(ui.activeRepoId, normalizeAppError(err));
                      else ui.setLastError(normalizeAppError(err));
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded border border-danger-border bg-surface px-2 py-0.5 text-caption text-text hover:bg-control-hover"
                >
                  <Copy className="h-3 w-3" />
                  {t("common.copyError")}
                </button>
                <button
                  type="button"
                  onClick={() => useUiStore.getState().setLastError(null)}
                  className="rounded p-0.5 text-danger-text hover:bg-hover"
                  aria-label={t("app.dismissErrorAria")}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main workspace body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {currentRepo ? (
          <>
            <Sidebar
              key={currentRepo.repoId}
              repo={currentRepo}
              changesCount={changesCount}
              conflictCount={conflictCount}
              onOpenRepoPath={handleOpenPath}
              onSwitchRepoTab={handleSwitchTab}
              onOpenNetworkSettings={() => setNetworkDialogRepoId(currentRepo.repoId)}
              onNotice={(message, tone = "success") =>
                setNotice({ message, tone })
              }
            />
            <main className="relative min-w-0 flex-1 overflow-hidden">
              {activeView === "graph" ? (
                <CommitGraphView
                  key={currentRepo.repoId}
                  repoId={currentRepo.repoId}
                  onOpenRepoPath={handleOpenPath}
                  onNotice={(message, tone = "success") =>
                    setNotice({ message, tone })
                  }
                />
              ) : (
                <Suspense fallback={null}>
                  <ChangesPanel
                    ref={changesPanel}
                    key={currentRepo.repoId}
                    repoId={currentRepo.repoId}
                    status={status}
                    isLoading={statusLoading}
                    isBare={currentRepo.info.isBare}
                    onOpenRepoPath={handleOpenPath}
                  />
                </Suspense>
              )}
              {historyWorkspace &&
                historyWorkspace.repoId === currentRepo.repoId && (
                  <div className="absolute inset-0 z-30 overflow-hidden bg-bg">
                    <Suspense
                      fallback={
                        <div className="flex h-full items-center justify-center gap-2 bg-bg text-xs text-text-muted">
                          <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
                          {t("app.loadingFileHistory")}
                        </div>
                      }
                    >
                      <FileHistoryView
                        key={`${currentRepo.repoId}:${historyWorkspace.id}`}
                        repoId={currentRepo.repoId}
                        workspace={historyWorkspace}
                      />
                    </Suspense>
                  </div>
                )}
            </main>
          </>
        ) : (
          <WelcomeScreen
            isDesktop={isDesktop}
            opening={opening}
            pathInput={pathInput}
            setPathInput={setPathInput}
            onBrowse={() => void handleBrowseAndOpen()}
            onPathSubmit={handlePathSubmit}
            onOpenPath={handleOpenPath}
            onOpenManager={() => useUiStore.getState().setRepoManagerOpen(true)}
            onOpenSettings={() => useSettingsStore.getState().openSettings()}
            onOpenCommandPalette={openCommandPalette}
            gitEnv={gitEnv}
            gitEnvError={gitEnvError}
            gitEnvFetching={gitEnvFetching}
            onOpenGitSettings={() =>
              useSettingsStore.getState().openSettings("git")
            }
            onRetryGitDetect={() => void refetchGitEnv()}
          />
        )}
      </div>

      {/* Interactive rebase dialogs */}
      {currentRepo && isDesktop && rebaseState?.pendingPlan && (
        <Suspense fallback={null}>
          <RebasePlanDialog
            key={`${rebaseState.pendingPlan.baseOid}:${rebaseState.pendingPlan.headOid}`}
            repoId={currentRepo.repoId}
            plan={rebaseState.pendingPlan}
          />
        </Suspense>
      )}
      {currentRepo && isDesktop && rebaseState?.pendingMessage && (
        <RebaseMessageDialog
          key={rebaseState.pendingMessage.id}
          repoId={currentRepo.repoId}
          request={rebaseState.pendingMessage}
        />
      )}

      {pendingLeave && (
        <ConflictDialog
          title={t("app.unsavedConflictTitle")}
          tone="warning"
          onCancel={cancelLeave}
          footer={
            <>
              <button
                type="button"
                onClick={cancelLeave}
                className={dialogSecondaryButton}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={confirmLeave}
                className={dialogDangerButton}
              >
                {t("app.discardAndContinue")}
              </button>
            </>
          }
        >
          {pendingLeave.entries.length > 1 ? (
            <>
              <p>
                {t("app.unsavedConflictMultiBody", {
                  purpose: pendingLeave.purpose,
                  count: pendingLeave.entries.length,
                })}
              </p>
              <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-warning-border bg-warning-soft p-2 font-mono text-caption text-warning-text">
                {pendingLeave.entries.map((entry) => (
                  <li key={entry.repoId} className="break-all">
                    {entry.path}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="break-words">
              {t("app.unsavedConflictSingleBody", {
                purpose: pendingLeave.purpose,
                path: pendingLeave.path,
              })}
            </p>
          )}
          <p className="text-caption text-text-muted">
            {t("app.unsavedConflictHint")}
          </p>
        </ConflictDialog>
      )}

      {notice && (
        <div
          role="status"
          className={`fixed right-4 bottom-10 z-40 flex max-w-md items-center gap-2 rounded-md border bg-popover px-3 py-2 text-xs shadow-xl ${
            notice.tone === "warning"
              ? "border-warning-border text-warning-text"
              : "border-success-border text-success-text"
          }`}
        >
          <span className="min-w-0">{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-0.5 text-text-muted hover:bg-hover hover:text-text-strong"
            aria-label={t("app.dismissNoticeAria")}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {commandPaletteOpen && paletteSnapshot && (
        <Suspense fallback={null}>
          <CommandPalette
            snapshot={paletteSnapshot}
            onClose={closeCommandPalette}
            onBlocked={(reason) => setNotice({ message: reason, tone: "warning" })}
            onError={(err) => {
              const error = normalizeAppError(err);
              const ui = useUiStore.getState();
              if (ui.activeRepoId) ui.setRepoError(ui.activeRepoId, error);
              else ui.setLastError(error);
            }}
          />
        </Suspense>
      )}

      {quickSwitcherOpen && (
        <Suspense fallback={null}>
          <QuickSwitcher
            onClose={() => useUiStore.getState().setQuickSwitcherOpen(false)}
            onChoose={handleQuickChoose}
          />
        </Suspense>
      )}

      {repoManagerOpen && (
        <Suspense fallback={null}>
          <RepoManagerDialog
            onClose={() => useUiStore.getState().setRepoManagerOpen(false)}
            onOpenPath={requestOpenPath}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsDialog
            prepareInstall={async () => {
              const checkDrafts = () => {
                if (Object.keys(useConflictGuardStore.getState().dirty).length) {
                  throw new Error(translateStatic("settings.updates.unsavedConflicts"));
                }
              };
              checkDrafts();
              await Promise.all([flushConfigRef.current(true), useSettingsStore.getState().flushPendingSave()]);
              const error = useSettingsStore.getState().saveError;
              if (error) throw new Error(error);
              checkDrafts();
            }}
            onClose={() => useSettingsStore.getState().closeSettings()}
          />
        </Suspense>
      )}

      {aboutOpen && (
        <Suspense fallback={null}>
          <AboutDialog
            gitEnv={gitEnv}
            availableUpdateVersion={availableUpdate?.version ?? null}
            onClose={() => setAboutOpen(false)}
            onOpenUpdates={() =>
              useSettingsStore.getState().openUpdatesAndCheck()
            }
            onOpenDiagnostics={() =>
              useSettingsStore.getState().openSettings("diagnostics")
            }
          />
        </Suspense>
      )}

      {networkDialogRepoId &&
        (() => {
          const targetRepo = openRepos.find(
            (repo) => repo.repoId === networkDialogRepoId,
          );
          if (!targetRepo) return null;
          return (
            <Suspense fallback={null}>
              <RepoNetworkDialog
                key={targetRepo.repoId}
                repo={
                  targetRepo.repoId === activeRepoId && currentRepo
                    ? currentRepo
                    : targetRepo
                }
                onClose={() => setNetworkDialogRepoId(null)}
                onSaved={(message) => setNotice({ message, tone: "success" })}
              />
            </Suspense>
          );
        })()}

      {/* Collapsible Git Command Log drawer */}
      <CommandLogDrawer />

      {/* Bottom status bar */}
      <footer className="flex min-h-6 shrink-0 items-center justify-between border-t border-border bg-chrome px-3 py-0.5 text-caption text-text-muted select-none">
        <div className="flex min-w-0 items-center gap-3">
          {currentRepo ? (
            <span className="truncate font-mono text-text-faint">
              {currentRepo.info.rootPath}
            </span>
          ) : (
            <span className="text-text-faint">{t("app.noRepoOpen")}</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {gitEnv ? (
            <button
              type="button"
              onClick={() => useSettingsStore.getState().openSettings("git")}
              className={`rounded px-1 py-0.5 transition hover:bg-hover ${
                gitEnv.supported
                  ? "text-text-muted hover:text-text-strong"
                  : "font-medium text-danger-text"
              }`}
              title={`${gitEnv.versionRaw} (${gitEnv.executable})`}
            >
              {t("app.gitVersion", {
                version: `${gitEnv.major}.${gitEnv.minor}.${gitEnv.patch}`,
              })}
              {!gitEnv.supported &&
                ` (${t("app.gitVersionUnsupported", {
                  version: gitEnv.minSupported,
                })})`}
            </button>
          ) : isDesktop && gitEnvError ? (
            <button
              type="button"
              onClick={() => useSettingsStore.getState().openSettings("git")}
              className="rounded px-1 py-0.5 font-medium text-danger-text transition hover:bg-hover"
            >
              {t("app.gitMissingBadge")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => useUiStore.getState().toggleCommandLog()}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
              commandLogOpen
                ? "bg-accent-soft text-accent-text"
                : "text-text-muted hover:bg-hover hover:text-text-strong"
            }`}
          >
            <Terminal className="h-3 w-3" />
            <span>{t("app.commandLog")}</span>
          </button>
        </div>
      </footer>
    </div>
  );
}
