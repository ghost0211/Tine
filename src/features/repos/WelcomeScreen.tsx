import {
  AlertTriangle,
  Clock,
  FolderGit2,
  FolderOpen,
  Settings2,
  Star,
  Trash2,
} from "lucide-react";
import type { FormEvent } from "react";
import { useMemo } from "react";
import { useRepoConfigStore } from "@/stores/repoConfigStore";

interface WelcomeScreenProps {
  isDesktop: boolean;
  opening: boolean;
  pathInput: string;
  setPathInput: (value: string) => void;
  onBrowse: () => void;
  onPathSubmit: (event: FormEvent) => void;
  onOpenPath: (path: string) => void;
  onOpenManager: () => void;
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
}: WelcomeScreenProps) {
  const config = useRepoConfigStore((s) => s.config);
  const missingPaths = useRepoConfigStore((s) => s.missingPaths);
  const missingSet = useMemo(() => new Set(missingPaths), [missingPaths]);
  const recent = config.recent.slice(0, 12);
  const groupsById = useMemo(
    () => new Map(config.groups.map((group) => [group.id, group.name])),
    [config.groups],
  );

  return (
    <main className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-5">
      <div className="grid w-full max-w-4xl gap-4 lg:grid-cols-[1.05fr_1fr]">
        <section className="rounded-xl border border-slate-800 bg-[var(--tine-panel)] p-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <img src="/tine-icon.svg" alt="Tine" className="h-11 w-11" />
            <div>
              <h1 className="text-xl font-semibold text-white">Welcome to Tine</h1>
              <p className="text-xs text-slate-400">
                Fast, lightweight Git desktop client
              </p>
            </div>
          </div>

          {!isDesktop && (
            <div className="mt-4 rounded-md border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200">
              Running in browser preview mode. Launch with{" "}
              <code className="rounded bg-slate-900 px-1.5 py-0.5 font-mono">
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
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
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
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={opening || !pathInput.trim() || !isDesktop}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-100 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Open
              </button>
            </form>

            <button
              type="button"
              onClick={onOpenManager}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300 transition hover:border-slate-600 hover:text-white"
            >
              <Settings2 className="h-3.5 w-3.5" />
              Manage Repositories &amp; Favorites...
            </button>

            <label className="mt-1 flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                checked={config.restoreWorkspace}
                onChange={(event) =>
                  useRepoConfigStore
                    .getState()
                    .setRestoreWorkspace(event.target.checked)
                }
                className="h-3.5 w-3.5 accent-emerald-500"
              />
              Restore saved tabs and active repository on startup
            </label>
          </div>

          {config.favorites.length > 0 && (
            <div className="mt-5 border-t border-slate-800 pt-4">
              <h2 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                <Star className="h-3.5 w-3.5 text-amber-400" />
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
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-50"
                      >
                        <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            {favorite.name}
                            {favorite.groupId && (
                              <span className="ml-1.5 text-[10px] text-sky-300">
                                {groupsById.get(favorite.groupId) ?? ""}
                              </span>
                            )}
                          </span>
                          <span className="block truncate font-mono text-[10px] text-slate-500">
                            {favorite.path}
                          </span>
                        </span>
                        {missing && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-rose-500/35 bg-rose-500/10 px-1 text-[9px] text-rose-200">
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

        <section className="flex min-h-[280px] flex-col rounded-xl border border-slate-800 bg-[var(--tine-panel)] p-4 shadow-2xl">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <Clock className="h-3.5 w-3.5" />
              Recent Repositories
            </h2>
            <span className="text-[10px] text-slate-500">
              {config.recent.length}
            </span>
          </div>
          {recent.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center text-xs text-slate-500">
              <FolderGit2 className="h-8 w-8 text-slate-700" />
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
                    className="group flex items-center gap-1 rounded-md pr-1 hover:bg-slate-800/70"
                  >
                    <button
                      type="button"
                      disabled={opening || !isDesktop}
                      onClick={() => onOpenPath(entry.path)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs text-slate-300 transition hover:text-white disabled:opacity-50"
                    >
                      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate font-medium">
                            {entry.name || entry.path}
                          </span>
                          {missing && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-rose-500/35 bg-rose-500/10 px-1 text-[9px] text-rose-200">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              Unavailable
                            </span>
                          )}
                        </span>
                        <span className="block truncate font-mono text-[10px] text-slate-500">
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
                      className="shrink-0 rounded p-1 text-slate-500 hover:bg-amber-500/15 hover:text-amber-300"
                    >
                      {favorite ? (
                        <Star className="h-3.5 w-3.5 fill-current text-amber-400" />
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
                      className="shrink-0 rounded p-1 text-slate-500 opacity-0 hover:bg-rose-500/15 hover:text-rose-300 group-hover:opacity-100 focus:opacity-100"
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
