import { useQueryClient } from "@tanstack/react-query";
import { Check, Minus, Plus, RotateCcw, X } from "lucide-react";
import { useMemo, useState } from "react";
import { ActionDialog } from "@/features/sync/ActionDialog";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRepo } from "@/lib/repoRefresh";
import type { DiffLine, DiffTarget, FileDiff, PatchAction, PatchSelection } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import { emptySelection, selectable, toggleLine, type LineSelection } from "./selection";

type State = {
  version: string;
  selection: LineSelection;
  discard: PatchSelection | null;
};

export function usePatchControls(
  repoId: string,
  target: DiffTarget | null,
  diff?: FileDiff,
  readOnly = false,
) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const patchId = diff?.patchId;
  const enabled = !readOnly && !!patchId && !!target && target.kind !== "commitFile";
  const staged = target?.kind === "worktreeStaged";
  const version = JSON.stringify([repoId, target?.kind, target?.path, patchId]);
  const initial: State = { version, selection: emptySelection, discard: null };
  const [state, setState] = useState(initial);
  // Never carry selection or destructive confirmation to a new snapshot.
  if (state.version !== version) setState(initial);
  const { selection, discard } = state;
  const count = selection.lines.size;
  const lines = useMemo(() => [...selection.lines.values()], [selection.lines]);

  async function apply(action: PatchAction, scope: PatchSelection) {
    if (!target || !patchId || !enabled || busy) return;
    setBusy(true);
    useUiStore.getState().setRepoError(repoId, null);
    try {
      await ipc.applySelection(repoId, { target, patchId, action, selection: scope });
    } catch (err) {
      useUiStore
        .getState()
        .setRepoError(repoId, normalizeAppError(err));
    } finally {
      setState((prev) => (prev.version === version ? initial : prev));
      if (useUiStore.getState().activeRepoId === repoId) {
        await refreshRepo(client, repoId, false);
      } else {
        useUiStore.getState().updateRepoRuntime(repoId, {
          pendingRefresh: true,
        });
      }
      void client.invalidateQueries({ queryKey: ["commandLog"] });
      setBusy(false);
    }
  }

  function actions(scope: PatchSelection) {
    const label = scope.kind === "hunk" ? "Hunk" : "Selected";
    const Icon = staged ? Minus : Plus;
    return (
      <div className="flex shrink-0 items-center gap-1 font-sans text-caption">
        <button
          type="button"
          disabled={busy}
          onClick={() => void apply(staged ? "unstage" : "stage", scope)}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-success-text hover:bg-success-soft disabled:opacity-40"
        >
          <Icon size={12} />
          {staged ? "Unstage" : "Stage"} {label}
        </button>
        {!staged && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setState({ ...state, discard: scope })}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-danger-text hover:bg-danger-soft disabled:opacity-40"
          >
            <RotateCcw size={11} />
            Discard {label}
          </button>
        )}
      </div>
    );
  }

  function selected(h: number, i: number | null) {
    return enabled && i !== null && selection.lines.has(h + ":" + i);
  }
  function gutter(h: number, i: number | null, line: DiffLine | null) {
    if (!enabled || !diff) return null;
    if (!selectable(line) || i === null || !line) return <span className="w-6 shrink-0" />;
    const checked = selected(h, i);
    const description =
      line.kind === "addition" ? "added line " + line.newLineNo : "deleted line " + line.oldLineNo;
    return (
      <button
        type="button"
        disabled={busy}
        aria-pressed={checked}
        aria-label={"Select " + description}
        title="Select change · Shift-click to select a range"
        onClick={(event) =>
          setState({
            ...state,
            selection: toggleLine(diff.hunks, selection, [h, i], event.shiftKey),
          })
        }
        className="flex h-full w-6 shrink-0 items-center justify-center hover:bg-info-soft focus-visible:outline-focus-ring"
      >
        <span
          className={`grid h-3 w-3 place-items-center rounded-[3px] border ${checked ? "border-info-solid bg-info-solid text-info-fg" : "border-border-strong"}`}
        >
          {checked && <Check size={10} strokeWidth={3} />}
        </span>
      </button>
    );
  }

  const toolbar = !enabled ? null : count === 0 ? (
    <div className="flex min-h-[30px] shrink-0 items-center border-b border-border px-2 py-1 text-caption text-text-muted">
      Select changed lines using the checkboxes. Shift-click to select a range.
    </div>
  ) : (
    <div className="flex min-h-[30px] shrink-0 items-center gap-1 border-b border-info-border bg-info-soft px-2 py-1 text-caption">
      <span className="mr-auto truncate text-info-text">
        {count} {count === 1 ? "line" : "lines"} selected
      </span>
      {actions({ kind: "lines", lines })}
      <button
        aria-label="Clear selection"
        onClick={() => setState(initial)}
        className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
      >
        <X size={13} />
      </button>
    </div>
  );

  const deletesFile =
    target?.kind === "untracked" &&
    diff &&
    (discard?.kind === "hunk" ? diff.hunks.length === 1 : discard?.lines.length === diff.additions);
  const dialog =
    enabled && discard && target ? (
      <ActionDialog
        title={deletesFile ? "Delete untracked file?" : "Discard changes?"}
        danger
        pending={busy}
        submit={deletesFile ? "Delete file" : "Discard changes"}
        onClose={() => setState({ ...state, discard: null })}
        onSubmit={() => void apply("discard", discard)}
      >
        <p className="break-all rounded border border-border bg-surface-subtle p-3 font-mono text-text-strong">{target.path}</p>
        <p className="leading-5 text-text-secondary">
          {deletesFile
            ? "Discarding all lines will delete this untracked file."
            : discard.kind === "hunk"
              ? `Discard hunk ${discard.hunk + 1} from the working tree?`
              : `Discard ${discard.lines.length} selected ${discard.lines.length === 1 ? "line" : "lines"} from the working tree?`}{" "}
          This cannot be undone.
        </p>
      </ActionDialog>
    ) : null;

  function toggle(h: number, i: number, shift: boolean) {
    if (!enabled || !diff || busy) return;
    setState((prev) => ({
      ...prev,
      selection: toggleLine(diff.hunks, prev.selection, [h, i], shift),
    }));
  }

  function applySelected() {
    if (!enabled || busy || lines.length === 0) return;
    void apply(staged ? "unstage" : "stage", { kind: "lines", lines });
  }

  function clearSelection() {
    setState((prev) => ({ ...prev, selection: emptySelection }));
  }

  return {
    enabled,
    staged,
    busy,
    count,
    selection,
    patchId: patchId ?? null,
    toggle,
    applySelected,
    clearSelection,
    gutter,
    selected,
    toolbar,
    dialog,
    hunk: (hunk: number) => (enabled ? actions({ kind: "hunk", hunk }) : null),
  };
}
