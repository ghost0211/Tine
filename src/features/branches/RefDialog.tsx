import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type { AppError, OpenedRepo, RefAction } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import { actionFromForm, titles } from "./actions";

const description: Partial<Record<RefAction["kind"], string>> = {
  switchBranch: "Git will stop if switching would overwrite local changes.",
  trackBranch: "Create a local tracking branch and switch to it.",
  deleteBranch: "Remove this local branch. Git will check that its work is merged.",
  deleteTag: "Remove this local tag. This leaves tags on the server unchanged.",
  renameTag:
    "Only the local reference changes. Annotated tags keep their original name and signature inside the tag object.",
  removeRemote:
    "Remove this remote and its local tracking references. The server repository and local branches will remain.",
  setRemoteUrl: "Replace the primary URL. Separately configured push URLs stay unchanged.",
};
const fieldStyle =
  "mt-1.5 block w-full rounded-md border border-input-border bg-input-bg px-3 py-2 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring";

export function RefDialog({
  repo,
  action,
  onClose,
}: {
  repo: OpenedRepo;
  action: RefAction;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const { repoId, info } = repo;
  const { kind } = action;
  const rename = "newName" in action;
  const destructive = kind === "deleteBranch" || kind === "deleteTag" || kind === "removeRemote";
  const showName = rename || "target" in action || kind === "addRemote" || kind === "trackBranch";
  const subject = kind === "trackBranch" ? action.upstream : action.name;
  const target = "target" in action ? action.target : null;

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>("input:not([type=checkbox])")?.select();
    return () => dialog.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const operation = actionFromForm(action, new FormData(event.currentTarget));
    setPending(true);
    setError(null);
    try {
      await ipc.applyRefAction(repoId, operation);
      const ui = useUiStore.getState();
      if (ui.activeRepoId === repoId) {
        ui.setRepoError(repoId, null);
        if (
          kind === "switchBranch" ||
          kind === "trackBranch" ||
          (operation.kind === "createBranch" && operation.switch)
        ) {
          ui.updateWorkspace(repoId, {
            selectedCommitOid: null,
            amend: false,
            amendHeadOid: null,
            amendBranch: null,
          });
        }
      }
      await refreshRelatedWorktrees(client, repoId, true);
      onClose();
    } catch (err) {
      setError(normalizeAppError(err));
    } finally {
      setPending(false);
      void client.invalidateQueries({ queryKey: ["commandLog"] });
    }
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby="ref-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
      className="m-auto w-[420px] rounded-xl border border-border-strong bg-panel text-text shadow-2xl"
    >
      <form onSubmit={submit} className="text-xs">
        <header className="flex items-center justify-between border-b border-border bg-chrome px-5 py-4">
          <h2 id="ref-title" className="text-sm font-semibold text-text-strong">
            {titles[kind]}
          </h2>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={pending}
            onClick={onClose}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
          >
            <X size={15} />
          </button>
        </header>
        <fieldset disabled={pending} className="min-w-0 space-y-4 p-5">
          {subject && (
            <div className="break-all rounded-md border border-border bg-surface-subtle px-3 py-2 font-mono text-text-strong">{subject}</div>
          )}
          {description[kind] && <p className="leading-5 text-text-muted">{description[kind]}</p>}
          {showName && (
            <label className="block">
              {rename ? "New name" : kind === "trackBranch" ? "Local branch name" : "Name"}
              <input
                className={fieldStyle}
                name="name"
                autoComplete="off"
                spellCheck={false}
                required
                defaultValue={action.name}
                placeholder={kind === "addRemote" ? "origin" : undefined}
              />
            </label>
          )}
          {target && (
            <label className="block">
              Target
              <select name="target" defaultValue={target} className={fieldStyle}>
                {info.headOid && (
                  <option value="HEAD">HEAD · {info.headBranch ?? info.headOid.slice(0, 8)}</option>
                )}
                {target !== "HEAD" && (
                  <option value={target}>Selected commit · {target.slice(0, 12)}</option>
                )}
              </select>
            </label>
          )}
          {action.kind === "createBranch" && !info.isBare && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="accent-accent"
                name="switch"
                defaultChecked={action.switch}
              />
              Switch to the new branch
            </label>
          )}
          {kind === "createTag" && (
            <label className="block">
              Annotation (optional)
              <textarea
                name="message"
                rows={3}
                className={fieldStyle}
                placeholder="Leave blank for a lightweight tag"
              />
            </label>
          )}
          {"url" in action && (
            <label className="block">
              Remote URL
              <input
                className={fieldStyle}
                name="url"
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="git@example.com:owner/repo.git"
                defaultValue={action.url}
              />
              <span className="mt-1.5 block text-caption text-text-muted">
                Use SSH or a credential helper. Omit passwords and tokens.
              </span>
            </label>
          )}
          {error && (
            <div
              role="alert"
              className="flex gap-2 rounded-md border border-danger-border bg-danger-soft p-3 text-danger-text"
            >
              <AlertTriangle size={15} className="shrink-0" />
              <pre className="max-h-36 overflow-auto font-sans break-words whitespace-pre-wrap select-text">
                {error.stderr || error.message}
              </pre>
            </div>
          )}
        </fieldset>
        <footer className="flex justify-end gap-2 border-t border-border bg-chrome px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="rounded-md px-3 py-2 text-text-secondary hover:bg-hover hover:text-text-strong"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={pending}
            className={`flex items-center gap-2 rounded-md px-3 py-2 font-semibold disabled:opacity-60 ${
              destructive
                ? "bg-danger-solid text-danger-fg hover:bg-danger-solid-hover"
                : "bg-accent text-accent-fg hover:bg-accent-hover"
            }`}
          >
            {pending && <Loader2 size={14} className="animate-spin" />}
            {titles[kind]}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
