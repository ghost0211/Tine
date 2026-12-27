import { useCommandHandlers } from "@/commands/commandRegistry";
import { guardConflictLeave } from "@/features/conflict/conflictGuard";
import { closeAllHistoryForRepo } from "@/features/history/openHistory";
import { StashGroup } from "@/features/sync/StashGroup";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  Cloud,
  ExternalLink,
  FileDiff,
  FolderGit2,
  GitBranch,
  History,
  Link2,
  Pencil,
  Plus,
  Tag,
  Trash2,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t as translateGlobal, useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { OpenedRepo, RefAction, WorktreeEntry } from "@/lib/types";
import {
  buildBranchOccupancyMap,
  resolveWorktreeOpenTab,
  worktreesQueryKey,
} from "@/lib/worktreeModel";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useCommandShortcutLabel } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import { refActionTitle, trackingName } from "./actions";
import type { CreateWorktreeInitial } from "@/features/worktrees/WorktreeDialogs";

const RefDialog = lazy(() =>
  import("./RefDialog").then((m) => ({ default: m.RefDialog })),
);

const SubmodulesSection = lazy(() =>
  import("@/features/submodules/SubmodulesSection").then((m) => ({ default: m.SubmodulesSection })),
);

const WorktreesSection = lazy(() =>
  import("@/features/worktrees/WorktreesSection").then((m) => ({ default: m.WorktreesSection })),
);

const LfsSection = lazy(() =>
  import("@/features/lfs/LfsSection").then((m) => ({ default: m.LfsSection })),
);

interface SidebarProps {
  repo: OpenedRepo;
  changesCount: number;
  conflictCount: number;
  onOpenRepoPath?: (path: string) => void;
  onSwitchRepoTab?: (repoId: string) => void;
  onOpenNetworkSettings?: () => void;
  onNotice?: (message: string, tone?: "success" | "warning") => void;
}

function Group({
  title,
  count,
  add,
  expanded,
  onToggle,
  onAction,
  children,
}: {
  title: string;
  count: number;
  add: RefAction | null;
  expanded?: boolean;
  onToggle?: (open: boolean) => void;
  onAction: (action: RefAction) => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [localOpen, setLocalOpen] = useState(count <= 50);
  const open = expanded ?? localOpen;
  const setOpen = (next: boolean) => {
    setLocalOpen(next);
    onToggle?.(next);
  };
  return (
    <section className="mb-2">
      <div className="flex items-center px-2 text-text-muted">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-caption font-semibold tracking-wider uppercase hover:text-text-strong"
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {title}
          <span className="ml-auto mr-2 text-micro font-normal text-text-faint">{count}</span>
        </button>
        {add && (
          <button
            type="button"
            aria-label={refActionTitle(add.kind, t)}
            title={refActionTitle(add.kind, t)}
            onClick={() => {
              setOpen(true);
              onAction(add);
            }}
            className="rounded p-1 hover:bg-hover hover:text-accent-icon"
          >
            <Plus size={14} />
          </button>
        )}
      </div>
      {open && (
        <ul className="space-y-0.5 px-1.5">
          {!count && <li className="px-3 py-1 text-caption text-text-faint italic">{t("common.none")}</li>}
          {children}
        </ul>
      )}
    </section>
  );
}

function Row({
  name,
  title,
  icon,
  current,
  badge,
  actions,
  extraActions,
  onAction,
  onSelect,
  detail,
}: {
  name: string;
  title: string;
  icon: ReactNode;
  current?: boolean;
  badge?: ReactNode;
  actions: RefAction[];
  extraActions?: ReactNode;
  onAction: (action: RefAction) => void;
  onSelect?: () => void;
  detail?: string;
}) {
  const { t } = useI18n();
  return (
    <li
      className={`group flex items-center gap-1 rounded px-2 py-1 text-xs focus-within:bg-hover hover:bg-hover ${
        current ? "bg-selected text-accent-text" : "text-text-secondary"
      }`}
      title={title}
    >
      <span className="mr-1 shrink-0">{icon}</span>
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          className="min-w-0 flex-1 truncate py-0.5 text-left hover:text-text-strong"
        >
          {name}
        </button>
      ) : (
        <div className="min-w-0 flex-1">
          <p className="truncate">{name}</p>
          {detail && <p className="mt-0.5 truncate text-micro text-text-faint">{detail}</p>}
        </div>
      )}
      {current && (
        <span className="text-[9px] font-semibold text-accent-text group-hover:hidden group-focus-within:hidden">
          {t("sidebar.headBadge")}
        </span>
      )}
      {!current && badge && (
        <span className="shrink-0 group-hover:hidden group-focus-within:hidden">{badge}</span>
      )}
      <div className="flex w-0 shrink-0 overflow-hidden group-focus-within:w-auto group-hover:w-auto">
        {extraActions}
        {actions.map((action) => {
          const label = refActionTitle(action.kind, t) + " · " + name;
          const remove =
            action.kind === "deleteBranch" ||
            action.kind === "deleteTag" ||
            action.kind === "removeRemote";
          const Icon = remove
            ? Trash2
            : action.kind === "switchBranch"
              ? ArrowRightLeft
              : action.kind === "trackBranch"
                ? GitBranch
                : action.kind === "setRemoteUrl"
                  ? Link2
                  : Pencil;
          return (
            <button
              key={action.kind}
              type="button"
              title={label}
              aria-label={label}
              className={`rounded p-1 text-text-muted hover:bg-active ${remove ? "hover:text-danger-icon" : "hover:text-text-strong"}`}
              onClick={() => onAction(action)}
            >
              <Icon size={13} />
            </button>
          );
        })}
      </div>
    </li>
  );
}

