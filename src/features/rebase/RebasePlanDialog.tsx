import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  Loader2,
  ShieldAlert,
  X,
} from "lucide-react";
import { type DragEvent, type KeyboardEvent, useMemo, useState } from "react";
import { refreshRepo } from "@/lib/repoRefresh";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { AppError, RebasePlan, RebasePlanEntry, RebaseTodoAction } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import {
  REBASE_ACTIONS,
  REBASE_ACTION_META,
  moveEntry,
  planCounts,
  setEntryAction,
  validateRebasePlan,
} from "./rebasePlan";

interface RebasePlanDialogProps {
  repoId: string;
  plan: RebasePlan;
}

export function RebasePlanDialog({ repoId, plan }: RebasePlanDialogProps) {
  const queryClient = useQueryClient();
  const setLastError = (error: AppError | null) =>
    useUiStore.getState().setRepoError(repoId, error);
  const [entries, setEntries] = useState<RebasePlanEntry[]>(() =>
    plan.entries.map((entry) => ({ ...entry })),
  );
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const validation = useMemo(() => validateRebasePlan(entries), [entries]);
  const counts = useMemo(() => planCounts(entries), [entries]);
  const firstKeptIndex = useMemo(
    () => entries.findIndex((entry) => entry.action !== "drop"),
    [entries],
  );
  const droppedEntries = useMemo(
    () => entries.filter((entry) => entry.action === "drop"),
    [entries],
  );

  const busy = submitting || cancelling;

  const move = (from: number, to: number) => {
    setEntries((current) => moveEntry(current, from, to));
    setLocalError(null);
  };

  const changeAction = (oid: string, action: RebaseTodoAction) => {
    setEntries((current) => setEntryAction(current, oid, action));
    setLocalError(null);
  };

  const handleRowKeyDown = (
    event: KeyboardEvent<HTMLLIElement>,
    index: number,
  ) => {
    if (event.target instanceof HTMLSelectElement && !event.altKey) return;
    if (!event.altKey) return;
    if (event.key === "ArrowUp" && index > 0) {
      event.preventDefault();
      move(index, index - 1);
    } else if (event.key === "ArrowDown" && index < entries.length - 1) {
      event.preventDefault();
      move(index, index + 1);
    }
  };

  const handleDragStart = (event: DragEvent<HTMLLIElement>, index: number) => {
    setDragIndex(index);
    setLocalError(null);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(index));
  };

  const handleDragOver = (event: DragEvent<HTMLLIElement>, index: number) => {
    if (dragIndex === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dragOverIndex !== index) setDragOverIndex(index);
  };

  const handleDrop = (event: DragEvent<HTMLLIElement>, index: number) => {
    event.preventDefault();
    const raw = event.dataTransfer.getData("text/plain");
    const from = dragIndex ?? (raw ? Number.parseInt(raw, 10) : Number.NaN);
    if (Number.isInteger(from) && from >= 0 && from < entries.length) {
      move(from, index);
    }
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const handleSubmit = async () => {
    if (!validation.valid || !confirmed || busy) return;
    setSubmitting(true);
    setLocalError(null);
    setLastError(null);
    try {
      const state = await ipc.submitRebasePlan(
        repoId,
        entries.map((entry) => ({ oid: entry.oid, action: entry.action })),
      );
      queryClient.setQueryData(["repo", repoId, "rebaseState"], state);
      await refreshRepo(queryClient, repoId, true);
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } catch (err) {
      const error = normalizeAppError(err);
      setLocalError(error.message);
      setLastError(error);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setCancelling(true);
    setLocalError(null);
    setLastError(null);
    try {
      const state = await ipc.cancelRebase(repoId);
      queryClient.setQueryData(["repo", repoId, "rebaseState"], state);
      await refreshRepo(queryClient, repoId, true);
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } catch (err) {
      const error = normalizeAppError(err);
      setLocalError(error.message);
      setLastError(error);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rebase-plan-title"
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[var(--tine-panel)] shadow-2xl"
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-800 px-4 py-3">
          <div className="min-w-0">
            <h2 id="rebase-plan-title" className="text-sm font-semibold text-white">
              Interactive Rebase Plan
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
              <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-200">
                Branch: {plan.headBranch}
              </span>
              <span>
                Base:{" "}
                <span className="font-mono text-slate-300">{plan.baseShortOid}</span>{" "}
                <span className="text-slate-300">{plan.baseSubject || "(no subject)"}</span>
              </span>
              <span>
                Rewriting{" "}
                <span className="font-medium text-slate-200">{entries.length}</span>{" "}
                commit{entries.length === 1 ? "" : "s"} after base
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCancel()}
            disabled={busy}
            aria-label="Cancel rebase plan"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="mb-3 flex items-start gap-2 rounded-md border border-amber-500/35 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-100">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <p>
              Rewriting history creates new commit IDs after{" "}
              <span className="font-mono">{plan.baseShortOid}</span>. Commits already pushed
              to a shared branch will require a force-push from your terminal; Tine will
              never force-push. Do not rebase commits others have based work on.
            </p>
          </div>

          {localError && (
            <div
              role="alert"
              className="mb-3 rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-100"
            >
              {localError}
            </div>
          )}

          {!confirming ? (
            <>
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  Drag rows or use <kbd className="rounded bg-slate-800 px-1">Alt+↑/↓</kbd>{" "}
                  to reorder. Git executes the plan from top to bottom; the top commit is
                  applied first.
                </span>
                <span className="font-mono">
                  {counts.pick} pick · {counts.reword} reword · {counts.edit} edit ·{" "}
                  {counts.squash} squash · {counts.fixup} fixup · {counts.drop} drop
                </span>
              </div>

              {entries.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 py-10 text-xs text-slate-500">
                  <p>No commits are included in this rebase range.</p>
                </div>
              ) : (
                <ul className="space-y-1" aria-label="Rebase plan commits">
                  {entries.map((entry, index) => {
                    const meta = REBASE_ACTION_META[entry.action];
                    const isFirstKept = index === firstKeptIndex;
                    const invalidLeading =
                      isFirstKept &&
                      (entry.action === "squash" || entry.action === "fixup");
                    const dragging = dragIndex === index;
                    const dropTarget =
                      dragOverIndex === index && dragIndex !== null && dragIndex !== index;
                    return (
                      <li
                        key={entry.oid}
                        tabIndex={0}
                        draggable
                        onDragStart={(event) => handleDragStart(event, index)}
                        onDragOver={(event) => handleDragOver(event, index)}
                        onDrop={(event) => handleDrop(event, index)}
                        onDragEnd={handleDragEnd}
                        onKeyDown={(event) => handleRowKeyDown(event, index)}
                        className={`group flex items-center gap-2 rounded-md border border-l-4 border-slate-800 bg-slate-900/70 px-2.5 py-2 text-xs transition focus:outline-none focus:ring-1 focus:ring-sky-500/70 ${
                          meta.rowAccentClass
                        } ${entry.action === "drop" ? "bg-rose-950/25" : ""} ${
                          invalidLeading ? "border-rose-500/70 ring-1 ring-rose-500/50" : ""
                        } ${dragging ? "opacity-50" : ""} ${
                          dropTarget ? "ring-1 ring-sky-400/70" : ""
                        }`}
                      >
                        <span
                          className="cursor-grab text-slate-600 group-hover:text-slate-300"
                          title="Drag to reorder"
                          aria-hidden="true"
                        >
                          <GripVertical className="h-4 w-4" />
                        </span>
                        <span className="w-5 shrink-0 text-right font-mono text-[10px] text-slate-500">
                          {index + 1}
                        </span>

                        <select
                          value={entry.action}
                          aria-label={`Action for ${entry.shortOid}`}
                          onChange={(event) =>
                            changeAction(
                              entry.oid,
                              event.target.value as RebaseTodoAction,
                            )
                          }
                          className={`w-24 shrink-0 appearance-none rounded border px-1.5 py-1 font-mono text-[11px] font-semibold outline-none focus:ring-1 focus:ring-sky-400 ${meta.badgeClass}`}
                        >
                          {REBASE_ACTIONS.map((action) => (
                            <option
                              key={action}
                              value={action}
                              className="bg-slate-900 text-slate-100"
                            >
                              {REBASE_ACTION_META[action].shortLabel}
                            </option>
                          ))}
                        </select>

                        <span className="w-16 shrink-0 font-mono text-[11px] text-slate-500">
                          {entry.shortOid}
                        </span>

                        <div className="min-w-0 flex-1">
                          <div
                            className={`truncate text-slate-100 ${
                              entry.action === "drop"
                                ? "text-rose-200/80 line-through"
                                : ""
                            }`}
                            title={entry.subject}
                          >
                            {entry.subject || "(no commit message)"}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
                            <span className="text-slate-500">{meta.description}</span>
                            {(entry.action === "reword" || entry.action === "squash") && (
                              <span className="text-sky-300/80">
                                Message editor opens when Git reaches this step
                              </span>
                            )}
                            {entry.action === "drop" && (
                              <span className="inline-flex items-center gap-1 font-medium text-rose-300">
                                <AlertTriangle className="h-3 w-3" />
                                Commit will be removed
                              </span>
                            )}
                            {invalidLeading && (
                              <span className="font-medium text-rose-300">
                                First kept commit cannot be squash/fixup
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            disabled={index === 0 || busy}
                            onClick={() => move(index, index - 1)}
                            title="Move up (Alt+↑)"
                            aria-label={`Move ${entry.shortOid} up`}
                            className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white disabled:opacity-30"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={index === entries.length - 1 || busy}
                            onClick={() => move(index, index + 1)}
                            title="Move down (Alt+↓)"
                            aria-label={`Move ${entry.shortOid} down`}
                            className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white disabled:opacity-30"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <h3 className="text-xs font-semibold tracking-wide text-slate-200 uppercase">
                Confirm History Rewrite
              </h3>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5">
                  <div className="text-[10px] text-slate-500 uppercase">Branch</div>
                  <div className="mt-0.5 truncate font-medium text-slate-100">
                    {plan.headBranch}
                  </div>
                </div>
                <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5">
                  <div className="text-[10px] text-slate-500 uppercase">Base commit</div>
                  <div className="mt-0.5 truncate font-mono text-slate-100">
                    {plan.baseShortOid}{" "}
                    <span className="font-sans text-slate-400">
                      {plan.baseSubject}
                    </span>
                  </div>
                </div>
                <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5">
                  <div className="text-[10px] text-slate-500 uppercase">Resulting commits</div>
                  <div className="mt-0.5 font-medium text-slate-100">
                    {validation.keptCount} kept · {validation.droppedCount} dropped
                  </div>
                </div>
              </div>

              <div className="rounded-md border border-slate-800 bg-slate-900/60 p-3 text-[11px] text-slate-300">
                <p className="mb-1 font-semibold text-slate-200">Planned actions</p>
                <p className="font-mono text-slate-400">
                  {REBASE_ACTIONS.map(
                    (action) => `${counts[action]} ${REBASE_ACTION_META[action].shortLabel}`,
                  ).join(" · ")}
                </p>
                {counts.edit > 0 && (
                  <p className="mt-1.5 text-violet-200">
                    {counts.edit} edit pause{counts.edit === 1 ? "" : "s"} will stop the
                    rebase so you can amend before continuing.
                  </p>
                )}
                {(counts.reword > 0 || counts.squash > 0) && (
                  <p className="mt-1 text-sky-200">
                    The built-in commit message editor will open for reword and squash
                    steps.
                  </p>
                )}
              </div>

              {droppedEntries.length > 0 && (
                <div className="rounded-md border border-rose-500/40 bg-rose-950/35 p-3 text-[11px] text-rose-100">
                  <p className="flex items-center gap-1.5 font-semibold text-rose-200">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {droppedEntries.length} commit
                    {droppedEntries.length === 1 ? "" : "s"} will be dropped
                  </p>
                  <ul className="mt-1.5 space-y-0.5 font-mono text-[11px] text-rose-200/90">
                    {droppedEntries.map((entry) => (
                      <li key={entry.oid} className="truncate">
                        {entry.shortOid} {entry.subject}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {!validation.valid && (
                <div className="rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-100">
                  {validation.errors.map((error) => (
                    <p key={error}>{error}</p>
                  ))}
                </div>
              )}

              {validation.warnings.map((warning) => (
                <div
                  key={warning}
                  className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-100"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>{warning}</span>
                </div>
              ))}

              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-200 select-none">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-emerald-500"
                />
                <span>
                  I understand this rewrites the history of{" "}
                  <span className="font-semibold text-white">{plan.headBranch}</span>{" "}
                  after <span className="font-mono">{plan.baseShortOid}</span>. Tine
                  will not force-push automatically.
                </span>
              </label>
            </div>
          )}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-950/70 px-4 py-3">
          <div className="min-w-0 text-[11px]">
            {validation.errors.length > 0 ? (
              <span className="text-rose-300">{validation.errors.join(" ")}</span>
            ) : validation.droppedCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" />
                {validation.droppedCount} commit
                {validation.droppedCount === 1 ? "" : "s"} will be dropped
              </span>
            ) : (
              <span className="text-slate-400">
                Plan ready · {entries.length} commit{entries.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCancel()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              {cancelling && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Cancel
            </button>
            {confirming ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirming(false);
                    setConfirmed(false);
                  }}
                  className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                >
                  Back to Plan
                </button>
                <button
                  type="button"
                  disabled={!validation.valid || !confirmed || busy}
                  onClick={() => void handleSubmit()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  Confirm & Start Rebase
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={!validation.valid || entries.length === 0 || busy}
                onClick={() => {
                  setConfirming(true);
                  setConfirmed(false);
                }}
                className="rounded-md bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
              >
                Review & Start...
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
