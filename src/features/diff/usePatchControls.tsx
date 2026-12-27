import { useQueryClient } from "@tanstack/react-query";
import { Check, Minus, Plus, RotateCcw, X } from "lucide-react";
import { useMemo, useState } from "react";
import { ActionDialog } from "@/features/sync/ActionDialog";
import { useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRepo } from "@/lib/repoRefresh";
import type {
  DiffLine,
  DiffTarget,
  FileDiff,
  PatchAction,
  PatchSelection,
} from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import {
  emptySelection,
  selectable,
  toggleLine,
  type LineSelection,
} from "./selection";

type State = {
  version: string;
  selection: LineSelection;
  discard: PatchSelection | null;
};

export interface PatchControlsOptions {
  contextLines?: number;
  ignoreWhitespace?: boolean;
  wordWrap?: boolean;
  lineHeight?: number;
}

export function usePatchControls(
  repoId: string,
  target: DiffTarget | null,
  diff?: FileDiff,
  readOnly = false,
  options?: PatchControlsOptions,
) {
  const { t } = useI18n();
  const client = useQueryClient();
  const confirmBeforeDiscard = useSettingsStore(
    (s) => s.general.confirmBeforeDiscard,
  );
  const [busy, setBusy] = useState(false);
  const patchId = diff?.patchId;
  const whitespaceIgnored = Boolean(
    options?.ignoreWhitespace || diff?.ignoreWhitespace,
  );
  const enabled =
    !readOnly &&
    !whitespaceIgnored &&
    !!patchId &&
    !!target &&
    target.kind !== "commitFile";
  const staged = target?.kind === "worktreeStaged";
  const contextLines = options?.contextLines ?? null;
  const version = JSON.stringify([
    repoId,
    target?.kind,
    target?.path,
    patchId,
    contextLines,
    whitespaceIgnored,
  ]);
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
      await ipc.applySelection(repoId, {
        target,
        patchId,
        action,
        selection: scope,
        contextLines,
        ignoreWhitespace: false,
      });
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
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
    const isHunk = scope.kind === "hunk";
    const Icon = staged ? Minus : Plus;
    const primaryLabel = staged
      ? isHunk
        ? t("diff.unstageHunk")
        : t("diff.unstageSelected")
      : isHunk
        ? t("diff.stageHunk")
        : t("diff.stageSelected");
    const discardLabel = isHunk
      ? t("diff.discardHunk")
      : t("diff.discardSelected");
    return (
      <div className="flex shrink-0 items-center gap-1 font-sans text-caption">
        <button
          type="button"
          disabled={busy}
          onClick={() => void apply(staged ? "unstage" : "stage", scope)}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-success-text hover:bg-success-soft disabled:opacity-40"
        >
          <Icon size={12} />
          {primaryLabel}
        </button>
        {!staged && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (confirmBeforeDiscard) {
                setState({ ...state, discard: scope });
              } else {
                void apply("discard", scope);
              }
            }}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-danger-text hover:bg-danger-soft disabled:opacity-40"
          >
            <RotateCcw size={11} />
            {discardLabel}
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
    if (!selectable(line) || i === null || !line) {
      return <span className="w-6 shrink-0" />;
    }
    const checked = selected(h, i);
    const ariaLabel =
      line.kind === "addition"
        ? t("diff.selectAddedLineAria", { line: line.newLineNo ?? "" })
        : t("diff.selectDeletedLineAria", { line: line.oldLineNo ?? "" });
    return (
      <button
        type="button"
        disabled={busy}
        aria-pressed={checked}
        aria-label={ariaLabel}
        title={t("diff.selectLineTooltip")}
        onClick={(event) =>
          setState({
            ...state,
            selection: toggleLine(diff.hunks, selection, [h, i], event.shiftKey),
          })
        }
        style={
          options?.wordWrap && options.lineHeight
            ? { height: `${options.lineHeight}px` }
            : undefined
        }
        className={`flex w-6 shrink-0 items-center justify-center hover:bg-info-soft focus-visible:outline-focus-ring ${
          options?.wordWrap ? "" : "h-full"
        }`}
      >
        <span
          className={`grid h-3 w-3 place-items-center rounded-[3px] border ${
            checked
              ? "border-info-solid bg-info-solid text-info-fg"
              : "border-border-strong"
          }`}
        >
          {checked && <Check size={10} strokeWidth={3} />}
        </span>
      </button>
    );
  }

  const toolbar = !enabled ? null : count === 0 ? (
    <div className="flex min-h-[30px] shrink-0 items-center border-b border-border px-2 py-1 text-caption text-text-muted">
      {t("diff.selectLinesHint")}
    </div>
  ) : (
    <div className="flex min-h-[30px] shrink-0 items-center gap-1 border-b border-info-border bg-info-soft px-2 py-1 text-caption">
      <span className="mr-auto truncate text-info-text">
        {t("diff.linesSelected", { count })}
      </span>
      {actions({ kind: "lines", lines })}
      <button
        type="button"
        aria-label={t("diff.clearSelection")}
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
    (discard?.kind === "hunk"
      ? diff.hunks.length === 1
      : discard?.lines.length === diff.additions);
  const dialog =
    enabled && discard && target ? (
      <ActionDialog
        title={
          deletesFile
            ? t("diff.deleteUntrackedTitle")
            : t("diff.discardChangesTitle")
        }
        danger
        pending={busy}
        submit={
          deletesFile
            ? t("diff.deleteFileButton")
            : t("diff.discardChangesButton")
        }
        onClose={() => setState({ ...state, discard: null })}
        onSubmit={() => void apply("discard", discard)}
      >
        <p className="break-all rounded border border-border bg-surface-subtle p-3 font-mono text-text-strong">
          {target.path}
        </p>
        <p className="leading-5 text-text-secondary">
          {deletesFile
            ? t("diff.discardUntrackedBody")
            : discard.kind === "hunk"
              ? t("diff.discardHunkBody", { hunk: discard.hunk + 1 })
              : t("diff.discardLinesBody", { count: discard.lines.length })}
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
    whitespaceIgnored,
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
