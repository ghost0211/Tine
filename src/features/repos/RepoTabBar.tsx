import { useLayoutEffect, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderGit2,
  FolderOpen,
  Loader2,
  Network,
  Plus,
  Search,
  Star,
  StarOff,
  X,
} from "lucide-react";
import { useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { OpenedRepo, RepoOperationKind } from "@/lib/types";
import {
  duplicateRepoNames,
  parentDirectoryLabel,
} from "@/lib/workspaceModel";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import {
  formatWithShortcut,
  useCommandShortcutLabel,
} from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";

const MENU_MARGIN = 8;

function operationShortLabel(kind: RepoOperationKind, t: TranslateFn): string {
  switch (kind) {
    case "rebase":
      return t("tabs.opShort.rebase");
    case "merge":
      return t("tabs.opShort.merge");
    case "cherryPick":
      return t("tabs.opShort.cherryPick");
    case "revert":
      return t("tabs.opShort.revert");
  }
}

function operationDisplayName(kind: RepoOperationKind, t: TranslateFn): string {
  switch (kind) {
    case "rebase":
      return t("tabs.opName.rebase");
    case "merge":
      return t("tabs.opName.merge");
    case "cherryPick":
      return t("tabs.opName.cherryPick");
    case "revert":
      return t("tabs.opName.revert");
  }
}

interface RepoTabContextMenuProps {
  repo: OpenedRepo;
  x: number;
  y: number;
  canCloseOthers: boolean;
  canCloseRight: boolean;
  onClose: () => void;
  onCloseTab: (repoId: string) => void;
  onCloseMany: (repoIds: string[], purpose: string) => void;
  onOpenNetworkSettings?: (repoId: string) => void;
  rightRepoIds: string[];
  otherRepoIds: string[];
}

function RepoTabContextMenu({
  repo,
  x,
  y,
  canCloseOthers,
  canCloseRight,
  onClose,
  onCloseTab,
  onCloseMany,
  onOpenNetworkSettings,
  rightRepoIds,
  otherRepoIds,
}: RepoTabContextMenuProps) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [position, setPosition] = useState({ left: x, top: y });
  const config = useRepoConfigStore((s) => s.config);
  const toggleFavorite = useRepoConfigStore((s) => s.toggleFavorite);
  const favorite = config.favorites.some(
    (entry) => entry.path === repo.info.rootPath,
  );

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    setPosition({
      left: Math.min(
        Math.max(MENU_MARGIN, x),
        Math.max(MENU_MARGIN, window.innerWidth - rect.width - MENU_MARGIN),
      ),
      top: Math.min(
        Math.max(MENU_MARGIN, y),
        Math.max(MENU_MARGIN, window.innerHeight - rect.height - MENU_MARGIN),
      ),
    });
  }, [x, y, repo.repoId]);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    menu.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const close = () => onCloseRef.current();
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key === "Tab") {
        close();
        return;
      }
      const items = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
      if (items.length === 0) return;
      const current = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[(current + 1 + items.length) % items.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[(current - 1 + items.length) % items.length]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };
    const onScroll = () => close();
    const onResize = () => close();
    const onBlur = () => close();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const run = (action: () => void) => {
    action();
    onClose();
  };

  const report = (error: unknown) => {
    useUiStore
      .getState()
      .setRepoError(repo.repoId, normalizeAppError(error));
  };

  const itemClass =
    "flex w-full items-center gap-2 px-3 py-2 text-left outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-focus-ring focus:ring-inset disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t("tabs.menuAria", { name: repo.info.name })}
      style={{ left: position.left, top: position.top }}
      className="fixed z-[70] w-64 overflow-hidden rounded-lg border border-border-strong bg-popover py-1 text-xs text-text shadow-2xl"
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="border-b border-border px-3 py-2">
        <div className="truncate font-medium text-text-strong">
          {repo.info.name}
        </div>
        <div
          className="mt-0.5 truncate font-mono text-micro text-text-faint"
          title={repo.info.rootPath}
        >
          {repo.info.rootPath}
        </div>
      </div>
      <button
        type="button"
        role="menuitem"
        onClick={() => run(() => onCloseTab(repo.repoId))}
        className={itemClass}
      >
        <X className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        {t("tabs.close")}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!canCloseOthers}
        onClick={() =>
          run(() => onCloseMany(otherRepoIds, t("tabs.closeOthersPurpose")))
        }
        className={itemClass}
      >
        <X className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        {t("tabs.closeOthers")}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!canCloseRight}
        onClick={() =>
          run(() =>
            onCloseMany(rightRepoIds, t("tabs.closeRightPurpose")),
          )
        }
        className={itemClass}
      >
        <X className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        {t("tabs.closeRight")}
      </button>
      <div className="my-1 border-t border-border" />
      <button
        type="button"
        role="menuitem"
        onClick={() =>
          run(() => {
            void ipc.copyText(repo.info.rootPath).catch(report);
          })
        }
        className={itemClass}
      >
        <Copy className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        {t("tabs.copyRepoPath")}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() =>
          run(() => {
            void ipc
              .revealRepoPath({
                repoId: repo.repoId,
                path: repo.info.rootPath,
              })
              .catch(report);
          })
        }
        className={itemClass}
      >
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-info-icon" />
        {t("tabs.revealInFileManager")}
      </button>
      {onOpenNetworkSettings && (
        <button
          type="button"
          role="menuitem"
          onClick={() => run(() => onOpenNetworkSettings(repo.repoId))}
          className={itemClass}
        >
          <Network className="h-3.5 w-3.5 shrink-0 text-info-icon" />
          {t("tabs.networkProxySettings")}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() =>
          run(() => toggleFavorite(repo.info.rootPath, repo.info.name))
        }
        className={itemClass}
      >
        {favorite ? (
          <StarOff className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
        ) : (
          <Star className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
        )}
        {favorite ? t("tabs.removeFromFavorites") : t("tabs.addToFavorites")}
      </button>
    </div>
  );
}

