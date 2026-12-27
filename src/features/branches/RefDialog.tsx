import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type { AppError, OpenedRepo, RefAction } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import { actionFromForm, refActionTitle } from "./actions";

const DESCRIPTION_KEYS = {
  switchBranch: "refs.desc.switchBranch",
  trackBranch: "refs.desc.trackBranch",
  deleteBranch: "refs.desc.deleteBranch",
  deleteTag: "refs.desc.deleteTag",
  renameTag: "refs.desc.renameTag",
  removeRemote: "refs.desc.removeRemote",
  setRemoteUrl: "refs.desc.setRemoteUrl",
} as const;

function refActionDescription(
  kind: RefAction["kind"],
  translate: TranslateFn,
): string | null {
  if (kind in DESCRIPTION_KEYS) {
    return translate(DESCRIPTION_KEYS[kind as keyof typeof DESCRIPTION_KEYS]);
  }
  return null;
}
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
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const { repoId, info } = repo;
  const { kind } = action;
  const title = refActionTitle(kind, t);
  const desc = refActionDescription(kind, t);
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
            {title}
          </h2>
          <button
            type="button"
            aria-label={t("common.closeDialog")}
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
          {desc && <p className="leading-5 text-text-muted">{desc}</p>}
          {showName && (
            <label className="block">
              {rename
                ? t("refs.field.newName")
                : kind === "trackBranch"
                  ? t("refs.field.localBranchName")
                  : t("refs.field.name")}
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
              {t("refs.field.target")}
              <select name="target" defaultValue={target} className={fieldStyle}>
                {info.headOid && (
                  <option value="HEAD">
                    {t("refs.field.targetHead", { ref: info.headBranch ?? info.headOid.slice(0, 8) })}
                  </option>
                )}
                {target !== "HEAD" && (
                  <option value={target}>
                    {t("refs.field.targetSelectedCommit", { sha: target.slice(0, 12) })}
                  </option>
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
              {t("refs.field.switchToNewBranch")}
            </label>
          )}
          {kind === "createTag" && (
            <label className="block">
              {t("refs.field.annotationOptional")}
              <textarea
                name="message"
                rows={3}
                className={fieldStyle}
                placeholder={t("refs.field.annotationPlaceholder")}
              />
            </label>
          )}
          {"url" in action && (
            <label className="block">
              {t("refs.field.remoteUrl")}
              <input
                className={fieldStyle}
                name="url"
                required
                autoComplete="off"
                spellCheck={false}
                placeholder={t("refs.field.remoteUrlPlaceholder")}
                defaultValue={action.url}
              />
              <span className="mt-1.5 block text-caption text-text-muted">
                {t("refs.field.remoteUrlHint")}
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
            {t("common.cancel")}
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
            {title}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
