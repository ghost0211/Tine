import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { formatCommitTime } from "@/lib/format";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type { StashAction, StashEntry } from "@/lib/types";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useUiStore } from "@/stores/uiStore";
import { ActionDialog, field } from "./ActionDialog";

type Choice = { kind: "save" } | { kind: "apply" | "pop" | "drop"; entry: StashEntry };
const labels = { save: "Save stash", apply: "Apply", pop: "Pop", drop: "Drop" };
const hints = {
  apply: "Apply these changes to the working tree and keep this stash.",
  pop: "Apply these changes and remove this stash only if Git succeeds.",
  drop: "Permanently remove this stash without applying its changes.",
};

export function StashGroup({ repoId, canSave }: { repoId: string; canSave: boolean }) {
  const client = useQueryClient();
  const workspace = useUiStore(
    (s) => s.workspaces[repoId] ?? getWorkspaceOrDefault(s.workspaces, repoId),
  );
  const open = workspace.sidebarExpanded.stashes ?? true;
  const setOpen = (next: boolean) =>
    useUiStore.getState().updateWorkspace(repoId, {
      sidebarExpanded: { ...workspace.sidebarExpanded, stashes: next },
    });
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: entries = [], error } = useQuery({
    queryKey: ["repo", repoId, "stashes"],
    queryFn: () => ipc.listStashes(repoId),
    staleTime: 15000,
  });

  async function submit(form: FormData) {
    if (!choice) return;
    const action: StashAction =
      choice.kind === "save"
        ? {
            kind: "save",
            message: String(form.get("message") ?? ""),
            includeUntracked: form.has("untracked"),
            keepIndex: form.has("keepIndex"),
          }
        : { kind: choice.kind, index: choice.entry.index, oid: choice.entry.oid };
    setBusy(true);
    useUiStore.getState().setRepoError(repoId, null);
    try {
      await ipc.applyStashAction(repoId, action);
      if (choice.kind === "apply" || choice.kind === "pop")
        useUiStore.getState().updateWorkspace(repoId, { activeView: "changes" });
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    } finally {
      // A failed pop can still leave conflicts in the worktree.
      await refreshRelatedWorktrees(client, repoId, true);
      void client.invalidateQueries({ queryKey: ["commandLog"] });
      setChoice(null);
      setBusy(false);
    }
  }

  return (
    <section className="mb-2">
      <div className="flex items-center px-2 text-slate-400">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-[11px] font-semibold tracking-wider uppercase hover:text-white"
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}Stashes
          <span className="ml-auto mr-2 text-[10px] font-normal text-slate-500">
            {entries.length}
          </span>
        </button>
        <button
          aria-label="Save stash"
          title={canSave ? "Save stash" : "Create an initial commit first"}
          disabled={!canSave}
          onClick={() => {
            setOpen(true);
            setChoice({ kind: "save" });
          }}
          className="rounded p-1 hover:bg-slate-800 hover:text-emerald-300 disabled:opacity-40"
        >
          <Plus size={14} />
        </button>
      </div>
      {open && (
        <ul className="space-y-1 px-1.5">
          {!entries.length && (
            <li className="px-3 py-1 text-[11px] text-slate-500 italic">
              {error ? "Unable to load stashes" : "None"}
            </li>
          )}
          {entries.map((entry) => (
            <li
              key={entry.oid + "-" + entry.index}
              className="rounded px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              <div className="flex items-center gap-1.5" title={entry.subject}>
                <Archive size={13} className="shrink-0 text-violet-300" />
                <span className="truncate">{entry.subject}</span>
              </div>
              <div className="mt-1 flex items-center gap-1 text-[10px]">
                <span className="mr-auto truncate text-slate-500">
                  #{entry.index} · {formatCommitTime(entry.timestamp)}
                </span>
                {(["apply", "pop", "drop"] as const).map((kind) => (
                  <button
                    key={kind}
                    title={hints[kind]}
                    aria-label={labels[kind] + " stash " + entry.index}
                    onClick={() => setChoice({ kind, entry })}
                    className={`rounded px-1 py-0.5 hover:bg-slate-700 ${kind === "drop" ? "text-rose-300" : "text-slate-300"}`}
                  >
                    {labels[kind]}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {choice && (
        <ActionDialog
          title={
            choice.kind === "save"
              ? "Save stash"
              : labels[choice.kind] + " stash #" + choice.entry.index
          }
          onClose={() => setChoice(null)}
          submit={labels[choice.kind]}
          pending={busy}
          danger={choice.kind === "drop"}
          onSubmit={(form) => void submit(form)}
        >
          {choice.kind === "save" ? (
            <>
              <label className="block">
                Message (optional)
                <input
                  type="text"
                  name="message"
                  className={field}
                  placeholder="Work in progress"
                />
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="untracked" className="accent-emerald-400" />
                Include untracked files
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="keepIndex" className="accent-emerald-400" />
                Keep staged changes in the index
              </label>
            </>
          ) : (
            <>
              <p className="break-all rounded bg-slate-800 p-3 font-mono">{choice.entry.subject}</p>
              <p className="text-slate-400">{hints[choice.kind]}</p>
            </>
          )}
        </ActionDialog>
      )}
    </section>
  );
}
