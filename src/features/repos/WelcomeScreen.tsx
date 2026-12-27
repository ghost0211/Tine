import { QueryClientContext } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Clock,
  Command,
  FolderGit2,
  FolderKanban,
  FolderOpen,
  RefreshCw,
  Settings,
  Star,
  Trash2,
} from "lucide-react";
import type { FormEvent } from "react";
import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { useI18n } from "@/i18n";
import { normalizeAppError } from "@/lib/ipc";
import type { GitEnvironment } from "@/lib/types";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import {
  formatWithShortcut,
  useCommandShortcutLabel,
  useSettingsStore,
} from "@/stores/settingsStore";

interface WelcomeScreenProps {
  isDesktop: boolean;
  opening: boolean;
  pathInput: string;
  setPathInput: (value: string) => void;
  onBrowse: () => void;
  onPathSubmit: (event: FormEvent) => void;
  onOpenPath: (path: string) => void;
  onOpenManager: () => void;
  onOpenSettings: () => void;
  onOpenCommandPalette: () => void;
  gitEnv?: GitEnvironment | null;
  gitEnvError?: unknown;
  gitEnvFetching?: boolean;
  onOpenGitSettings?: () => void;
  onRetryGitDetect?: () => void;
}

export function WelcomeScreen({
  isDesktop,
  opening,
  pathInput,
  setPathInput,
  onBrowse,
  onPathSubmit,
  onOpenPath,
  onOpenManager,
  onOpenSettings,
  onOpenCommandPalette,
  gitEnv: gitEnvProp,
  gitEnvError: gitEnvErrorProp,
  gitEnvFetching: gitEnvFetchingProp,
  onOpenGitSettings,
  onRetryGitDetect,
}: WelcomeScreenProps) {
  const { t } = useI18n();
  const queryClient = useContext(QueryClientContext);
  const customGitPath = useSettingsStore((s) => s.persistedGit.customGitPath);
  const gitEnvQueryKey = useMemo(
    () => ["gitEnv", customGitPath ?? ""] as const,
    [customGitPath],
  );
  const hasExplicitGitState =
    gitEnvProp !== undefined || gitEnvErrorProp !== undefined;

  const getGitQuerySnapshot = useCallback(
    () =>
      queryClient && !hasExplicitGitState
        ? queryClient.getQueryState<GitEnvironment>(gitEnvQueryKey)
        : undefined,
    [gitEnvQueryKey, hasExplicitGitState, queryClient],
  );

  const cachedGitState = useSyncExternalStore(
    useCallback(
      (onStoreChange) => {
        if (!queryClient || hasExplicitGitState) return () => {};
        return queryClient.getQueryCache().subscribe((event) => {
          if (
            Array.isArray(event.query.queryKey) &&
            event.query.queryKey[0] === "gitEnv"
          ) {
            onStoreChange();
          }
        });
      },
      [hasExplicitGitState, queryClient],
    ),
    getGitQuerySnapshot,
    getGitQuerySnapshot,
  );

  const gitEnv =
    gitEnvProp !== undefined ? gitEnvProp : (cachedGitState?.data ?? undefined);
  const gitEnvError =
    gitEnvErrorProp !== undefined
      ? gitEnvErrorProp
      : (cachedGitState?.error ?? null);
  const gitEnvFetching =
    gitEnvFetchingProp !== undefined
      ? gitEnvFetchingProp
      : cachedGitState?.fetchStatus === "fetching";

  const gitMissing =
    isDesktop && !gitEnv && (Boolean(gitEnvError) || gitEnvProp === null);
  const gitOutdated = isDesktop && Boolean(gitEnv && !gitEnv.supported);
  const gitCustomPathInvalid =
    isDesktop && Boolean(gitEnv && gitEnv.supported && gitEnv.customPathError);
  const showGitGuidance = gitMissing || gitOutdated || gitCustomPathInvalid;
  const gitGuidanceIsDanger = gitMissing || gitOutdated;
  const gitErrorMessage = gitEnvError
    ? normalizeAppError(gitEnvError).message
    : null;

  const config = useRepoConfigStore((s) => s.config);
  const missingPaths = useRepoConfigStore((s) => s.missingPaths);
  const missingSet = useMemo(() => new Set(missingPaths), [missingPaths]);
  const recent = config.recent.slice(0, 12);
  const groupsById = useMemo(
    () => new Map(config.groups.map((group) => [group.id, group.name])),
    [config.groups],
  );
  const settingsShortcut = useCommandShortcutLabel("app.openSettings");
  const paletteShortcut = useCommandShortcutLabel("app.openCommandPalette");
  const previewNoticeParts = t("welcome.browserPreviewNotice", {
    command: "\0",
  }).split("\0");

  return (
    <main className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-bg p-5">
      <div className="grid w-full max-w-4xl gap-4 lg:grid-cols-[1.05fr_1fr]">
        <section className="rounded-xl border border-border bg-panel p-5 shadow-xl">
          <div className="flex items-center gap-3">
            <img src="/tine-icon.svg" alt={t("app.name")} className="h-11 w-11" />
            <div>
              <h1 className="text-xl font-semibold text-text-strong">
                {t("welcome.title")}
              </h1>
              <p className="text-xs text-text-muted">
                {t("welcome.subtitle")}
              </p>
            </div>
          </div>

          {!isDesktop && (
            <div className="mt-4 rounded-md border border-warning-border bg-warning-soft p-3 text-xs text-warning-text">
              {previewNoticeParts[0]}
              <code className="rounded bg-surface px-1.5 py-0.5 font-mono text-text">
                pnpm tauri dev
              </code>
              {previewNoticeParts[1] ?? ""}
            </div>
          )}

          {showGitGuidance && (
            <div
              role="alert"
              data-testid="welcome-git-guidance"
              className={`mt-4 space-y-2.5 rounded-lg border p-3.5 text-xs ${
                gitGuidanceIsDanger
                  ? "border-danger-border bg-danger-soft text-danger-text"
                  : "border-warning-border bg-warning-soft text-warning-text"
              }`}
            >
              <div className="flex items-start gap-2">
                {gitGuidanceIsDanger ? (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-icon" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-semibold">
                    {gitMissing
                      ? t("welcome.gitMissingTitle")
                      : gitOutdated && gitEnv
                        ? t("welcome.gitOutdatedTitle", {
                            version: `${gitEnv.major}.${gitEnv.minor}.${gitEnv.patch}`,
                          })
                        : t("welcome.gitCustomPathInvalidTitle")}
                  </p>
                  <p className="break-words text-caption opacity-90">
                    {gitMissing
                      ? t("welcome.gitMissingDescription", {
                          minVersion: "2.30.0",
                        })
                      : gitOutdated && gitEnv
                        ? t("welcome.gitOutdatedDescription", {
                            minVersion: gitEnv.minSupported,
                          })
                        : t("welcome.gitCustomPathInvalidDescription", {
                            path: gitEnv?.customPath ?? customGitPath ?? "",
                            error: gitEnv?.customPathError ?? "",
                          })}
                  </p>
                  {gitMissing && gitErrorMessage && (
                    <p className="break-words rounded border border-border bg-surface px-2 py-1 font-mono text-micro text-text-secondary">
                      {gitErrorMessage}
                    </p>
                  )}
                  {gitOutdated && gitEnv && (
                    <p className="break-all rounded border border-border bg-surface px-2 py-1 font-mono text-micro text-text-secondary">
                      {gitEnv.versionRaw} ({gitEnv.executable})
                    </p>
                  )}
                  {gitOutdated && gitEnv?.customPathError && (
                    <p className="break-words text-micro opacity-90">
                      {t("welcome.gitCustomPathInvalidDescription", {
                        path: gitEnv.customPath ?? customGitPath ?? "",
                        error: gitEnv.customPathError,
                      })}
                    </p>
                  )}
                </div>
              </div>

              {(gitMissing || gitOutdated) && (
                <ul className="space-y-0.5 border-t border-border/60 pt-2 text-micro text-text-secondary">
                  <li>{t("welcome.gitInstallGuideWindows")}</li>
                  <li>{t("welcome.gitInstallGuideMacos")}</li>
                  <li>{t("welcome.gitInstallGuideLinux")}</li>
                </ul>
              )}

              {(onOpenGitSettings || onRetryGitDetect) && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {onOpenGitSettings && (
                    <button
                      type="button"
                      data-testid="welcome-configure-git-button"
                      onClick={onOpenGitSettings}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-surface px-2.5 py-1 text-caption font-medium text-text-strong transition hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    >
                      <Settings className="h-3 w-3 shrink-0" />
                      {t("welcome.gitConfigurePathButton")}
                    </button>
                  )}
                  {onRetryGitDetect && (
                    <button
                      type="button"
                      data-testid="welcome-retry-git-button"
                      disabled={gitEnvFetching}
                      onClick={onRetryGitDetect}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-surface px-2.5 py-1 text-caption font-medium text-text-strong transition hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 shrink-0 ${gitEnvFetching ? "animate-spin text-accent-icon" : ""}`}
                      />
                      {t("welcome.gitRedetectButton")}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="mt-5 flex flex-col gap-3">
            <button
              type="button"
              disabled={opening || !isDesktop}
              onClick={onBrowse}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-accent-fg transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <FolderOpen className="h-4 w-4" />
              {t("welcome.openLocalRepo")}
            </button>

            <form onSubmit={onPathSubmit} className="flex gap-2">
              <input
                type="text"
                value={pathInput}
                onChange={(event) => setPathInput(event.target.value)}
                placeholder={t("welcome.pathPlaceholder")}
                className="min-w-0 flex-1 rounded-lg border border-input-border bg-input-bg px-3 py-2 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              />
              <button
                type="submit"
                disabled={opening || !pathInput.trim() || !isDesktop}
                className="rounded-lg border border-border-strong bg-control-bg px-3.5 py-2 text-xs font-medium text-text-strong transition hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t("common.open")}
              </button>
            </form>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={onOpenManager}
                title={t("welcome.manageRepositories")}
                aria-label={t("welcome.manageRepositories")}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-control-bg px-2.5 py-2 text-xs text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <FolderKanban className="h-3.5 w-3.5 shrink-0" />
                <span>{t("welcome.repositoriesButton")}</span>
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                title={formatWithShortcut(t("app.openSettings"), settingsShortcut)}
                aria-label={formatWithShortcut(t("app.openSettings"), settingsShortcut)}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-control-bg px-2.5 py-2 text-xs text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Settings className="h-3.5 w-3.5 shrink-0" />
                <span>{t("welcome.settingsButton")}</span>
                {settingsShortcut && (
                  <kbd className="rounded border border-border bg-surface-subtle px-1 py-0.2 font-mono text-micro text-text-faint">
                    {settingsShortcut}
                  </kbd>
                )}
              </button>
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title={formatWithShortcut(t("app.commandPalette"), paletteShortcut)}
                aria-label={formatWithShortcut(t("app.openCommandPalette"), paletteShortcut)}
                data-testid="welcome-command-palette-button"
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-control-bg px-2.5 py-2 text-xs text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:col-span-2"
              >
                <Command className="h-3.5 w-3.5 shrink-0 text-accent-icon" />
                <span>{t("welcome.commandPaletteButton")}</span>
                {paletteShortcut && (
                  <kbd className="rounded border border-border bg-surface-subtle px-1 py-0.2 font-mono text-micro text-text-faint">
                    {paletteShortcut}
                  </kbd>
                )}
              </button>
            </div>

            <label className="mt-1 flex cursor-pointer items-center gap-2 text-caption text-text-muted">
              <input
                type="checkbox"
                checked={config.restoreWorkspace}
                onChange={(event) =>
                  useRepoConfigStore
                    .getState()
                    .setRestoreWorkspace(event.target.checked)
                }
                className="h-3.5 w-3.5 accent-accent"
              />
              {t("welcome.restoreWorkspace")}
            </label>
          </div>

          {config.favorites.length > 0 && (
            <div className="mt-5 border-t border-border pt-4">
              <h2 className="mb-2 flex items-center gap-1.5 text-caption font-semibold tracking-wider text-text-muted uppercase">
                <Star className="h-3.5 w-3.5 text-warning-icon" />
                {t("welcome.favorites")}
              </h2>
              <ul className="max-h-32 space-y-1 overflow-y-auto pr-1">
                {config.favorites.map((favorite) => {
                  const missing = missingSet.has(favorite.path);
                  return (
                    <li key={favorite.path}>
                      <button
                        type="button"
                        disabled={opening || !isDesktop}
                        onClick={() => onOpenPath(favorite.path)}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-text-secondary transition hover:bg-hover hover:text-text-strong disabled:opacity-50"
                      >
                        <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            {favorite.name}
                            {favorite.groupId && (
                              <span className="ml-1.5 text-micro text-info-text">
                                {groupsById.get(favorite.groupId) ?? ""}
                              </span>
                            )}
                          </span>
                          <span className="block truncate font-mono text-micro text-text-faint">
                            {favorite.path}
                          </span>
                        </span>
                        {missing && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-danger-border bg-danger-soft px-1 text-micro text-danger-text">
                            <AlertTriangle className="h-2.5 w-2.5" />
                            {t("common.unavailable")}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>

        <section className="flex min-h-[280px] flex-col rounded-xl border border-border bg-panel p-4 shadow-xl">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-caption font-semibold tracking-wider text-text-muted uppercase">
              <Clock className="h-3.5 w-3.5" />
              {t("welcome.recentRepositories")}
            </h2>
            <span className="text-micro text-text-faint">
              {config.recent.length}
            </span>
          </div>
          {recent.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center text-xs text-text-faint">
              <FolderGit2 className="h-8 w-8 text-text-disabled" />
              <p>{t("welcome.noRecentRepos")}</p>
            </div>
          ) : (
            <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
              {recent.map((entry) => {
                const favorite = config.favorites.some(
                  (item) => item.path === entry.path,
                );
                const missing = missingSet.has(entry.path);
                const repoLabel = entry.name || entry.path;
                return (
                  <li
                    key={entry.path}
                    className="group flex items-center gap-1 rounded-md pr-1 hover:bg-hover"
                  >
                    <button
                      type="button"
                      disabled={opening || !isDesktop}
                      onClick={() => onOpenPath(entry.path)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs text-text-secondary transition hover:text-text-strong disabled:opacity-50"
                    >
                      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-accent-icon" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate font-medium">
                            {repoLabel}
                          </span>
                          {missing && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-danger-border bg-danger-soft px-1 text-micro text-danger-text">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              {t("common.unavailable")}
                            </span>
                          )}
                        </span>
                        <span className="block truncate font-mono text-micro text-text-faint">
                          {entry.path}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        useRepoConfigStore
                          .getState()
                          .toggleFavorite(entry.path, repoLabel)
                      }
                      title={
                        favorite
                          ? t("welcome.removeFromFavorites")
                          : t("welcome.addToFavorites")
                      }
                      aria-label={
                        favorite
                          ? t("welcome.removeFavoriteAria", { name: repoLabel })
                          : t("welcome.addFavoriteAria", { name: repoLabel })
                      }
                      className="shrink-0 rounded p-1 text-text-faint hover:bg-warning-soft hover:text-warning-icon"
                    >
                      {favorite ? (
                        <Star className="h-3.5 w-3.5 fill-current text-warning-icon" />
                      ) : (
                        <Star className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        useRepoConfigStore
                          .getState()
                          .removeRecent(entry.path)
                      }
                      title={t("welcome.removeFromRecent")}
                      aria-label={t("welcome.removeRecentAria", {
                        name: repoLabel,
                      })}
                      className="shrink-0 rounded p-1 text-text-faint opacity-0 hover:bg-danger-soft hover:text-danger-icon group-hover:opacity-100 focus:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
