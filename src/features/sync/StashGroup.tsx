import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { useCommandHandlers } from "@/commands/commandRegistry";
import { t as translateGlobal, useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { formatCommitTime } from "@/lib/format";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type { StashAction, StashEntry } from "@/lib/types";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useUiStore } from "@/stores/uiStore";
import { ActionDialog, field } from "./ActionDialog";

type Choice = { kind: "save" } | { kind: "apply" | "pop" | "drop"; entry: StashEntry };

function stashLabel(kind: Choice["kind"], translate: TranslateFn): string {
  switch (kind) {
    case "save":
      return translate("stash.save");
    case "apply":
      return translate("stash.apply");
    case "pop":
      return translate("stash.pop");
    case "drop":
      return translate("stash.drop");
  }
}

function stashHint(kind: "apply" | "pop" | "drop", translate: TranslateFn): string {
  switch (kind) {
    case "apply":
      return translate("stash.hintApply");
    case "pop":
      return translate("stash.hintPop");
    case "drop":
      return translate("stash.hintDrop");
  }
}

export function StashGroup({ repoId, canSave }: { repoId: string; canSave: boolean }) {
  const { t } = useI18n();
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

  useCommandHandlers(repoId, {
    "repo.saveStash": {
      getAvailability: () => {
        if (!canSave) {
          return { enabled: false, reason: translateGlobal("stash.needInitialCommit") };
        }
        if (busy) {
          return { enabled: false, reason: translateGlobal("stash.busy") };
        }
        return { enabled: true, reason: null };
      },
      execute: () => {
        if (!canSave || busy) return;
        setOpen(true);
        setChoice({ kind: "save" });
      },
    },
  });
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
      <div className="flex items-center px-2 text-text-muted">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-caption font-semibold tracking-wider uppercase hover:text-text-strong"
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {t("stash.title")}
          <span className="ml-auto mr-2 text-micro font-normal text-text-faint">
            {entries.length}
          </span>
        </button>
        <button
          aria-label={t("stash.save")}
          title={canSave ? t("stash.save") : t("stash.needInitialCommitShort")}
          disabled={!canSave}
          onClick={() => {
            setOpen(true);
            setChoice({ kind: "save" });
          }}
          className="rounded p-1 hover:bg-hover hover:text-accent-icon disabled:opacity-40"
        >
          <Plus size={14} />
        </button>
      </div>
      {open && (
        <ul className="space-y-1 px-1.5">
          {!entries.length && (
            <li className="px-3 py-1 text-caption text-text-faint italic">
              {error ? t("stash.loadError") : t("common.none")}
            </li>
          )}
          {entries.map((entry) => (
            <li
              key={entry.oid + "-" + entry.index}
              className="rounded px-2 py-1 text-xs text-text-secondary hover:bg-hover"
            >
              <div className="flex items-center gap-1.5" title={entry.subject}>
                <Archive size={13} className="shrink-0 text-purple-icon" />
                <span className="truncate">{entry.subject}</span>
              </div>
              <div className="mt-1 flex items-center gap-1 text-micro">
                <span className="mr-auto truncate text-text-faint">
                  #{entry.index} · {formatCommitTime(entry.timestamp)}
                </span>
                {(["apply", "pop", "drop"] as const).map((kind) => {
                  const actionLabel = stashLabel(kind, t);
                  return (
                    <button
                      key={kind}
                      title={stashHint(kind, t)}
                      aria-label={t("stash.actionAria", {
                        action: actionLabel,
                        index: entry.index,
                      })}
                      onClick={() => setChoice({ kind, entry })}
                      className={`rounded px-1 py-0.5 hover:bg-active ${kind === "drop" ? "text-danger-text" : "text-text-secondary"}`}
                    >
                      {actionLabel}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      )}
      {choice && (
        <ActionDialog
          title={
            choice.kind === "save"
              ? t("stash.save")
              : t("stash.dialogTitleAction", {
                  action: stashLabel(choice.kind, t),
                  index: choice.entry.index,
                })
          }
          onClose={() => setChoice(null)}
          submit={stashLabel(choice.kind, t)}
          pending={busy}
          danger={choice.kind === "drop"}
          onSubmit={(form) => void submit(form)}
        >
          {choice.kind === "save" ? (
            <>
              <label className="block">
                {t("stash.messageLabel")}
                <input
                  type="text"
                  name="message"
                  className={field}
                  placeholder={t("stash.messagePlaceholder")}
                />
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="untracked" className="accent-accent" />
                {t("stash.includeUntracked")}
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="keepIndex" className="accent-accent" />
                {t("stash.keepIndex")}
              </label>
            </>
          ) : (
            <>
              <p className="break-all rounded border border-border bg-surface-subtle p-3 font-mono text-text-strong">{choice.entry.subject}</p>
              <p className="text-text-muted">{stashHint(choice.kind, t)}</p>
            </>
          )}
        </ActionDialog>
      )}
    </section>
  );
}
