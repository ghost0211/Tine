import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CloudDownload, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRepo } from "@/lib/repoRefresh";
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
}: {
  repo: OpenedRepo;
  active: boolean;
  status?: StatusSummary;
}) {
  const client = useQueryClient();
  const { repoId, info } = repo;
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

  if (!active) return null;
  const local = info.headBranch ?? "";
  const defaults = defaultTarget(remotes, status?.upstream ?? null, local);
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
        await refreshRepo(client, repoId);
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
      <div
        role="status"
        className="flex w-72 items-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px]"
      >
        <Loader2 size={13} className="shrink-0 animate-spin text-emerald-400" />
        <span className="font-medium">{labels[task.kind]}</span>
        <div className="min-w-0 flex-1">
          <p title={task.progress.message} className="truncate text-slate-300">
            {task.stopping ? "Cancelling…" : task.progress.message}
          </p>
          {task.progress.percent !== null && (
            <div className="mt-0.5 h-0.5 bg-slate-700">
              <div
                className="h-full bg-emerald-400"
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
          className="rounded px-1 text-rose-300 hover:bg-rose-950"
        >
          Cancel
        </button>
      </div>
    );

  return (
    <>
      {notice && (
        <button
          title="Dismiss"
          onClick={() => setNotice(null)}
          className="flex items-center gap-1 text-[11px] text-slate-300"
        >
          {notice}
          <X size={12} />
        </button>
      )}
      <div className="flex rounded-md border border-slate-800 bg-slate-900 text-xs">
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
              className="flex items-center gap-1 rounded px-2 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
            >
              <Icon size={13} className="text-sky-300" />
              {labels[kind]}
              {count ? <span className="text-emerald-300">{count}</span> : null}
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
            <span className="mt-1.5 block break-all font-mono text-[11px] text-slate-400">
              {draft.kind === "push" ? selected?.pushUrls.join(", ") : selected?.fetchUrl}
            </span>
          </label>
          {draft.kind === "fetch" ? (
            <p className="text-slate-400">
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
              <p className="break-all rounded-md bg-slate-800 px-3 py-2 font-mono text-slate-200">
                {draft.kind === "pull"
                  ? draft.remote + "/" + draft.branch + " → " + draft.local
                  : draft.local + " → " + draft.remote + "/" + draft.branch}
              </p>
              {draft.kind === "pull" ? (
                <p className="text-slate-400">
                  Fast-forward only. Diverged branches will stop the pull.
                </p>
              ) : (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    name="track"
                    className="accent-emerald-400"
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