interface RepoTabBarProps {
  customTitlebar?: boolean;
  onSwitch: (repoId: string) => void;
  onCloseTab: (repoId: string) => void;
  onCloseMany: (repoIds: string[], purpose: string) => void;
  onOpenAnother: () => void;
  onOpenQuickSwitcher: () => void;
  onOpenNetworkSettings?: (repoId: string) => void;
}

export function RepoTabBar({
  customTitlebar = false,
  onSwitch,
  onCloseTab,
  onCloseMany,
  onOpenAnother,
  onOpenQuickSwitcher,
  onOpenNetworkSettings,
}: RepoTabBarProps) {
  const { t } = useI18n();
  const openRepos = useUiStore((s) => s.openRepos);
  const openRepoShortcut = useCommandShortcutLabel("repository.open");
  const quickSwitchShortcut = useCommandShortcutLabel("repository.quickSwitch");
  const activeRepoId = useUiStore((s) => s.activeRepoId);
  const repoRuntime = useUiStore((s) => s.repoRuntime);
  const repoErrors = useUiStore((s) => s.repoErrors);
  const reorderOpenRepos = useUiStore((s) => s.reorderOpenRepos);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const [menu, setMenu] = useState<{
    repoId: string;
    x: number;
    y: number;
  } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const dragTargetRef = useRef<string | null>(null);
  const suppressClickRef = useRef(false);
  const duplicates = duplicateRepoNames(openRepos);

  const beginTabDrag = (
    event: React.PointerEvent<HTMLDivElement>,
    sourceRepoId: string,
  ) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    const onMove = (moveEvent: PointerEvent) => {
      if (
        !moved &&
        Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 5
      ) {
        return;
      }
      if (!moved) {
        moved = true;
        setDraggingId(sourceRepoId);
      }
      moveEvent.preventDefault();
      const element = document.elementFromPoint(
        moveEvent.clientX,
        moveEvent.clientY,
      ) as HTMLElement | null;
      const targetNode = element?.closest<HTMLElement>("[data-tab-repo-id]");
      const target = targetNode?.dataset.tabRepoId ?? null;
      dragTargetRef.current = target && target !== sourceRepoId ? target : null;
      setDragOverId(dragTargetRef.current);
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", cancel, true);
      if (moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        const target = dragTargetRef.current;
        if (target) reorderOpenRepos(sourceRepoId, target);
      }
      dragTargetRef.current = null;
      setDraggingId(null);
      setDragOverId(null);
    };
    const cancel = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", cancel, true);
      dragTargetRef.current = null;
      setDraggingId(null);
      setDragOverId(null);
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", cancel, true);
  };

  // Restoring or reordering tabs can move the active item without changing
  // either its id or the number of open repositories.
  const tabOrder = openRepos.map((repo) => repo.repoId).join(",");
  useEffect(() => {
    if (!activeRepoId) return;
    const container = scrollRef.current;
    if (!container) return;
    const node = container.querySelector<HTMLElement>(
      `[data-tab-repo-id="${activeRepoId}"]`,
    );
    if (!node) return;
    const reveal = () => node.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    observer.observe(node);
    return () => observer.disconnect();
  }, [activeRepoId, tabOrder]);

  const scrollTabs = (direction: -1 | 1) => {
    scrollRef.current?.scrollBy({ left: direction * 240, behavior: "smooth" });
  };

  return (
    <div
      data-tauri-drag-region={customTitlebar ? "" : undefined}
      className="flex min-w-0 flex-1 items-center gap-1 self-stretch"
    >
      {openRepos.length > 0 && (
        <button
          type="button"
          onClick={() => scrollTabs(-1)}
          aria-label={t("tabs.scrollLeftAria")}
          title={t("tabs.scrollLeft")}
          className="hidden shrink-0 rounded p-1 text-text-faint hover:bg-hover hover:text-text-strong xl:inline-flex"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
      )}

      {openRepos.length > 0 && (
        <div
          ref={scrollRef}
          role="tablist"
          aria-label={t("tabs.ariaLabel")}
          data-tauri-drag-region="false"
          onWheel={(event) => {
            if (
              Math.abs(event.deltaY) > Math.abs(event.deltaX) &&
              scrollRef.current
            ) {
              scrollRef.current.scrollLeft += event.deltaY;
            }
          }}
          className="tine-tabs-scroll flex min-w-0 shrink items-center gap-1 overflow-x-auto overflow-y-hidden py-0.5"
        >
        {openRepos.map((repo) => {
          const active = repo.repoId === activeRepoId;
          const runtime = repoRuntime[repo.repoId];
          const error = repoErrors[repo.repoId];
          const duplicate = duplicates.has(repo.info.name);
          const parent = duplicate
            ? parentDirectoryLabel(repo.info.rootPath)
            : null;
          const branch = repo.info.isDetached
            ? repo.info.headOid
              ? `@${repo.info.headOid.slice(0, 7)}`
              : t("common.detached")
            : (repo.info.headBranch ??
              (repo.info.headOid ? "HEAD" : t("common.unborn")));
          const operation = runtime?.operation ?? null;
          const operationLabel = operation
            ? operationDisplayName(operation.kind, t)
            : null;
          const conflictCount = runtime?.conflictCount ?? 0;
          const changesCount = runtime?.changesCount ?? 0;
          const taskLabel = runtime?.taskLabel ?? null;
          const backgroundNotice = runtime?.backgroundNotice ?? null;
          const tooltipParts = [
            repo.info.rootPath,
            t("tabs.branchTooltip", { branch }),
            conflictCount > 0
              ? t("tabs.conflictsTooltip", { count: conflictCount })
              : null,
            changesCount > 0
              ? t("tabs.changesTooltip", { count: changesCount })
              : null,
            operation && operationLabel
              ? operation.pauseReason
                ? t("tabs.operationPaused", {
                    kind: operationLabel,
                    reason: operation.pauseReason,
                  })
                : t("tabs.operationInProgress", { kind: operationLabel })
              : null,
            taskLabel ? t("tabs.taskTooltip", { task: taskLabel }) : null,
            error ? t("tabs.errorTooltip", { message: error.message }) : null,
            backgroundNotice ?? null,
          ].filter(Boolean);
          const dragging = draggingId === repo.repoId;
          const dragOver = dragOverId === repo.repoId && draggingId !== repo.repoId;
          return (
            <div
              key={repo.repoId}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              data-tab-repo-id={repo.repoId}
              title={tooltipParts.join("\n")}
              onClick={() => {
                if (suppressClickRef.current) return;
                if (!active) onSwitch(repo.repoId);
              }}
              onPointerDown={(event) => beginTabDrag(event, repo.repoId)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  if (!active) onSwitch(repo.repoId);
                } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setMenu({
                    repoId: repo.repoId,
                    x: rect.left,
                    y: rect.bottom + 2,
                  });
                }
              }}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  event.stopPropagation();
                  onCloseTab(repo.repoId);
                }
              }}
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setMenu({ repoId: repo.repoId, x: event.clientX, y: event.clientY });
              }}
              className={`group relative flex min-h-8 max-w-[230px] min-w-[112px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition ${
                active
                  ? "border-border-strong bg-surface font-medium text-text-strong shadow-xs"
                  : "border-transparent bg-transparent text-text-muted hover:border-border hover:bg-hover hover:text-text-strong"
              } ${dragging ? "opacity-45" : ""} ${
                dragOver ? "ring-1 ring-info-icon ring-offset-1 ring-offset-chrome" : ""
              }`}
            >
              <FolderGit2
                className={`h-3.5 w-3.5 shrink-0 ${active ? "text-accent-icon" : "text-text-faint"}`}
              />
              <span className="min-w-0 max-w-[120px] truncate">
                {repo.info.name}
              </span>
              {parent && (
                <span className="inline max-w-[64px] shrink truncate text-micro text-text-faint">
                  {parent}
                </span>
              )}
              <span className="hidden max-w-[72px] shrink truncate text-micro text-text-faint lg:inline">
                {branch}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1">
                {taskLabel && (
                  <Loader2
                    className="h-3 w-3 animate-spin text-info-icon"
                    aria-label={taskLabel}
                  />
                )}
                {operation && (
                  <span
                    aria-label={t("tabs.operationAria", {
                      kind: operationLabel ?? operation.kind,
                    })}
                    className="rounded bg-warning-soft px-1 py-0.5 text-[8px] font-bold tracking-wide text-warning-text"
                  >
                    {operationShortLabel(operation.kind, t)}
                  </span>
                )}
                {conflictCount > 0 && (
                  <span
                    aria-label={t("tabs.conflictsAria", {
                      count: conflictCount,
                    })}
                    className="inline-flex min-w-[14px] items-center justify-center rounded-full bg-danger-solid px-1 text-[9px] font-bold text-danger-fg"
                  >
                    {conflictCount}
                  </span>
                )}
                {conflictCount === 0 && changesCount > 0 && (
                  <span
                    aria-label={t("tabs.changesAria", { count: changesCount })}
                    title={t("tabs.changesTooltip", { count: changesCount })}
                    className="h-1.5 w-1.5 rounded-full bg-warning-icon"
                  />
                )}
                {error && (
                  <AlertTriangle
                    className="h-3 w-3 text-danger-icon"
                    aria-label={t("tabs.repoErrorAria")}
                  />
                )}
              </span>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseTab(repo.repoId);
                }}
                className="ml-0.5 shrink-0 rounded p-0.5 text-text-faint opacity-70 hover:bg-active hover:text-text-strong group-hover:opacity-100"
                aria-label={t("tabs.closeTabAria", { name: repo.info.name })}
                title={t("tabs.closeTabTitle")}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
        </div>
      )}

      {openRepos.length > 0 && (
        <button
          type="button"
          onClick={() => scrollTabs(1)}
          aria-label={t("tabs.scrollRightAria")}
          title={t("tabs.scrollRight")}
          className="hidden shrink-0 rounded p-1 text-text-faint hover:bg-hover hover:text-text-strong xl:inline-flex"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      )}

      <button
        type="button"
        onClick={onOpenAnother}
        className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-text-muted hover:bg-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        title={formatWithShortcut(t("tabs.openAnother"), openRepoShortcut)}
        aria-label={formatWithShortcut(t("tabs.openAnother"), openRepoShortcut)}
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onOpenQuickSwitcher}
        className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-text-muted hover:bg-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        title={formatWithShortcut(t("tabs.quickSwitcher"), quickSwitchShortcut)}
        aria-label={formatWithShortcut(t("tabs.quickSwitcher"), quickSwitchShortcut)}
      >
        <Search className="h-3.5 w-3.5" />
      </button>

      {/* Trailing flexible window-drag strip: Tauri v2 drag.js natively handles
          single-click start_dragging and double-click internal_toggle_maximize. */}
      <div
        data-tauri-drag-region={customTitlebar ? "" : undefined}
        data-testid="titlebar-drag-strip"
        className="min-w-4 flex-1 self-stretch"
      />

      {menu &&
        (() => {
          const targetIndex = openRepos.findIndex(
            (repo) => repo.repoId === menu.repoId,
          );
          const target = openRepos[targetIndex];
          if (!target) return null;
          const rightRepoIds = openRepos
            .slice(targetIndex + 1)
            .map((repo) => repo.repoId);
          const otherRepoIds = openRepos
            .filter((repo) => repo.repoId !== target.repoId)
            .map((repo) => repo.repoId);
          return (
            <RepoTabContextMenu
              repo={target}
              x={menu.x}
              y={menu.y}
              canCloseOthers={otherRepoIds.length > 0}
              canCloseRight={rightRepoIds.length > 0}
              onClose={() => setMenu(null)}
              onCloseTab={onCloseTab}
              onCloseMany={onCloseMany}
              onOpenNetworkSettings={onOpenNetworkSettings}
              rightRepoIds={rightRepoIds}
              otherRepoIds={otherRepoIds}
            />
          );
        })()}
    </div>
  );
}
