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
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { OpenedRepo, RefAction, WorktreeEntry } from "@/lib/types";
import {
  buildBranchOccupancyMap,
  resolveWorktreeOpenTab,
  worktreesQueryKey,
} from "@/lib/worktreeModel";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useUiStore } from "@/stores/uiStore";
import { titles, trackingName } from "./actions";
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
  const [localOpen, setLocalOpen] = useState(count <= 50);
  const open = expanded ?? localOpen;
  const setOpen = (next: boolean) => {
    setLocalOpen(next);
    onToggle?.(next);
  };
  return (
    <section className="mb-2">
      <div className="flex items-center px-2 text-slate-400">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-[11px] font-semibold tracking-wider uppercase hover:text-white"
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {title}
          <span className="ml-auto mr-2 text-[10px] font-normal text-slate-500">{count}</span>
        </button>
        {add && (
          <button
            type="button"
            aria-label={titles[add.kind]}
            title={titles[add.kind]}
            onClick={() => {
              setOpen(true);
              onAction(add);
            }}
            className="rounded p-1 hover:bg-slate-800 hover:text-emerald-300"
          >
            <Plus size={14} />
          </button>
        )}
      </div>
      {open && (
        <ul className="space-y-0.5 px-1.5">
          {!count && <li className="px-3 py-1 text-[11px] text-slate-500 italic">None</li>}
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
  return (
    <li
      className={`group flex items-center gap-1 rounded px-2 py-1 text-xs focus-within:bg-slate-800 hover:bg-slate-800 ${
        current ? "bg-emerald-500/15 text-emerald-200" : "text-slate-300"
      }`}
      title={title}
    >
      <span className="mr-1 shrink-0">{icon}</span>
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          className="min-w-0 flex-1 truncate py-0.5 text-left hover:text-white"
        >
          {name}
        </button>
      ) : (
        <div className="min-w-0 flex-1">
          <p className="truncate">{name}</p>
          {detail && <p className="mt-0.5 truncate text-[10px] text-slate-500">{detail}</p>}
        </div>
      )}
      {current && (
        <span className="text-[9px] font-semibold text-emerald-300 group-hover:hidden group-focus-within:hidden">
          HEAD
        </span>
      )}
      {!current && badge && (
        <span className="shrink-0 group-hover:hidden group-focus-within:hidden">{badge}</span>
      )}
      <div className="flex w-0 shrink-0 overflow-hidden group-focus-within:w-auto group-hover:w-auto">
        {extraActions}
        {actions.map((action) => {
          const label = titles[action.kind] + " · " + name;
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
              className={`rounded p-1 text-slate-400 hover:bg-slate-700 ${remove ? "hover:text-rose-300" : "hover:text-white"}`}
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
  const scrollFrameRef = useRef<number | null>(null);
  const [action, setAction] = useState<RefAction | null>(null);
  const [externalWorktreeCreate, setExternalWorktreeCreate] =
    useState<CreateWorktreeInitial | null>(null);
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
  function inspect(oid: string) {
    guardConflictLeave(repoId, "Open commit in history", () => {
      closeAllHistoryForRepo(repoId);
      setSelected(oid);
      setActiveView("graph");
    });
  }

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-slate-800 bg-[var(--tine-panel)] select-none">
      {/* Workspace views */}
      <div className="space-y-1 border-b border-slate-800 p-2">
        <button
          type="button"
          onClick={() =>
            guardConflictLeave(repoId, "Switch views", () => {
              closeAllHistoryForRepo(repoId);
              setActiveView("changes");
            })
          }
          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            activeView === "changes"
              ? "bg-slate-800 text-white"
              : "text-slate-300 hover:bg-slate-800/50"
          }`}
        >
          <FileDiff className="h-4 w-4 text-amber-400" />
          <span>Local Changes</span>
          {conflictCount > 0 ? (
            <span className="ml-auto rounded-full bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200">
              {conflictCount} !
            </span>
          ) : changesCount > 0 ? (
            <span className="ml-auto rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
              {changesCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() =>
            guardConflictLeave(repoId, "Switch views", () => {
              closeAllHistoryForRepo(repoId);
              setActiveView("graph");
            })
          }
          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            activeView === "graph"
              ? "bg-slate-800 text-white"
              : "text-slate-300 hover:bg-slate-800/50"
          }`}
        >
          <History className="h-4 w-4 text-emerald-400" />
          <span>Commit History</span>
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
          title="Branches"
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
              ? `${fullName} · ${targetOid.slice(0, 8)}\nChecked out in worktree: ${occupied.path}`
              : `${fullName} · ${targetOid.slice(0, 8)}`;
            return (
              <Row
                key={fullName}
                name={name}
                current={isHead}
                badge={
                  occupied ? (
                    <span
                      className="rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0.5 text-[8px] font-semibold text-sky-300"
                      title={`Checked out in worktree: ${occupied.path}`}
                    >
                      WT
                    </span>
                  ) : null
                }
                title={title}
                icon={<GitBranch size={14} className={occupied ? "text-sky-400" : "text-emerald-400"} />}
                onSelect={() => inspect(targetOid)}
                actions={actions}
                extraActions={
                  <>
                    {occupied && (
                      <button
                        type="button"
                        title={`Open worktree (${occupied.path})`}
                        aria-label={`Open worktree for ${name}`}
                        onClick={() => void openOccupiedWorktree(occupied)}
                        className="rounded p-1 text-sky-400 hover:bg-slate-700 hover:text-sky-200"
                      >
                        <ExternalLink size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      title={
                        occupied || isHead
                          ? `Create worktree from ${name} (new branch)`
                          : `Create worktree for ${name}`
                      }
                      aria-label={`Create worktree from ${name}`}
                      onClick={() => {
                        setGroupExpanded("worktrees", true);
                        setExternalWorktreeCreate(
                          occupied || isHead
                            ? { mode: "newBranch", startPoint: name }
                            : { mode: "existingBranch", branchName: name },
                        );
                      }}
                      className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-emerald-300"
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
          title="Remotes"
          count={remotes.length}
          expanded={groupExpanded("remotes", remotes.length <= 50)}
          onToggle={(open) => setGroupExpanded("remotes", open)}
          onAction={setAction}
          add={{ kind: "addRemote", name: "", url: "" }}
        >
          {error && (
            <li className="px-3 py-1 text-xs text-rose-300">
              Unable to load remotes. Press F5 to retry.
            </li>
          )}
          {remotes.map(({ name, fetchUrl, pushUrls }) => (
            <Row
              key={name}
              name={name}
              detail={fetchUrl}
              title={["Fetch · " + fetchUrl, ...pushUrls.map((url) => "Push · " + url)].join("\n")}
              icon={<Cloud size={14} className="text-sky-400" />}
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
            title="Remote branches"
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
                icon={<GitBranch size={14} className="text-sky-400" />}
                onSelect={() => inspect(targetOid)}
                onAction={setAction}
                extraActions={
                  <button
                    type="button"
                    title={`Create worktree tracking ${name}`}
                    aria-label={`Create worktree tracking ${name}`}
                    onClick={() => {
                      setGroupExpanded("worktrees", true);
                      setExternalWorktreeCreate({
                        mode: "trackRemoteBranch",
                        startPoint: name,
                        branchName: trackingName(name, remotes),
                      });
                    }}
                    className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-emerald-300"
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
        )}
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
        <Suspense fallback={null}>
          <LfsSection key={repoId} repo={repo} onNotice={onNotice} />
        </Suspense>
        <Group
          title="Tags"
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
              icon={<Tag size={14} className="text-amber-400" />}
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
