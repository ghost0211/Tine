import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  FolderGit2,
  FolderOpen,
  Pencil,
  Plus,
  Star,
  StarOff,
  Trash2,
  X,
} from "lucide-react";
import type { FavoriteRepoRecord } from "@/lib/types";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import { useUiStore } from "@/stores/uiStore";
import { dialogSecondaryButton } from "@/features/conflict/ConflictDialog";

interface RepoManagerDialogProps {
  onClose: () => void;
  onOpenPath: (path: string) => Promise<boolean>;
}

function FavoriteRow({
  favorite,
  groupId,
  groups,
  isOpen,
  missing,
  onOpen,
  onMove,
  onRemove,
}: {
  favorite: FavoriteRepoRecord;
  groupId: string | null;
  groups: { id: string; name: string }[];
  isOpen: boolean;
  missing: boolean;
  onOpen: (path: string) => void;
  onMove: (path: string, groupId: string | null) => void;
  onRemove: (path: string) => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-xs">
      <FolderGit2
        className={`h-3.5 w-3.5 shrink-0 ${isOpen ? "text-emerald-400" : "text-slate-400"}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-slate-100">
            {favorite.name}
          </span>
          {isOpen && (
            <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1 text-[9px] text-emerald-200">
              Open
            </span>
          )}
          {missing && (
            <span className="inline-flex items-center gap-0.5 rounded border border-rose-500/35 bg-rose-500/10 px-1 text-[9px] text-rose-200">
              <AlertTriangle className="h-2.5 w-2.5" />
              Unavailable
            </span>
          )}
        </div>
        <div
          className="truncate font-mono text-[10px] text-slate-500"
          title={favorite.path}
        >
          {favorite.path}
        </div>
      </div>
      <select
        aria-label={`Group for ${favorite.name}`}
        value={groupId ?? ""}
        onChange={(event) =>
          onMove(favorite.path, event.target.value || null)
        }
        className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] text-slate-300 outline-none focus:border-emerald-500/70"
      >
        <option value="">Ungrouped</option>
        {groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => onOpen(favorite.path)}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-emerald-500/50 hover:text-white"
      >
        Open
      </button>
      <button
        type="button"
        onClick={() => onRemove(favorite.path)}
        title="Remove from Favorites (does not delete files)"
        aria-label={`Remove ${favorite.name} from favorites`}
        className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
      >
        <StarOff className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}

export function RepoManagerDialog({
  onClose,
  onOpenPath,
}: RepoManagerDialogProps) {
  const config = useRepoConfigStore((s) => s.config);
  const missingPaths = useRepoConfigStore((s) => s.missingPaths);
  const openRepos = useUiStore((s) => s.openRepos);
  const [newGroupName, setNewGroupName] = useState("");
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupName, setEditingGroupName] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const openPaths = useMemo(
    () => new Set(openRepos.map((repo) => repo.info.rootPath)),
    [openRepos],
  );
  const missingSet = useMemo(() => new Set(missingPaths), [missingPaths]);
  const favoritesByGroup = useMemo(() => {
    const grouped = new Map<string, FavoriteRepoRecord[]>();
    grouped.set("", []);
    for (const group of config.groups) grouped.set(group.id, []);
    for (const favorite of config.favorites) {
      const key = favorite.groupId ?? "";
      const bucket = grouped.get(key) ?? grouped.get("");
      if (bucket) bucket.push(favorite);
    }
    return grouped;
  }, [config.favorites, config.groups]);

  const openPath = async (path: string) => {
    setError(null);
    const ok = await onOpenPath(path);
    if (ok) onClose();
  };

  const createGroup = () => {
    const name = newGroupName.trim();
    if (!name) return;
    const group = useRepoConfigStore.getState().createGroup(name);
    if (!group) {
      setError(`A group named "${name}" already exists.`);
      return;
    }
    setNewGroupName("");
    setError(null);
  };

  const saveGroupRename = (groupId: string) => {
    const name = editingGroupName.trim();
    if (!name) return;
    useRepoConfigStore.getState().renameGroup(groupId, name);
    setEditingGroupId(null);
    setEditingGroupName("");
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      role="presentation"
      data-tine-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Repository manager"
        className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[var(--tine-panel)] text-xs text-slate-200 shadow-2xl"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Repositories</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Recent repositories, favorites and groups. Removing entries only
              changes Tine&apos;s configuration — files on disk are never deleted.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close repository manager"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
          {error && (
            <div className="flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-950/35 px-3 py-2 text-[11px] text-rose-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1">{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="rounded px-1 hover:bg-rose-900/50"
              >
                Dismiss
              </button>
            </div>
          )}

          <label className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-800 bg-slate-900/50 px-3 py-2">
            <input
              type="checkbox"
              checked={config.restoreWorkspace}
              onChange={(event) =>
                useRepoConfigStore
                  .getState()
                  .setRestoreWorkspace(event.target.checked)
              }
              className="mt-0.5 h-3.5 w-3.5 accent-emerald-500"
            />
            <span>
              <span className="block font-medium text-slate-200">
                Restore workspace on startup
              </span>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                Reopen tabs in their saved order and restore the active repository.
                No Fetch or write operation runs automatically.
              </span>
            </span>
          </label>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                <Clock className="h-3.5 w-3.5" />
                Recent repositories ({config.recent.length})
              </h3>
            </div>
            {config.recent.length === 0 ? (
              <p className="rounded-md border border-dashed border-slate-800 px-3 py-3 text-[11px] text-slate-500">
                No recent repositories yet. Open a local Git repository to add it here.
              </p>
            ) : (
              <ul className="space-y-1">
                {config.recent.map((entry) => {
                  const favorite = config.favorites.some(
                    (item) => item.path === entry.path,
                  );
                  const missing = missingSet.has(entry.path);
                  return (
                    <li
                      key={entry.path}
                      className="flex items-center gap-2 rounded-md border border-slate-800 bg-slate-900/60 px-2.5 py-1.5"
                    >
                      <FolderGit2
                        className={`h-3.5 w-3.5 shrink-0 ${openPaths.has(entry.path) ? "text-emerald-400" : "text-slate-400"}`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium text-slate-100">
                            {entry.name || entry.path}
                          </span>
                          {missing && (
                            <span className="inline-flex items-center gap-0.5 rounded border border-rose-500/35 bg-rose-500/10 px-1 text-[9px] text-rose-200">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              Unavailable
                            </span>
                          )}
                          {openPaths.has(entry.path) && (
                            <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1 text-[9px] text-emerald-200">
                              Open
                            </span>
                          )}
                        </div>
                        <div
                          className="truncate font-mono text-[10px] text-slate-500"
                          title={entry.path}
                        >
                          {entry.path}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void openPath(entry.path)}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-emerald-500/50 hover:text-white"
                      >
                        Open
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
                          favorite
                            ? "Remove from Favorites"
                            : "Add to Favorites"
                        }
                        aria-label={
                          favorite
                            ? `Remove ${entry.name ?? entry.path} from favorites`
                            : `Add ${entry.name ?? entry.path} to favorites`
                        }
                        className="rounded p-1 text-amber-300 hover:bg-amber-500/15"
                      >
                        {favorite ? (
                          <Star className="h-3.5 w-3.5 fill-current" />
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
                        title="Remove from Recent (does not delete the repository)"
                        aria-label={`Remove ${entry.name ?? entry.path} from recent`}
                        className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                <Star className="h-3.5 w-3.5 text-amber-400" />
                Favorites &amp; groups
              </h3>
              <div className="flex items-center gap-1.5">
                <input
                  value={newGroupName}
                  onChange={(event) => setNewGroupName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      createGroup();
                    }
                  }}
                  placeholder="New group name"
                  aria-label="New favorite group name"
                  className="w-40 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/70"
                />
                <button
                  type="button"
                  onClick={createGroup}
                  disabled={!newGroupName.trim()}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-emerald-500/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                  Add Group
                </button>
              </div>
            </div>

            {config.favorites.length === 0 && config.groups.length === 0 ? (
              <p className="rounded-md border border-dashed border-slate-800 px-3 py-3 text-[11px] text-slate-500">
                No favorites yet. Star a recent repository or use a tab&apos;s
                context menu to add one.
              </p>
            ) : (
              <div className="space-y-3">
                {config.groups.map((group) => {
                  const favorites = favoritesByGroup.get(group.id) ?? [];
                  const editing = editingGroupId === group.id;
                  return (
                    <div
                      key={group.id}
                      className="rounded-lg border border-slate-800 bg-slate-950/40 p-2"
                    >
                      <div className="mb-1.5 flex items-center gap-2 px-1">
                        {editing ? (
                          <>
                            <input
                              value={editingGroupName}
                              onChange={(event) =>
                                setEditingGroupName(event.target.value)
                              }
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  saveGroupRename(group.id);
                                } else if (event.key === "Escape") {
                                  setEditingGroupId(null);
                                }
                              }}
                              autoFocus
                              className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-100 outline-none focus:border-emerald-500/70"
                            />
                            <button
                              type="button"
                              onClick={() => saveGroupRename(group.id)}
                              aria-label="Save group name"
                              className="rounded p-1 text-emerald-300 hover:bg-slate-800"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingGroupId(null)}
                              aria-label="Cancel group rename"
                              className="rounded p-1 text-slate-400 hover:bg-slate-800"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="min-w-0 flex-1 truncate font-semibold text-slate-200">
                              {group.name}
                            </span>
                            <span className="text-[10px] text-slate-500">
                              {favorites.length}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingGroupId(group.id);
                                setEditingGroupName(group.name);
                              }}
                              title="Rename group"
                              aria-label={`Rename group ${group.name}`}
                              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                useRepoConfigStore
                                  .getState()
                                  .deleteGroup(group.id)
                              }
                              title="Delete group (favorites move to Ungrouped)"
                              aria-label={`Delete group ${group.name}`}
                              className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </>
                        )}
                      </div>
                      {favorites.length === 0 ? (
                        <p className="px-1 py-1 text-[10px] text-slate-600 italic">
                          No repositories in this group
                        </p>
                      ) : (
                        <ul className="space-y-1">
                          {favorites.map((favorite) => (
                            <FavoriteRow
                              key={favorite.path}
                              favorite={favorite}
                              groupId={group.id}
                              groups={config.groups}
                              isOpen={openPaths.has(favorite.path)}
                              missing={missingSet.has(favorite.path)}
                              onOpen={(path) => void openPath(path)}
                              onMove={(path, groupId) =>
                                useRepoConfigStore
                                  .getState()
                                  .moveFavorite(path, groupId)
                              }
                              onRemove={(path) =>
                                useRepoConfigStore
                                  .getState()
                                  .removeFavorite(path)
                              }
                            />
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}

                <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-2">
                  <div className="mb-1.5 flex items-center gap-2 px-1 text-[11px] font-semibold text-slate-400">
                    Ungrouped
                    <span className="text-[10px] font-normal text-slate-500">
                      {(favoritesByGroup.get("") ?? []).length}
                    </span>
                  </div>
                  {(favoritesByGroup.get("") ?? []).length === 0 ? (
                    <p className="px-1 py-1 text-[10px] text-slate-600 italic">
                      No ungrouped favorites
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {(favoritesByGroup.get("") ?? []).map((favorite) => (
                        <FavoriteRow
                          key={favorite.path}
                          favorite={favorite}
                          groupId={null}
                          groups={config.groups}
                          isOpen={openPaths.has(favorite.path)}
                          missing={missingSet.has(favorite.path)}
                          onOpen={(path) => void openPath(path)}
                          onMove={(path, groupId) =>
                            useRepoConfigStore
                              .getState()
                              .moveFavorite(path, groupId)
                          }
                          onRemove={(path) =>
                            useRepoConfigStore
                              .getState()
                              .removeFavorite(path)
                          }
                        />
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>

        <footer className="flex shrink-0 items-center justify-between border-t border-slate-800 px-4 py-2.5">
          <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <FolderOpen className="h-3.5 w-3.5" />
            Missing paths are kept until you remove them from Tine&apos;s lists.
          </span>
          <button type="button" onClick={onClose} className={dialogSecondaryButton}>
            Close
          </button>
        </footer>
      </div>
    </div>
  );
}
