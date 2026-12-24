import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  CloudDownload,
  Globe,
  Loader2,
  Network,
  ShieldAlert,
  ShieldOff,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useCommandHandlers } from "@/commands/commandRegistry";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { proxyBadgeInfo } from "@/lib/proxyModel";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import { useUiStore } from "@/stores/uiStore";
import type { OpenedRepo, Progress, StatusSummary, SyncAction } from "@/lib/types";
import { ActionDialog, field } from "./ActionDialog";
import { defaultTarget, syncAction } from "./syncOptions";

const labels = { fetch: "Fetch", pull: "Pull", push: "Push" };
type Kind = keyof typeof labels;
type Draft = { kind: Kind; local: string; remote: string; branch: string };
type Task = { id: string; kind: Kind; progress: Progress; stopping: boolean };

export function SyncControls({
  repo,
  active,
  status,
  onOpenNetworkSettings,
}: {
  repo: OpenedRepo;
  active: boolean;
  status?: StatusSummary;
  onOpenNetworkSettings?: (repoId: string) => void;
}) {
  const client = useQueryClient();
  const { repoId, info } = repo;
  const rawProxy = useRepoConfigStore(
    (s) => s.config.repoSettings[info.rootPath]?.proxy,
  );
  const proxyBadge = proxyBadgeInfo(rawProxy);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { data: remotes = [] } = useQuery({
    queryKey: ["repo", repoId, "remotes"],
    queryFn: () => ipc.listRemotes(repoId),
    enabled: active,
    staleTime: 15000,
  });
  useEffect(() => {
    useUiStore.getState().updateRepoRuntime(repoId, {
      taskLabel: task ? labels[task.kind] : null,
    });
  }, [repoId, task]);

  const local = info.headBranch ?? "";
  const defaults = defaultTarget(remotes, status?.upstream ?? null, local);

  const syncCommandAvailability = (kind: Kind) => {
    if (task) {
      return {
        enabled: false,
        reason: `${labels[task.kind]} is currently in progress.`,
      };
    }
    if (!remotes.length) {
      return { enabled: false, reason: "Add a remote in the sidebar first." };
    }
    if (kind !== "fetch" && (!local || !info.headOid || info.isBare)) {
      return { enabled: false, reason: "Switch to a local branch first." };
    }
    return { enabled: true, reason: null };
  };

  useCommandHandlers(
    repoId,
    {
      "repo.openFetchDialog": {
        getAvailability: () => syncCommandAvailability("fetch"),
        execute: () => setDraft({ kind: "fetch", local, ...defaults }),
      },
      "repo.openPullDialog": {
        getAvailability: () => syncCommandAvailability("pull"),
        execute: () => setDraft({ kind: "pull", local, ...defaults }),
      },
      "repo.openPushDialog": {
        getAvailability: () => syncCommandAvailability("push"),
        execute: () => setDraft({ kind: "push", local, ...defaults }),
      },
    },
    active,
  );

  if (!active) return null;
  const selected = remotes.find((r) => r.name === draft?.remote);
  const clear = () => setDraft(null);

  async function run(action: SyncAction) {
    const id = crypto.randomUUID();
    setDraft(null);
    setNotice(null);
    useUiStore.getState().setRepoError(repoId, null);
    setTask({
      id,
      kind: action.kind,
      progress: { message: "Connecting to " + action.remote + "…", percent: null },
      stopping: false,
    });
    try {
      await ipc.syncRemote(repoId, id, action, (progress) =>
        setTask((prev) => (prev?.id === id ? { ...prev, progress } : prev)),
      );
      const doneLabel = labels[action.kind] + " complete";
      setNotice(doneLabel);
      if (useUiStore.getState().activeRepoId !== repoId) {
        useUiStore.getState().updateRepoRuntime(repoId, {
          pendingRefresh: true,
          backgroundNotice: doneLabel,
        });
      }
    } catch (err) {
      const error = normalizeAppError(err);
      const cancelled = error.code === "cancelled";
      const label = labels[action.kind] + (cancelled ? " cancelled" : " failed");
      setNotice(label);
      if (!cancelled) {
        useUiStore.getState().setRepoError(repoId, error);
      }
      if (useUiStore.getState().activeRepoId !== repoId) {
        useUiStore.getState().updateRepoRuntime(repoId, {
          pendingRefresh: true,
          backgroundNotice: label,
        });
      }
    } finally {
      setTask(null);
      const stillActive = useUiStore.getState().activeRepoId === repoId;
      if (stillActive) {
        await refreshRelatedWorktrees(client, repoId, true);
      } else {
        useUiStore.getState().updateRepoRuntime(repoId, {
          pendingRefresh: true,
        });
      }
      void client.invalidateQueries({ queryKey: ["commandLog"] });
    }
  }

  async function cancel(id: string) {
    setTask((prev) => (prev?.id === id ? { ...prev, stopping: true } : prev));
    try {
      await ipc.cancelSync(repoId, id);
    } catch {
      setTask((prev) => (prev?.id === id ? { ...prev, stopping: false } : prev));
    }
  }

  if (task)
    return (
      <div className="flex items-center gap-1.5">
        <div
          role="status"
          className="flex w-72 items-center gap-2 rounded-md border border-border-strong bg-surface px-2 py-1 text-caption"
        >
          <Loader2 size={13} className="shrink-0 animate-spin text-accent-icon" />
          <span className="font-medium text-text-strong">{labels[task.kind]}</span>
          <div className="min-w-0 flex-1">
            <p title={task.progress.message} className="truncate text-text-secondary">
              {task.stopping ? "Cancelling…" : task.progress.message}
            </p>
            {task.progress.percent !== null && (
              <div className="mt-0.5 h-0.5 bg-border">
                <div
                  className="h-full bg-accent"
                  style={{ width: task.progress.percent + "%" }}
                />
              </div>
            )}
          </div>
          <button
            type="button"
            disabled={task.stopping}
            aria-label="Cancel network operation"
            onClick={() => void cancel(task.id)}
            className="rounded px-1 text-danger-text hover:bg-danger-soft"
          >
            Cancel
          </button>
        </div>
        {onOpenNetworkSettings && (
          <button
            type="button"
            onClick={() => onOpenNetworkSettings(repoId)}
            title={proxyBadge.title}
            aria-label="Network and proxy settings"
            className="inline-flex items-center gap-1 rounded-md border border-border bg-control-bg px-1.5 py-1 text-caption text-text-secondary hover:border-border-strong hover:bg-control-hover hover:text-text-strong"
          >
            {proxyBadge.tone === "rose" ? (
              <ShieldAlert size={13} className="text-danger-icon" />
            ) : proxyBadge.tone === "amber" ? (
              <ShieldOff size={13} className="text-warning-icon" />
            ) : proxyBadge.tone === "sky" ? (
              <Network size={13} className="text-info-icon" />
            ) : (
              <Globe size={13} className="text-text-muted" />
            )}
          </button>
        )}
      </div>
    );

  const ProxyIcon =
    proxyBadge.tone === "rose"
      ? ShieldAlert
      : proxyBadge.tone === "amber"
        ? ShieldOff
        : proxyBadge.tone === "sky"
          ? Network
          : Globe;
  const proxyButtonTone =
    proxyBadge.tone === "rose"
      ? "border-danger-border bg-danger-soft text-danger-text hover:opacity-90"
      : proxyBadge.tone === "amber"
        ? "border-warning-border bg-warning-soft text-warning-text hover:opacity-90"
        : proxyBadge.tone === "sky"
          ? "border-info-border bg-info-soft text-info-text hover:opacity-90"
          : "border-border bg-control-bg text-text-muted hover:border-border-strong hover:bg-control-hover hover:text-text-strong";

  return (
    <>
      {notice && (
        <button
          title="Dismiss"
          onClick={() => setNotice(null)}
          className="flex items-center gap-1 text-caption text-text-secondary hover:text-text-strong"
        >
          {notice}
          <X size={12} />
        </button>
      )}
      {onOpenNetworkSettings && (
        <button
          type="button"
          onClick={() => onOpenNetworkSettings(repoId)}
          title={proxyBadge.title}
          aria-label="Network and proxy settings"
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-caption transition ${proxyButtonTone}`}
        >
          <ProxyIcon size={13} className="shrink-0" />
          <span className="hidden xl:inline">{proxyBadge.shortLabel}</span>
          {proxyBadge.tone !== "neutral" && (
            <span className="xl:hidden">{proxyBadge.shortLabel}</span>
          )}
        </button>
      )}
      <div className="flex rounded-md border border-border bg-control-bg text-xs">
        {(["fetch", "pull", "push"] as const).map((kind) => {
          const Icon = { fetch: CloudDownload, pull: ArrowDown, push: ArrowUp }[kind];
          const disabled =
            !remotes.length || (kind !== "fetch" && (!local || !info.headOid || info.isBare));
          const count =
            kind === "pull"
              ? status?.aheadBehind?.behind
              : kind === "push"
                ? status?.aheadBehind?.ahead
                : 0;
          return (
            <button
              key={kind}
              type="button"
              aria-label={labels[kind]}
              title={
                !remotes.length
                  ? "Add a remote in the sidebar"
                  : disabled
                    ? "Switch to a local branch first"
                    : labels[kind]
              }
              disabled={disabled}
              onClick={() => setDraft({ kind, local, ...defaults })}
              className="flex items-center gap-1 rounded px-2 py-1 text-text hover:bg-control-hover hover:text-text-strong disabled:opacity-40"
            >
              <Icon size={13} className="text-info-icon" />
              {labels[kind]}
              {count ? <span className="text-accent-text">{count}</span> : null}
            </button>
          );
        })}
      </div>
      {draft && (
        <ActionDialog
          title={labels[draft.kind] + " · " + info.name}
          submit={labels[draft.kind]}
          onClose={clear}
          onSubmit={(form) => void run(syncAction(draft.kind, draft.local, form))}
        >
          <label className="block">
            Remote
            <select
              name="remote"
              required
              value={draft.remote}
              className={field}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  remote: event.target.value,
                  branch: event.target.value === defaults.remote ? defaults.branch : draft.local,
                })
              }
            >
              {remotes.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
            </select>
            <span className="mt-1.5 block break-all font-mono text-caption text-text-muted">
              {draft.kind === "push" ? selected?.pushUrls.join(", ") : selected?.fetchUrl}
            </span>
          </label>
          {draft.kind === "fetch" ? (
            <p className="text-text-muted">
              Update remote references without changing the working tree.
            </p>
          ) : (
            <>
              <label className="block">
                Remote branch
                <input
                  name="branch"
                  type="text"
                  spellCheck={false}
                  autoComplete="off"
                  className={field}
                  required
                  value={draft.branch}
                  onChange={(e) => setDraft({ ...draft, branch: e.target.value })}
                  list="sync-branches"
                />
                <datalist id="sync-branches">
                  {repo.refs
                    .filter(
                      (r) => r.kind === "remoteBranch" && r.name.startsWith(draft.remote + "/"),
                    )
                    .map((r) => (
                      <option key={r.fullName} value={r.name.slice(draft.remote.length + 1)} />
                    ))}
                </datalist>
              </label>
              <p className="break-all rounded-md border border-border bg-surface-subtle px-3 py-2 font-mono text-text-strong">
                {draft.kind === "pull"
                  ? draft.remote + "/" + draft.branch + " → " + draft.local
                  : draft.local + " → " + draft.remote + "/" + draft.branch}
              </p>
              {draft.kind === "pull" ? (
                <p className="text-text-muted">
                  Fast-forward only. Diverged branches will stop the pull.
                </p>
              ) : (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    name="track"
                    className="accent-accent"
                    defaultChecked={!status?.upstream}
                  />
                  Set upstream for this branch
                </label>
              )}
            </>
          )}
        </ActionDialog>
      )}
    </>
  );
}
