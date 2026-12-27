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
import { useI18n } from "@/i18n";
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
  const { t } = useI18n();
  const repoLabel = favorite.name || favorite.path;
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs">
      <FolderGit2
        className={`h-3.5 w-3.5 shrink-0 ${isOpen ? "text-accent-icon" : "text-text-muted"}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-text-strong">
            {favorite.name}
          </span>
          {isOpen && (
            <span className="rounded border border-accent-border bg-accent-soft px-1 text-[9px] text-accent-text">
              {t("quickSwitcher.badgeOpen")}
            </span>
          )}
          {missing && (
            <span className="inline-flex items-center gap-0.5 rounded border border-danger-border bg-danger-soft px-1 text-[9px] text-danger-text">
              <AlertTriangle className="h-2.5 w-2.5" />
              {t("common.unavailable")}
            </span>
          )}
        </div>
        <div
          className="truncate font-mono text-micro text-text-faint"
          title={favorite.path}
        >
          {favorite.path}
        </div>
      </div>
      <select
        aria-label={t("repoManager.groupSelectAria", { name: repoLabel })}
        value={groupId ?? ""}
        onChange={(event) =>
          onMove(favorite.path, event.target.value || null)
        }
        className="rounded border border-input-border bg-input-bg px-1.5 py-1 text-caption text-text outline-none focus:border-focus-ring"
      >
        <option value="">{t("repoManager.ungrouped")}</option>
        {groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => onOpen(favorite.path)}
        className="rounded border border-border-strong bg-control-bg px-2 py-1 text-caption text-text hover:border-accent-border hover:bg-control-hover hover:text-text-strong"
      >
        {t("common.open")}
      </button>
      <button
        type="button"
        onClick={() => onRemove(favorite.path)}
        title={t("repoManager.removeFromFavoritesTitle")}
        aria-label={t("welcome.removeFavoriteAria", { name: repoLabel })}
        className="rounded p-1 text-text-faint hover:bg-danger-soft hover:text-danger-icon"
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
  const { t } = useI18n();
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
      setError(t("repoManager.groupExistsError", { name }));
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
      className="fixed inset-0 z-[60] flex items-center justify-center bg-overlay p-4"
      role="presentation"
      data-tine-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("repoManager.dialogAria")}
        className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-border bg-chrome px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-text-strong">
              {t("repoManager.title")}
            </h2>
            <p className="mt-0.5 text-caption text-text-faint">
              {t("repoManager.subtitle")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("repoManager.closeAria")}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
          {error && (
            <div className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1">{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="rounded px-1 hover:bg-hover"
              >
                {t("common.dismiss")}
              </button>
            </div>
          )}

          <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-surface px-3 py-2">
            <input
              type="checkbox"
              checked={config.restoreWorkspace}
              onChange={(event) =>
                useRepoConfigStore
                  .getState()
                  .setRestoreWorkspace(event.target.checked)
              }
              className="mt-0.5 h-3.5 w-3.5 accent-accent"
            />
            <span>
              <span className="block font-medium text-text-strong">
                {t("repoManager.restoreTitle")}
              </span>
              <span className="mt-0.5 block text-caption text-text-faint">
                {t("repoManager.restoreDescription")}
              </span>
            </span>
          </label>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-caption font-semibold tracking-wider text-text-muted uppercase">
                <Clock className="h-3.5 w-3.5" />
                {t("repoManager.recentHeading", { count: config.recent.length })}
              </h3>
            </div>
            {config.recent.length === 0 ? (
              <p className="rounded-md border border-dashed border-border px-3 py-3 text-caption text-text-faint">
                {t("repoManager.noRecent")}
              </p>
            ) : (
              <ul className="space-y-1">
                {config.recent.map((entry) => {
                  const favorite = config.favorites.some(
                    (item) => item.path === entry.path,
                  );
                  const missing = missingSet.has(entry.path);
                  const repoLabel = entry.name || entry.path;
                  return (
                    <li
                      key={entry.path}
                      className="flex items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5"
                    >
                      <FolderGit2
                        className={`h-3.5 w-3.5 shrink-0 ${openPaths.has(entry.path) ? "text-accent-icon" : "text-text-muted"}`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium text-text-strong">
                            {repoLabel}
                          </span>
                          {missing && (
                            <span className="inline-flex items-center gap-0.5 rounded border border-danger-border bg-danger-soft px-1 text-[9px] text-danger-text">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              {t("common.unavailable")}
                            </span>
                          )}
                          {openPaths.has(entry.path) && (
                            <span className="rounded border border-accent-border bg-accent-soft px-1 text-[9px] text-accent-text">
                              {t("quickSwitcher.badgeOpen")}
                            </span>
                          )}
                        </div>
                        <div
                          className="truncate font-mono text-micro text-text-faint"
                          title={entry.path}
                        >
                          {entry.path}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void openPath(entry.path)}
                        className="rounded border border-border-strong bg-control-bg px-2 py-1 text-caption text-text hover:border-accent-border hover:bg-control-hover hover:text-text-strong"
                      >
                        {t("common.open")}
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
                            ? t("welcome.removeFavoriteAria", {
                                name: repoLabel,
                              })
                            : t("welcome.addFavoriteAria", { name: repoLabel })
                        }
                        className="rounded p-1 text-warning-icon hover:bg-warning-soft"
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
                        title={t("repoManager.removeFromRecentTitle")}
                        aria-label={t("welcome.removeRecentAria", {
                          name: repoLabel,
                        })}
                        className="rounded p-1 text-text-faint hover:bg-danger-soft hover:text-danger-icon"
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
              <h3 className="flex items-center gap-1.5 text-caption font-semibold tracking-wider text-text-muted uppercase">
                <Star className="h-3.5 w-3.5 text-warning-icon" />
                {t("repoManager.favoritesAndGroups")}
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
                  placeholder={t("repoManager.newGroupPlaceholder")}
                  aria-label={t("repoManager.newGroupAria")}
                  className="w-40 rounded border border-input-border bg-input-bg px-2 py-1 text-caption text-text placeholder:text-text-faint outline-none focus:border-focus-ring"
                />
                <button
                  type="button"
                  onClick={createGroup}
                  disabled={!newGroupName.trim()}
                  className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-1 text-caption text-text hover:border-accent-border hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                  {t("repoManager.addGroup")}
                </button>
              </div>
            </div>

            {config.favorites.length === 0 && config.groups.length === 0 ? (
              <p className="rounded-md border border-dashed border-border px-3 py-3 text-caption text-text-faint">
                {t("repoManager.noFavorites")}
              </p>
            ) : (
              <div className="space-y-3">
                {config.groups.map((group) => {
                  const favorites = favoritesByGroup.get(group.id) ?? [];
                  const editing = editingGroupId === group.id;
                  return (
                    <div
                      key={group.id}
                      className="rounded-lg border border-border bg-surface-subtle p-2"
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
                              className="min-w-0 flex-1 rounded border border-input-border bg-input-bg px-2 py-0.5 text-caption text-text outline-none focus:border-focus-ring"
                            />
                            <button
                              type="button"
                              onClick={() => saveGroupRename(group.id)}
                              aria-label={t("repoManager.saveGroupNameAria")}
                              className="rounded p-1 text-accent-text hover:bg-hover"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingGroupId(null)}
                              aria-label={t("repoManager.cancelGroupRenameAria")}
                              className="rounded p-1 text-text-muted hover:bg-hover"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="min-w-0 flex-1 truncate font-semibold text-text-strong">
                              {group.name}
                            </span>
                            <span className="text-micro text-text-faint">
                              {favorites.length}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingGroupId(group.id);
                                setEditingGroupName(group.name);
                              }}
                              title={t("repoManager.renameGroup")}
                              aria-label={t("repoManager.renameGroupAria", {
                                name: group.name,
                              })}
                              className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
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
                              title={t("repoManager.deleteGroupTitle")}
                              aria-label={t("repoManager.deleteGroupAria", {
                                name: group.name,
                              })}
                              className="rounded p-1 text-text-faint hover:bg-danger-soft hover:text-danger-icon"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </>
                        )}
                      </div>
                      {favorites.length === 0 ? (
                        <p className="px-1 py-1 text-micro text-text-faint italic">
                          {t("repoManager.noReposInGroup")}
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

                <div className="rounded-lg border border-border bg-surface-subtle p-2">
                  <div className="mb-1.5 flex items-center gap-2 px-1 text-caption font-semibold text-text-muted">
                    {t("repoManager.ungrouped")}
                    <span className="text-micro font-normal text-text-faint">
                      {(favoritesByGroup.get("") ?? []).length}
                    </span>
                  </div>
                  {(favoritesByGroup.get("") ?? []).length === 0 ? (
                    <p className="px-1 py-1 text-micro text-text-faint italic">
                      {t("repoManager.noUngroupedFavorites")}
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

        <footer className="flex shrink-0 items-center justify-between border-t border-border bg-chrome px-4 py-2.5">
          <span className="flex items-center gap-1.5 text-caption text-text-faint">
            <FolderOpen className="h-3.5 w-3.5" />
            {t("repoManager.footerHint")}
          </span>
          <button type="button" onClick={onClose} className={dialogSecondaryButton}>
            {t("common.close")}
          </button>
        </footer>
      </div>
    </div>
  );
}
