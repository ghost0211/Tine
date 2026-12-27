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
import { useI18n } from "@/i18n";
import { refreshRepo } from "@/lib/repoRefresh";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { AppError, RebasePlan, RebasePlanEntry, RebaseTodoAction } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import {
  REBASE_ACTIONS,
  getRebaseActionMeta,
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
  const { t } = useI18n();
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

  const validation = useMemo(() => validateRebasePlan(entries, t), [entries, t]);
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rebase-plan-title"
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-2xl"
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 id="rebase-plan-title" className="text-sm font-semibold text-text-strong">
              {t("rebase.plan.title")}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-muted">
              <span className="rounded border border-accent-border bg-accent-soft px-1.5 py-0.5 font-medium text-accent-text">
                {t("rebase.plan.branch", { branch: plan.headBranch })}
              </span>
              <span>
                {t("rebase.plan.base")}{" "}
                <span className="font-mono text-text-secondary">{plan.baseShortOid}</span>{" "}
                <span className="text-text-secondary">{plan.baseSubject || t("common.noSubject")}</span>
              </span>
              <span>
                {entries.length === 1
                  ? t("rebase.plan.rewritingOne")
                  : t("rebase.plan.rewritingMany", { count: entries.length })}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCancel()}
            disabled={busy}
            aria-label={t("rebase.plan.cancelAria")}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="mb-3 flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning-icon" />
            <p>{t("rebase.plan.warningRewrite", { sha: plan.baseShortOid })}</p>
          </div>

          {localError && (
            <div
              role="alert"
              className="mb-3 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text"
            >
              {localError}
            </div>
          )}

          {!confirming ? (
            <>
              <div className="mb-2 flex items-center justify-between text-caption text-text-muted">
                <span>{t("rebase.plan.reorderHint")}</span>
                <span className="font-mono">
                  {t("rebase.plan.countsSummary", {
                    pick: counts.pick,
                    reword: counts.reword,
                    edit: counts.edit,
                    squash: counts.squash,
                    fixup: counts.fixup,
                    drop: counts.drop,
                  })}
                </span>
              </div>

              {entries.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong py-10 text-xs text-text-faint">
                  <p>{t("rebase.plan.noCommits")}</p>
                </div>
              ) : (
                <ul className="space-y-1" aria-label={t("rebase.plan.listAria")}>
                  {entries.map((entry, index) => {
                    const meta = getRebaseActionMeta(entry.action, t);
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
                        className={`group flex items-center gap-2 rounded-md border border-l-4 border-border bg-surface px-2.5 py-2 text-xs transition focus:outline-none focus:ring-1 focus:ring-focus-ring ${
                          meta.rowAccentClass
                        } ${entry.action === "drop" ? "bg-danger-soft" : ""} ${
                          invalidLeading ? "border-danger-border ring-1 ring-danger-border" : ""
                        } ${dragging ? "opacity-50" : ""} ${
                          dropTarget ? "ring-1 ring-info-solid" : ""
                        }`}
                      >
                        <span
                          className="cursor-grab text-text-faint group-hover:text-text-secondary"
                          title={t("rebase.plan.dragTooltip")}
                          aria-hidden="true"
                        >
                          <GripVertical className="h-4 w-4" />
                        </span>
                        <span className="w-5 shrink-0 text-right font-mono text-micro text-text-faint">
                          {index + 1}
                        </span>

                        <select
                          value={entry.action}
                          aria-label={t("rebase.plan.actionAria", { sha: entry.shortOid })}
                          onChange={(event) =>
                            changeAction(
                              entry.oid,
                              event.target.value as RebaseTodoAction,
                            )
                          }
                          className={`w-24 shrink-0 appearance-none rounded border px-1.5 py-1 font-mono text-caption font-semibold outline-none focus:ring-1 focus:ring-focus-ring ${meta.badgeClass}`}
                        >
                          {REBASE_ACTIONS.map((action) => (
                            <option
                              key={action}
                              value={action}
                            >
                              {getRebaseActionMeta(action, t).shortLabel}
                            </option>
                          ))}
                        </select>

                        <span className="w-16 shrink-0 font-mono text-caption text-text-faint">
                          {entry.shortOid}
                        </span>

                        <div className="min-w-0 flex-1">
                          <div
                            className={`truncate text-text ${
                              entry.action === "drop"
                                ? "text-danger-text/80 line-through"
                                : ""
                            }`}
                            title={entry.subject}
                          >
                            {entry.subject || t("common.noCommitMessage")}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-micro">
                            <span className="text-text-faint">{meta.description}</span>
                            {(entry.action === "reword" || entry.action === "squash") && (
                              <span className="text-info-text">
                                {t("rebase.plan.messageEditorHint")}
                              </span>
                            )}
                            {entry.action === "drop" && (
                              <span className="inline-flex items-center gap-1 font-medium text-danger-text">
                                <AlertTriangle className="h-3 w-3" />
                                {t("rebase.plan.dropWarningInline")}
                              </span>
                            )}
                            {invalidLeading && (
                              <span className="font-medium text-danger-text">
                                {t("rebase.plan.invalidLeadingSquash")}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            disabled={index === 0 || busy}
                            onClick={() => move(index, index - 1)}
                            title={t("rebase.plan.moveUp")}
                            aria-label={t("rebase.plan.moveUpAria", { sha: entry.shortOid })}
                            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-30"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={index === entries.length - 1 || busy}
                            onClick={() => move(index, index + 1)}
                            title={t("rebase.plan.moveDown")}
                            aria-label={t("rebase.plan.moveDownAria", { sha: entry.shortOid })}
                            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-30"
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
              <h3 className="text-xs font-semibold tracking-wide text-text uppercase">
                {t("rebase.plan.confirmTitle")}
              </h3>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-md border border-border bg-surface p-2.5">
                  <div className="text-micro text-text-faint uppercase">{t("rebase.plan.branchLabel")}</div>
                  <div className="mt-0.5 truncate font-medium text-text">
                    {plan.headBranch}
                  </div>
                </div>
                <div className="rounded-md border border-border bg-surface p-2.5">
                  <div className="text-micro text-text-faint uppercase">{t("rebase.plan.baseCommitLabel")}</div>
                  <div className="mt-0.5 truncate font-mono text-text">
                    {plan.baseShortOid}{" "}
                    <span className="font-sans text-text-muted">
                      {plan.baseSubject}
                    </span>
                  </div>
                </div>
                <div className="rounded-md border border-border bg-surface p-2.5">
                  <div className="text-micro text-text-faint uppercase">{t("rebase.plan.resultingCommitsLabel")}</div>
                  <div className="mt-0.5 font-medium text-text">
                    {t("rebase.plan.resultingCommitsValue", {
                      kept: validation.keptCount,
                      dropped: validation.droppedCount,
                    })}
                  </div>
                </div>
              </div>

              <div className="rounded-md border border-border bg-surface p-3 text-caption text-text-secondary">
                <p className="mb-1 font-semibold text-text">{t("rebase.plan.plannedActions")}</p>
                <p className="font-mono text-text-muted">
                  {REBASE_ACTIONS.map(
                    (action) => `${counts[action]} ${getRebaseActionMeta(action, t).shortLabel}`,
                  ).join(" · ")}
                </p>
                {counts.edit > 0 && (
                  <p className="mt-1.5 text-purple-text">
                    {counts.edit === 1
                      ? t("rebase.plan.editPauseOne")
                      : t("rebase.plan.editPauseMany", { count: counts.edit })}
                  </p>
                )}
                {(counts.reword > 0 || counts.squash > 0) && (
                  <p className="mt-1 text-info-text">
                    {t("rebase.plan.rewordSquashNote")}
                  </p>
                )}
              </div>

              {droppedEntries.length > 0 && (
                <div className="rounded-md border border-danger-border bg-danger-soft p-3 text-caption text-danger-text">
                  <p className="flex items-center gap-1.5 font-semibold text-danger-text">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {droppedEntries.length === 1
                      ? t("rebase.plan.willBeDroppedOne")
                      : t("rebase.plan.willBeDroppedMany", { count: droppedEntries.length })}
                  </p>
                  <ul className="mt-1.5 space-y-0.5 font-mono text-caption text-danger-text/90">
                    {droppedEntries.map((entry) => (
                      <li key={entry.oid} className="truncate">
                        {entry.shortOid} {entry.subject}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {!validation.valid && (
                <div className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text">
                  {validation.errors.map((error) => (
                    <p key={error}>{error}</p>
                  ))}
                </div>
              )}

              {validation.warnings.map((warning) => (
                <div
                  key={warning}
                  className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                  <span>{warning}</span>
                </div>
              ))}

              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-surface p-3 text-xs text-text select-none">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-accent"
                />
                <span>
                  {t("rebase.plan.confirmCheckbox", {
                    branch: plan.headBranch,
                    sha: plan.baseShortOid,
                  })}
                </span>
              </label>
            </div>
          )}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-chrome px-4 py-3">
          <div className="min-w-0 text-caption">
            {validation.errors.length > 0 ? (
              <span className="text-danger-text">{validation.errors.join(" ")}</span>
            ) : validation.droppedCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-warning-text">
                <AlertTriangle className="h-3.5 w-3.5" />
                {validation.droppedCount === 1
                  ? t("rebase.plan.willBeDroppedOne")
                  : t("rebase.plan.willBeDroppedMany", { count: validation.droppedCount })}
              </span>
            ) : (
              <span className="text-text-muted">
                {entries.length === 1
                  ? t("rebase.plan.planReadyOne")
                  : t("rebase.plan.planReadyMany", { count: entries.length })}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCancel()}
              className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text hover:bg-control-hover disabled:opacity-50"
            >
              {cancelling && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t("common.cancel")}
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
                  className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text hover:bg-control-hover disabled:opacity-50"
                >
                  {t("rebase.plan.backToPlan")}
                </button>
                <button
                  type="button"
                  disabled={!validation.valid || !confirmed || busy}
                  onClick={() => void handleSubmit()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-danger-solid px-3.5 py-1.5 text-xs font-semibold text-danger-fg transition hover:bg-danger-solid-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  {t("rebase.plan.confirmAndStart")}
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
                className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
              >
                {t("rebase.plan.reviewAndStart")}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