export function Sidebar({
  repo,
  changesCount,
  conflictCount,
  onOpenRepoPath,
  onSwitchRepoTab,
  onOpenNetworkSettings,
  onNotice,
}: SidebarProps) {
  const { t } = useI18n();
  const { repoId, info, refs } = repo;
  const openRepos = useUiStore((s) => s.openRepos);
  const workspace = useUiStore(
    (s) => s.workspaces[repoId] ?? getWorkspaceOrDefault(s.workspaces, repoId),
  );
  const updateWorkspace = useUiStore((s) => s.updateWorkspace);
  const activeView = workspace.activeView;
  const setActiveView = (view: "graph" | "changes") =>
    updateWorkspace(repoId, { activeView: view });
  const selected = workspace.selectedCommitOid;
  const setSelected = (oid: string | null) =>
    updateWorkspace(repoId, { selectedCommitOid: oid });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const submodulesHostRef = useRef<HTMLDivElement | null>(null);
  const worktreesHostRef = useRef<HTMLDivElement | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const [action, setAction] = useState<RefAction | null>(null);
  const [externalWorktreeCreate, setExternalWorktreeCreate] =
    useState<CreateWorktreeInitial | null>(null);
  const refreshShortcut = useCommandShortcutLabel("repository.refresh");
  const { data: remotes = [], error } = useQuery({
    queryKey: ["repo", repoId, "remotes"],
    queryFn: () => ipc.listRemotes(repoId),
    enabled: ipc.isDesktop(),
    staleTime: 15_000,
  });
  const {
    data: worktrees = [],
    isLoading: worktreesLoading,
    isFetching: worktreesFetching,
    error: worktreesError,
    refetch: refetchWorktrees,
  } = useQuery({
    queryKey: worktreesQueryKey(repoId),
    queryFn: () => ipc.listWorktrees(repoId),
    enabled: ipc.isDesktop(),
    staleTime: 15_000,
  });
  const occupiedElsewhere = useMemo(
    () => buildBranchOccupancyMap(worktrees, { excludeCurrent: true }),
    [worktrees],
  );
  const openOccupiedWorktree = async (entry: WorktreeEntry) => {
    const existing = resolveWorktreeOpenTab(entry, openRepos);
    if (existing) {
      onSwitchRepoTab?.(existing.repoId);
      return;
    }
    try {
      const verified = await ipc.verifyWorktreeOpenPath(repoId, entry.path);
      onOpenRepoPath?.(verified);
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    }
  };
  useEffect(() => {
    if (workspace.sidebarScrollTop > 0 && scrollRef.current) {
      const top = workspace.sidebarScrollTop;
      window.requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = top;
      });
    }
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
      }
    };
    // Restore once when this repository sidebar mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId]);

  const groupExpanded = (key: string, fallback: boolean) =>
    workspace.sidebarExpanded[key] ?? fallback;
  const setGroupExpanded = (key: string, value: boolean) =>
    updateWorkspace(repoId, {
      sidebarExpanded: { ...workspace.sidebarExpanded, [key]: value },
    });

  const { local, remote, tags } = useMemo(
    () => ({
      local: refs.filter((r) => r.kind === "localBranch"),
      remote: refs.filter((r) => r.kind === "remoteBranch"),
      tags: refs.filter((r) => r.kind === "tag"),
    }),
    [refs],
  );
  const target = activeView === "graph" && selected ? selected : info.headOid ? "HEAD" : null;

  useCommandHandlers(repoId, {
    "repo.createBranch": {
      getAvailability: () =>
        target
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateGlobal("sidebar.needCommitForBranch"),
            },
      execute: () => {
        if (!target) return;
        setGroupExpanded("branches", true);
        setAction({
          kind: "createBranch",
          name: "",
          target,
          switch: !info.isBare,
        });
      },
    },
    "repo.openWorktrees": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => {
        setGroupExpanded("worktrees", true);
        window.requestAnimationFrame(() => {
          const host = worktreesHostRef.current;
          host?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          host?.querySelector<HTMLElement>("button")?.focus();
        });
      },
    },
    "repo.openSubmodules": {
      getAvailability: () =>
        !info.isBare
          ? { enabled: true, reason: null }
          : {
              enabled: false,
              reason: translateGlobal("sidebar.bareNoSubmoduleWorktree"),
            },
      execute: () => {
        if (info.isBare) return;
        setGroupExpanded("submodules", true);
        window.requestAnimationFrame(() => {
          const host = submodulesHostRef.current;
          host?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          host?.querySelector<HTMLElement>("button")?.focus();
        });
      },
    },
  });

  function inspect(oid: string) {
    guardConflictLeave(repoId, t("sidebar.openCommitInHistory"), () => {
      closeAllHistoryForRepo(repoId);
      setSelected(oid);
      setActiveView("graph");
    });
  }

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-border bg-panel select-none">
      {/* Workspace views */}
      <div className="space-y-1 border-b border-border p-2">
        <button
          type="button"
          onClick={() =>
            guardConflictLeave(repoId, t("app.switchViews"), () => {
              closeAllHistoryForRepo(repoId);
              setActiveView("changes");
            })
          }
          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            activeView === "changes"
              ? "bg-active text-text-strong"
              : "text-text-secondary hover:bg-hover hover:text-text-strong"
          }`}
        >
          <FileDiff className="h-4 w-4 text-warning-icon" />
          <span>{t("sidebar.localChanges")}</span>
          {conflictCount > 0 ? (
            <span className="ml-auto rounded-full bg-danger-soft px-1.5 py-0.5 text-micro font-semibold text-danger-text">
              {conflictCount} !
            </span>
          ) : changesCount > 0 ? (
            <span className="ml-auto rounded-full bg-warning-soft px-1.5 py-0.5 text-micro font-semibold text-warning-text">
              {changesCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() =>
            guardConflictLeave(repoId, t("app.switchViews"), () => {
              closeAllHistoryForRepo(repoId);
              setActiveView("graph");
            })
          }
          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            activeView === "graph"
              ? "bg-active text-text-strong"
              : "text-text-secondary hover:bg-hover hover:text-text-strong"
          }`}
        >
          <History className="h-4 w-4 text-accent-icon" />
          <span>{t("sidebar.commitHistory")}</span>
        </button>
      </div>

      <div
        ref={scrollRef}
        onScroll={(event) => {
          const top = event.currentTarget.scrollTop;
          if (scrollFrameRef.current !== null) return;
          scrollFrameRef.current = window.requestAnimationFrame(() => {
            scrollFrameRef.current = null;
            updateWorkspace(repoId, { sidebarScrollTop: top });
          });
        }}
        className="min-h-0 flex-1 overflow-y-auto py-2"
      >
        <Group
          title={t("sidebar.branches")}
          count={local.length}
          expanded={groupExpanded("branches", local.length <= 50)}
          onToggle={(open) => setGroupExpanded("branches", open)}
          onAction={setAction}
          add={target ? { kind: "createBranch", name: "", target, switch: !info.isBare } : null}
        >
          {local.map(({ fullName, name, targetOid, isHead }) => {
            const occupied = occupiedElsewhere.get(name);
            const actions: RefAction[] = [];
            if (!isHead && !info.isBare && !occupied) {
              actions.push({ kind: "switchBranch", name });
            }
            actions.push({ kind: "renameBranch", name, newName: "" });
            if (!isHead && !occupied) {
              actions.push({ kind: "deleteBranch", name });
            }
            const title = occupied
              ? `${fullName} · ${targetOid.slice(0, 8)}\n${t("sidebar.checkedOutInWorktree", { path: occupied.path })}`
              : `${fullName} · ${targetOid.slice(0, 8)}`;
            return (
              <Row
                key={fullName}
                name={name}
                current={isHead}
                badge={
                  occupied ? (
                    <span
                      className="rounded border border-info-border bg-info-soft px-1 py-0.5 text-[8px] font-semibold text-info-text"
                      title={t("sidebar.checkedOutInWorktree", { path: occupied.path })}
                    >
                      {t("sidebar.worktreeBadge")}
                    </span>
                  ) : null
                }
                title={title}
                icon={<GitBranch size={14} className={occupied ? "text-info-icon" : "text-accent-icon"} />}
                onSelect={() => inspect(targetOid)}
                actions={actions}
                extraActions={
                  <>
                    {occupied && (
                      <button
                        type="button"
                        title={t("sidebar.openWorktree", { path: occupied.path })}
                        aria-label={t("sidebar.openWorktreeAria", { name })}
                        onClick={() => void openOccupiedWorktree(occupied)}
                        className="rounded p-1 text-info-icon hover:bg-active hover:text-info-text"
                      >
                        <ExternalLink size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      title={
                        occupied || isHead
                          ? t("sidebar.createWorktreeNewBranch", { name })
                          : t("sidebar.createWorktreeFromBranch", { name })
                      }
                      aria-label={t("sidebar.createWorktreeFromAria", { name })}
                      onClick={() => {
                        setGroupExpanded("worktrees", true);
                        setExternalWorktreeCreate(
                          occupied || isHead
                            ? { mode: "newBranch", startPoint: name }
                            : { mode: "existingBranch", branchName: name },
                        );
                      }}
                      className="rounded p-1 text-text-muted hover:bg-active hover:text-accent-icon"
                    >
                      <FolderGit2 size={12} />
                    </button>
                  </>
                }
                onAction={setAction}
              />
            );
          })}
        </Group>
        <Group
          title={t("sidebar.remotes")}
          count={remotes.length}
          expanded={groupExpanded("remotes", remotes.length <= 50)}
          onToggle={(open) => setGroupExpanded("remotes", open)}
          onAction={setAction}
          add={{ kind: "addRemote", name: "", url: "" }}
        >
          {error && (
            <li className="px-3 py-1 text-xs text-danger-text">
              {refreshShortcut
                ? t("sidebar.remotesLoadErrorShortcut", { shortcut: refreshShortcut })
                : t("sidebar.remotesLoadError")}
            </li>
          )}
          {remotes.map(({ name, fetchUrl, pushUrls }) => (
            <Row
              key={name}
              name={name}
              detail={fetchUrl}
              title={[
                t("sidebar.fetchLabel", { url: fetchUrl }),
                ...pushUrls.map((url) => t("sidebar.pushLabel", { url })),
              ].join("\n")}
              icon={<Cloud size={14} className="text-info-icon" />}
              onAction={setAction}
              actions={[
                {
                  kind: "setRemoteUrl",
                  name,
                  url: fetchUrl.includes("***@") || fetchUrl.endsWith("?…") ? "" : fetchUrl,
                },
                { kind: "renameRemote", name, newName: "" },
                { kind: "removeRemote", name },
              ]}
            />
          ))}
        </Group>
        {remote.length > 0 && (
          <Group
            title={t("sidebar.remoteBranches")}
            count={remote.length}
            expanded={groupExpanded("remoteBranches", remote.length <= 50)}
            onToggle={(open) => setGroupExpanded("remoteBranches", open)}
            onAction={setAction}
            add={null}
          >
            {remote.map(({ fullName, name, targetOid }) => (
              <Row
                key={fullName}
                name={name}
                title={fullName + " · " + targetOid.slice(0, 8)}
                icon={<GitBranch size={14} className="text-info-icon" />}
                onSelect={() => inspect(targetOid)}
                onAction={setAction}
                extraActions={
                  <button
                    type="button"
                    title={t("sidebar.createWorktreeTracking", { name })}
                    aria-label={t("sidebar.createWorktreeTrackingAria", { name })}
                    onClick={() => {
                      setGroupExpanded("worktrees", true);
                      setExternalWorktreeCreate({
                        mode: "trackRemoteBranch",
                        startPoint: name,
                        branchName: trackingName(name, remotes),
                      });
                    }}
                    className="rounded p-1 text-text-muted hover:bg-active hover:text-accent-icon"
                  >
                    <FolderGit2 size={12} />
                  </button>
                }
                actions={
                  info.isBare
                    ? []
                    : [{ kind: "trackBranch", name: trackingName(name, remotes), upstream: name }]
                }
              />
            ))}
          </Group>
        )}
        {!info.isBare && <StashGroup repoId={repoId} canSave={!!info.headOid} />}
        {!info.isBare && (
          <div ref={submodulesHostRef}>
            <Suspense fallback={null}>
              <SubmodulesSection
                key={repoId}
                repoId={repoId}
                expanded={groupExpanded("submodules", true)}
                onToggle={(open) => setGroupExpanded("submodules", open)}
                onOpenRepoPath={onOpenRepoPath}
                onOpenNetworkSettings={onOpenNetworkSettings}
                onNotice={onNotice}
              />
            </Suspense>
          </div>
        )}
        <div ref={worktreesHostRef}>
          <Suspense fallback={null}>
            <WorktreesSection
              key={repoId}
              repo={repo}
              worktrees={worktrees}
              isLoading={worktreesLoading}
              isFetching={worktreesFetching}
              error={worktreesError}
              expanded={groupExpanded("worktrees", true)}
              onToggle={(open) => setGroupExpanded("worktrees", open)}
              onRefresh={() => void refetchWorktrees()}
              onOpenRepoPath={onOpenRepoPath}
              onSwitchRepoTab={onSwitchRepoTab}
              onNotice={onNotice}
              externalCreateInitial={externalWorktreeCreate}
              onClearExternalCreate={() => setExternalWorktreeCreate(null)}
            />
          </Suspense>
        </div>
        <Suspense fallback={null}>
          <LfsSection key={repoId} repo={repo} onNotice={onNotice} />
        </Suspense>
        <Group
          title={t("sidebar.tags")}
          count={tags.length}
          expanded={groupExpanded("tags", tags.length <= 50)}
          onToggle={(open) => setGroupExpanded("tags", open)}
          onAction={setAction}
          add={target ? { kind: "createTag", name: "", target, message: "" } : null}
        >
          {tags.map(({ fullName, name, targetOid }) => (
            <Row
              key={fullName}
              name={name}
              title={fullName + " · " + targetOid.slice(0, 8)}
              icon={<Tag size={14} className="text-warning-icon" />}
              onSelect={() => inspect(targetOid)}
              onAction={setAction}
              actions={[
                { kind: "renameTag", name, newName: "" },
                { kind: "deleteTag", name },
              ]}
            />
          ))}
        </Group>
      </div>

      {action && (
        <Suspense fallback={null}>
          <RefDialog repo={repo} action={action} onClose={() => setAction(null)} />
        </Suspense>
      )}
    </aside>
  );
}
