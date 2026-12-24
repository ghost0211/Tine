import {
  AlertTriangle,
  Clock,
  Command,
  FolderGit2,
  FolderKanban,
  FolderOpen,
  Settings,
  Star,
  Trash2,
} from "lucide-react";
import type { FormEvent } from "react";
import { useMemo } from "react";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import {
  formatWithShortcut,
  useCommandShortcutLabel,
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
}: WelcomeScreenProps) {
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

  return (
    <main className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-bg p-5">
      <div className="grid w-full max-w-4xl gap-4 lg:grid-cols-[1.05fr_1fr]">
        <section className="rounded-xl border border-border bg-panel p-5 shadow-xl">
          <div className="flex items-center gap-3">
            <img src="/tine-icon.svg" alt="Tine" className="h-11 w-11" />
            <div>
              <h1 className="text-xl font-semibold text-text-strong">
                Welcome to Tine
              </h1>
              <p className="text-xs text-text-muted">
                Fast, lightweight Git desktop client
              </p>
            </div>
          </div>

          {!isDesktop && (
            <div className="mt-4 rounded-md border border-warning-border bg-warning-soft p-3 text-xs text-warning-text">
              Running in browser preview mode. Launch with{" "}
              <code className="rounded bg-surface px-1.5 py-0.5 font-mono text-text">
                pnpm tauri dev
              </code>{" "}
              to connect to the Rust Git engine.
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
              Open Local Repository...
            </button>

            <form onSubmit={onPathSubmit} className="flex gap-2">
              <input
                type="text"
                value={pathInput}
                onChange={(event) => setPathInput(event.target.value)}
                placeholder="/path/to/git/repository"
                className="min-w-0 flex-1 rounded-lg border border-input-border bg-input-bg px-3 py-2 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              />
              <button
                type="submit"
                disabled={opening || !pathInput.trim() || !isDesktop}
                className="rounded-lg border border-border-strong bg-control-bg px-3.5 py-2 text-xs font-medium text-text-strong transition hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
              >
                Open
              </button>
            </form>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={onOpenManager}
                title="Manage Repositories"
                aria-label="Manage Repositories"
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-control-bg px-2.5 py-2 text-xs text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <FolderKanban className="h-3.5 w-3.5 shrink-0" />
                <span>Repositories…</span>
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                title={formatWithShortcut("Open Settings", settingsShortcut)}
                aria-label={formatWithShortcut("Open Settings", settingsShortcut)}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-control-bg px-2.5 py-2 text-xs text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Settings className="h-3.5 w-3.5 shrink-0" />
                <span>Settings…</span>
                {settingsShortcut && (
                  <kbd className="rounded border border-border bg-surface-subtle px-1 py-0.2 font-mono text-micro text-text-faint">
                    {settingsShortcut}
                  </kbd>
                )}
              </button>
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title={formatWithShortcut("Command Palette", paletteShortcut)}
                aria-label={formatWithShortcut("Open Command Palette", paletteShortcut)}
                data-testid="welcome-command-palette-button"
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-control-bg px-2.5 py-2 text-xs text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:col-span-2"
              >
                <Command className="h-3.5 w-3.5 shrink-0 text-accent-icon" />
                <span>Command Palette…</span>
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
              Restore saved tabs and active repository on startup
            </label>
          </div>

          {config.favorites.length > 0 && (
            <div className="mt-5 border-t border-border pt-4">
              <h2 className="mb-2 flex items-center gap-1.5 text-caption font-semibold tracking-wider text-text-muted uppercase">
                <Star className="h-3.5 w-3.5 text-warning-icon" />
                Favorites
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
                            Unavailable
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
              Recent Repositories
            </h2>
            <span className="text-micro text-text-faint">
              {config.recent.length}
            </span>
          </div>
          {recent.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center text-xs text-text-faint">
              <FolderGit2 className="h-8 w-8 text-text-disabled" />
              <p>Open a local repository to see it here.</p>
            </div>
          ) : (
            <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
              {recent.map((entry) => {
                const favorite = config.favorites.some(
                  (item) => item.path === entry.path,
                );
                const missing = missingSet.has(entry.path);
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
                            {entry.name || entry.path}
                          </span>
                          {missing && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-danger-border bg-danger-soft px-1 text-micro text-danger-text">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              Unavailable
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
                          .toggleFavorite(
                            entry.path,
                            entry.name || entry.path,
                          )
                      }
                      title={
                        favorite ? "Remove from Favorites" : "Add to Favorites"
                      }
                      aria-label={
                        favorite
                          ? `Remove ${entry.name ?? entry.path} from favorites`
                          : `Add ${entry.name ?? entry.path} to favorites`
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
                      title="Remove from Recent (does not delete files)"
                      aria-label={`Remove ${entry.name ?? entry.path} from recent`}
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
