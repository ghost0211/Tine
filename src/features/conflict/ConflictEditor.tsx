import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, Copy, Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRepo } from "@/lib/repoRefresh";
import type {
  AppError,
  ConflictSide,
  MergeDocument,
} from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import {
  ConflictDialog,
  StaleSnapshotDialog,
  dialogDangerButton,
  dialogPrimaryButton,
  dialogSecondaryButton,
} from "./ConflictDialog";
import { ConflictNavigator } from "./ConflictNavigator";
import { ConflictPane } from "./ConflictPane";
import {
  ConflictResultEditor,
  type ConflictResultController,
} from "./ConflictResultEditor";
import { ConflictResultToolbar } from "./ConflictResultToolbar";
import { ConflictResolutionView } from "./ConflictResolutionView";
import { ConflictToolbar } from "./ConflictToolbar";
import {
  adjacentBlockId,
  buildConflictModel,
  computeProgress,
  formatBytes,
  needsUnresolvedConfirmation,
  nextUnresolvedBlockId,
  unresolvedConfirmationMessage,
  type BlockChoice,
  type BlockStatus,
  type ConflictProgress,
} from "./conflictModel";
import { useConflictGuardStore } from "./conflictGuard";

interface ConflictEditorProps {
  repoId: string;
  path: string;
  onClose: () => void;
  onResolved: (info: { path: string }) => void;
}

type ActiveModal =
  | { kind: "stale"; error: AppError }
  | { kind: "unresolved"; message: string; retry: () => void }
  | { kind: "discard" }
  | { kind: "batch"; choice: "ours" | "theirs"; message: string; action: () => void }
  | { kind: "reset" }
  | { kind: "whole-file"; side: ConflictSide }
  | null;

function initialActiveId(model: ReturnType<typeof buildConflictModel>): string | null {
  return model.blocks.find((block) => block.initialFrom !== null)?.id ?? model.blocks[0]?.id ?? null;
}

export function ConflictEditor({
  repoId,
  path,
  onClose,
  onResolved,
}: ConflictEditorProps) {
  const queryClient = useQueryClient();
  const setLastError = (error: AppError | null) =>
    useUiStore.getState().setRepoError(repoId, error);
  const isDesktop = ipc.isDesktop();

  const [loadSeq, setLoadSeq] = useState(0);
  const [docMode, setDocMode] = useState<"worktree" | "generated">("worktree");
  const [busy, setBusy] = useState<"save" | "resolve" | "whole" | null>(null);
  const busyRef = useRef(false);
  const [dirty, setDirty] = useState(false);
  const snapshotIdRef = useRef<string | null>(null);
  const [statuses, setStatuses] = useState<Record<string, BlockStatus>>({});
  const [editedCount, setEditedCount] = useState(0);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [controllerReady, setControllerReady] = useState(false);
  const controllerRef = useRef<ConflictResultController | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [modal, setModal] = useState<ActiveModal>(null);
  const modalRef = useRef<ActiveModal>(null);
  modalRef.current = modal;
  const [showBase, setShowBase] = useState(false);
  const [syncScroll, setSyncScroll] = useState(true);
  const syncScrollRef = useRef(true);
  syncScrollRef.current = syncScroll;
  const [leftPercent, setLeftPercent] = useState(50);
  const [topPercent, setTopPercent] = useState(44);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const fileQuery = useQuery({
    queryKey: ["repo", repoId, "conflictFile", path, loadSeq],
    queryFn: () => ipc.getConflictFile(repoId, path),
    enabled: isDesktop,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const file = fileQuery.data ?? null;
  const docQuery = useQuery({
    queryKey: ["repo", repoId, "conflictMergeDoc", path, loadSeq, docMode],
    queryFn: () => ipc.getConflictMergeDocument(repoId, path, docMode === "worktree"),
    enabled: isDesktop && Boolean(file?.canTextMerge),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const doc: MergeDocument | null = docQuery.data ?? null;
  const model = useMemo(() => (doc ? buildConflictModel(doc) : null), [doc]);
  const progress: ConflictProgress | null = useMemo(
    () => (model ? computeProgress(model, statuses) : null),
    [model, statuses],
  );

  // Reset editor state when a fresh document snapshot arrives.
  useEffect(() => {
    if (!doc) return;
    snapshotIdRef.current = doc.file.snapshot.snapshotId;
    setStatuses({});
    setEditedCount(0);
    setDirty(false);
    setNotice(null);
    setModal(null);
    const modelNow = buildConflictModel(doc);
    setActiveBlockId(initialActiveId(modelNow));
  }, [doc]);

  useEffect(() => {
    return () => {
      useConflictGuardStore.getState().setDirty(repoId, path, false);
    };
  }, [repoId, path]);

  useEffect(() => {
    useConflictGuardStore.getState().setDirty(repoId, path, dirty);
  }, [repoId, path, dirty]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const activeBlock = useMemo(() => {
    if (!model) return null;
    return (
      model.blocks.find((block) => block.id === activeBlockId) ??
      model.blocks[0] ??
      null
    );
  }, [model, activeBlockId]);
  const activeBlockNumber = activeBlock && model
    ? model.blocks.findIndex((block) => block.id === activeBlock.id) + 1
    : 0;
  const activeStatus: BlockStatus = activeBlock
    ? (statuses[activeBlock.id] ??
      (activeBlock.assumedResolved ? "resolved" : "unresolved"))
    : "unresolved";
  const activeMappable = Boolean(
    activeBlock &&
      activeBlock.initialFrom !== null &&
      activeBlock.initialTo !== null,
  );
  const batchActionsAvailable = Boolean(
    controllerReady && doc && doc.mapping !== "manual" && (model?.mappedBlockIds.length ?? 0) > 0,
  );
  const blockActionsAvailable = Boolean(
    batchActionsAvailable && activeBlock && activeMappable,
  );

  const handleController = useCallback((controller: ConflictResultController | null) => {
    controllerRef.current = controller;
    setControllerReady(Boolean(controller));
  }, []);
  const handleStateChange = useCallback(
    (
      nextStatuses: Record<string, BlockStatus>,
      nextActiveId: string | null,
      nextEditedCount: number,
    ) => {
      setStatuses(nextStatuses);
      setActiveBlockId(nextActiveId);
      setEditedCount(nextEditedCount);
    },
    [],
  );
  const handleDirty = useCallback(() => setDirty(true), []);

  function activateBlock(id: string | null) {
    setActiveBlockId(id);
    controllerRef.current?.setActiveBlock(id, true);
  }

  function navigate(direction: 1 | -1) {
    if (!doc || !model) return;
    const target =
      nextUnresolvedBlockId(doc, statuses, activeBlockId, direction) ??
      adjacentBlockId(model, activeBlockId, direction);
    if (target) activateBlock(target);
  }

  function performSave(markResolved: boolean, confirmUnresolved: boolean) {
    if (!doc || busyRef.current) return;
    const controller = controllerRef.current;
    if (!controller) return;
    const sid = snapshotIdRef.current ?? doc.file.snapshot.snapshotId;
    const content = controller.getText();
    busyRef.current = true;
    setBusy(markResolved ? "resolve" : "save");
    setNotice(null);
    setLastError(null);
    void (async () => {
      try {
        const result = await ipc.saveConflictResult(repoId, {
          path,
          snapshotId: sid,
          content,
          markResolved,
          confirmUnresolved,
        });
        snapshotIdRef.current = result.snapshot.snapshotId;
        setDirty(false);
        if (result.stageError) {
          setLastError(result.stageError);
          setNotice(
            result.notice ??
              `Saved to the working tree, but Git staging failed: ${result.stageError.message}`,
          );
          await refreshRepo(queryClient, repoId, false);
          return;
        }
        if (result.resolved) {
          await refreshRepo(queryClient, repoId, true);
          void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
          onResolved({ path });
          return;
        }
        setNotice(
          result.notice ??
            "Saved to the working tree. The conflict remains unresolved.",
        );
        await refreshRepo(queryClient, repoId, false);
        void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
      } catch (err) {
        const appError = normalizeAppError(err);
        if (appError.code === "staleSnapshot") {
          setModal({ kind: "stale", error: appError });
        } else if (appError.code === "unresolvedConflicts") {
          setModal({
            kind: "unresolved",
            message: appError.message,
            retry: () => {
              setModal(null);
              performSave(true, true);
            },
          });
        } else {
          setLastError(appError);
          setNotice(appError.message);
        }
      } finally {
        busyRef.current = false;
        setBusy(null);
      }
    })();
  }

  function requestSave() {
    if (busyRef.current || !doc) return;
    performSave(false, false);
  }

  function requestSaveResolve() {
    if (busyRef.current || !doc || !progress) return;
    if (needsUnresolvedConfirmation(doc.mapping, progress)) {
      setModal({
        kind: "unresolved",
        message: unresolvedConfirmationMessage(
          doc.mapping,
          doc.blocks.length,
          progress,
        ),
        retry: () => {
          setModal(null);
          performSave(true, true);
        },
      });
      return;
    }
    performSave(true, false);
  }

  function performWholeFile(side: ConflictSide) {
    if (!doc || busyRef.current) return;
    const sid = snapshotIdRef.current ?? doc.file.snapshot.snapshotId;
    busyRef.current = true;
    setBusy("whole");
    setModal(null);
    setNotice(null);
    setLastError(null);
    void (async () => {
      try {
        const result = await ipc.resolveConflictWithSide(repoId, path, sid, side);
        if (result.stageError) {
          setLastError(result.stageError);
          setNotice(
            result.notice ??
              `Working tree updated, but staging failed: ${result.stageError.message}`,
          );
          await refreshRepo(queryClient, repoId, false);
          setDocMode("worktree");
          setLoadSeq((value) => value + 1);
          setDirty(false);
          return;
        }
        if (result.resolved) {
          setDirty(false);
          await refreshRepo(queryClient, repoId, true);
          void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
          onResolved({ path });
        }
      } catch (err) {
        const appError = normalizeAppError(err);
        if (appError.code === "staleSnapshot") {
          setModal({ kind: "stale", error: appError });
        } else {
          setLastError(appError);
          setNotice(appError.message);
        }
      } finally {
        busyRef.current = false;
        setBusy(null);
      }
    })();
  }

  function handleAcceptActive(choice: BlockChoice) {
    if (!activeBlock || !blockActionsAvailable || busyRef.current) return;
    const ok = controllerRef.current?.acceptBlock(activeBlock.id, choice);
    if (ok) setNotice(null);
  }

  function handleRequestAcceptAll(choice: "ours" | "theirs") {
    if (!batchActionsAvailable || busyRef.current) return;
    const controller = controllerRef.current;
    if (!controller) return;
    const run = () => {
      setModal(null);
      controller.acceptAll(choice);
    };
    if (controller.hasCustomizedBlocks()) {
      const label = choice === "ours" ? "Ours" : "Theirs";
      const editedNote =
        editedCount > 0 ? ` (${editedCount} block${editedCount === 1 ? "" : "s"} manually edited)` : "";
      setModal({
        kind: "batch",
        choice,
        message: `Accept All ${label} replaces every editable conflict block, including blocks you already resolved or manually edited${editedNote}. Auto-merged non-conflict content is preserved.`,
        action: run,
      });
    } else {
      run();
    }
  }

  function requestResetToMerge() {
    if (busyRef.current) return;
    setModal({ kind: "reset" });
  }

  function doResetToMerge() {
    setModal(null);
    setDocMode("generated");
    setLoadSeq((value) => value + 1);
    setDirty(false);
    setStatuses({});
    setNotice(null);
  }

  function reloadFromDisk() {
    setModal(null);
    setDocMode("worktree");
    setLoadSeq((value) => value + 1);
    setDirty(false);
    setStatuses({});
    setNotice(null);
  }

  function requestClose() {
    if (busyRef.current) return;
    if (dirty) setModal({ kind: "discard" });
    else onClose();
  }

  function copyEditorText() {
    const text = controllerRef.current?.getText() ?? "";
    void ipc
      .copyText(text)
      .then(() => setNotice("Current result copied to the clipboard."))
      .catch((err) => setLastError(normalizeAppError(err)));
  }

  // Keyboard shortcuts.
  const keyActionsRef = useRef({
    navigate,
    requestSave,
    requestSaveResolve,
    requestClose,
    search: () => controllerRef.current?.openSearch(),
    modalOpen: Boolean(modal),
  });
  keyActionsRef.current = {
    navigate,
    requestSave,
    requestSaveResolve,
    requestClose,
    search: () => controllerRef.current?.openSearch(),
    modalOpen: Boolean(modal),
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const actions = keyActionsRef.current;
      const mod = event.ctrlKey || event.metaKey;
      if (event.key === "F7") {
        event.preventDefault();
        if (!actions.modalOpen) actions.navigate(event.shiftKey ? -1 : 1);
        return;
      }
      if (mod && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (actions.modalOpen) return;
        if (event.shiftKey) actions.requestSaveResolve();
        else actions.requestSave();
        return;
      }
      if (mod && event.key.toLowerCase() === "f") {
        event.preventDefault();
        if (!actions.modalOpen) actions.search();
        return;
      }
      if (event.key === "Escape") {
        if (event.defaultPrevented || actions.modalOpen) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest(".cm-search")) return;
        actions.requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Linked scrolling across Ours / Base / Theirs / Result panes.
  const scrollersRef = useRef<
    Partial<Record<"ours" | "theirs" | "base" | "result", HTMLElement | null>>
  >({});
  const scrollCleanupRef = useRef<Partial<Record<string, () => void>>>({});
  const syncingScrollRef = useRef(false);
  const registerScroller = useCallback(
    (key: "ours" | "theirs" | "base" | "result", el: HTMLElement | null) => {
      scrollCleanupRef.current[key]?.();
      scrollCleanupRef.current[key] = undefined;
      if (!el) {
        if (scrollersRef.current[key] === el) scrollersRef.current[key] = null;
        return;
      }
      scrollersRef.current[key] = el;
      const onScroll = () => {
        if (!syncScrollRef.current || syncingScrollRef.current) return;
        syncingScrollRef.current = true;
        const max = el.scrollHeight - el.clientHeight;
        const ratio = max > 0 ? el.scrollTop / max : 0;
        for (const [otherKey, other] of Object.entries(scrollersRef.current)) {
          if (otherKey === key || !other) continue;
          const otherMax = other.scrollHeight - other.clientHeight;
          if (otherMax > 0) other.scrollTop = ratio * otherMax;
        }
        window.setTimeout(() => {
          syncingScrollRef.current = false;
        }, 0);
      };
      el.addEventListener("scroll", onScroll, { passive: true });
      scrollCleanupRef.current[key] = () => {
        el.removeEventListener("scroll", onScroll);
        if (scrollersRef.current[key] === el) scrollersRef.current[key] = null;
      };
    },
    [],
  );
  useEffect(() => {
    return () => {
      for (const cleanup of Object.values(scrollCleanupRef.current)) cleanup?.();
    };
  }, []);

  function beginResize(axis: "x" | "y", event: React.PointerEvent) {
    if (event.button !== 0) return;
    event.preventDefault();
    const body = bodyRef.current;
    if (!body) return;
    const rect = body.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      if (axis === "x") {
        const pct = ((ev.clientX - rect.left) / rect.width) * 100;
        setLeftPercent(Math.min(75, Math.max(25, pct)));
      } else {
        const pct = ((ev.clientY - rect.top) / rect.height) * 100;
        setTopPercent(Math.min(68, Math.max(22, pct)));
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const fileError = fileQuery.error ? normalizeAppError(fileQuery.error) : null;
  const docError = docQuery.error ? normalizeAppError(docQuery.error) : null;

  const dialogs = (
    <>
      {modal?.kind === "stale" && (
        <StaleSnapshotDialog
          error={modal.error}
          hasEditorContent={Boolean(controllerRef.current)}
          onKeepEditing={() => setModal(null)}
          onCopy={copyEditorText}
          onReload={reloadFromDisk}
        />
      )}
      {modal?.kind === "unresolved" && (
        <ConflictDialog
          title="Mark file resolved anyway?"
          tone="warning"
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={modal.retry}
                className={dialogPrimaryButton}
              >
                Save & Mark Resolved
              </button>
            </>
          }
        >
          <p>{modal.message}</p>
          <p className="text-[11px] leading-5 text-amber-100">
            Only this file is staged. Other conflicted files remain untouched,
            and Continue stays blocked while any conflict remains.
          </p>
        </ConflictDialog>
      )}
      {modal?.kind === "discard" && (
        <ConflictDialog
          title="Discard unsaved changes?"
          tone="warning"
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                Continue Editing
              </button>
              <button
                type="button"
                onClick={() => {
                  setModal(null);
                  setDirty(false);
                  onClose();
                }}
                className={dialogDangerButton}
              >
                Discard Changes
              </button>
            </>
          }
        >
          <p>
            The result editor has changes that have not been saved to the
            working tree. Closing now will discard those edits.
          </p>
          <p className="text-[11px] text-slate-400">
            Use Save if you want to keep a partial resolution; Save does not
            mark the conflict resolved.
          </p>
        </ConflictDialog>
      )}
      {modal?.kind === "batch" && (
        <ConflictDialog
          title={`Accept All ${modal.choice === "ours" ? "Ours" : "Theirs"}?`}
          tone="warning"
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={modal.action}
                className={dialogPrimaryButton}
              >
                Replace All Blocks
              </button>
            </>
          }
        >
          <p>{modal.message}</p>
        </ConflictDialog>
      )}
      {modal?.kind === "reset" && (
        <ConflictDialog
          title="Reset result to generated merge?"
          tone="warning"
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={doResetToMerge}
                className={dialogPrimaryButton}
              >
                Reset to Merge
              </button>
            </>
          }
        >
          <p>
            This regenerates conflict blocks from the Git stages and replaces
            the editor content with conflict markers.
          </p>
          <p className="text-[11px] text-slate-400">
            Unsaved manual edits in the editor will be lost. The working tree
            file is not changed until you press Save. You can also copy your
            current result first.
          </p>
          <button
            type="button"
            onClick={copyEditorText}
            className={`${dialogSecondaryButton} inline-flex items-center gap-1`}
          >
            <Copy className="h-3.5 w-3.5" />
            Copy Current Result
          </button>
        </ConflictDialog>
      )}
      {modal?.kind === "whole-file" && (
        <ConflictDialog
          title={`Use ${modal.side === "ours" ? "Ours" : "Theirs"} for the whole file?`}
          tone="warning"
          busy={busy === "whole"}
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                disabled={busy === "whole"}
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy === "whole"}
                onClick={() => performWholeFile(modal.side)}
                className={dialogDangerButton}
              >
                {busy === "whole"
                  ? "Resolving…"
                  : `Use ${modal.side === "ours" ? "Ours" : "Theirs"} & Resolve`}
              </button>
            </>
          }
        >
          <p>
            This replaces the entire file with the{" "}
            {modal.side === "ours" ? "Ours (stage 2)" : "Theirs (stage 3)"}{" "}
            version and marks this file resolved.
          </p>
          <p className="text-[11px] leading-5 text-rose-200">
            All auto-merged changes and manual edits in this editor for this
            file are discarded. Other conflicted files are not affected.
          </p>
        </ConflictDialog>
      )}
    </>
  );

  if (!isDesktop) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-slate-400">
        Conflict editor is available in the desktop app.
      </div>
    );
  }

  if (!file && fileQuery.isLoading) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--tine-bg)] text-xs text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
        <p>Loading conflict for {path}…</p>
        <button type="button" onClick={onClose} className={dialogSecondaryButton}>
          Back to Conflicts
        </button>
      </div>
    );
  }

  if (!file && fileError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--tine-bg)] p-6 text-xs text-slate-300">
        <AlertCircle className="h-6 w-6 text-rose-400" />
        <p className="max-w-lg text-center">{fileError.message}</p>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className={dialogSecondaryButton}>
            Back to Conflicts
          </button>
          <button
            type="button"
            onClick={() => setLoadSeq((value) => value + 1)}
            className={dialogPrimaryButton}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!file) return null;

  if (!file.canTextMerge) {
    return (
      <ConflictResolutionView
        repoId={repoId}
        file={file}
        onClose={requestClose}
        onResolved={() => onResolved({ path })}
        onReload={() => setLoadSeq((value) => value + 1)}
      />
    );
  }

  if (!doc && docQuery.isLoading) {
    return (
      <div className="flex h-full flex-col bg-[var(--tine-bg)]">
        <ConflictToolbar
          file={file}
          doc={null}
          progress={null}
          dirty={false}
          busy={busy}
          onPrev={() => {}}
          onNext={() => {}}
          onSave={() => {}}
          onSaveResolve={() => {}}
          onClose={requestClose}
        />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-xs text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
          <p>Computing three-way merge and conflict blocks…</p>
        </div>
      </div>
    );
  }

  if (!doc && docError) {
    return (
      <div className="flex h-full flex-col bg-[var(--tine-bg)]">
        <ConflictToolbar
          file={file}
          doc={null}
          progress={null}
          dirty={false}
          busy={busy}
          onPrev={() => {}}
          onNext={() => {}}
          onSave={() => {}}
          onSaveResolve={() => {}}
          onClose={requestClose}
        />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-xs text-slate-300">
          <AlertCircle className="h-6 w-6 text-rose-400" />
          <p className="max-w-lg text-center">{docError.message}</p>
          <div className="flex gap-2">
            <button type="button" onClick={requestClose} className={dialogSecondaryButton}>
              Back to Conflicts
            </button>
            <button
              type="button"
              onClick={() => setLoadSeq((value) => value + 1)}
              className={dialogPrimaryButton}
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!doc || !model || !progress) return null;

  const editorKey = `${repoId}:${path}:${loadSeq}:${docMode}`;
  const baseAvailable = doc.base !== null;
  const activeOursRange =
    activeBlock?.oursRange ?? null;
  const activeTheirsRange =
    activeBlock?.theirsRange ?? null;
  const activeBaseRange =
    activeBlock?.baseRange ?? null;
  const activeBaseText = doc.base?.text ?? "";
  const baseTitle = "Base · stage 1";
  const baseDescription =
    "Common ancestor used by the three-way merge";
  const eolLabel =
    doc.eol.style === "crLf"
      ? "CRLF"
      : doc.eol.style === "mixed"
        ? "Mixed EOL"
        : doc.eol.style === "lf"
          ? "LF"
          : "No newline";

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--tine-bg)]">
      <ConflictToolbar
        file={file}
        doc={doc}
        progress={progress}
        dirty={dirty}
        busy={busy}
        onPrev={() => navigate(-1)}
        onNext={() => navigate(1)}
        onSave={requestSave}
        onSaveResolve={requestSaveResolve}
        onClose={requestClose}
      />

      {notice && (
        <div className="flex shrink-0 items-start gap-2 border-b border-amber-500/30 bg-amber-950/30 px-3 py-1.5 text-[11px] text-amber-100">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span className="min-w-0 flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 rounded px-1 text-amber-200 hover:bg-amber-900/50"
          >
            Dismiss
          </button>
        </div>
      )}

      {doc.notices.length > 0 && (
        <div className="flex shrink-0 flex-col gap-0.5 border-b border-slate-800 bg-slate-900/60 px-3 py-1.5 text-[10px] text-slate-400">
          {doc.notices.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}

      <ConflictNavigator
        file={file}
        model={model}
        statuses={statuses}
        activeBlockId={activeBlockId}
        onSelect={activateBlock}
      />

      <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          className="flex min-h-[120px] min-w-0 overflow-hidden"
          style={{ height: `${topPercent}%` }}
        >
          <div
            className="flex min-h-0 min-w-0 overflow-hidden"
            style={{
              width: showBase && baseAvailable ? undefined : `${leftPercent}%`,
              flex: showBase && baseAvailable ? "1 1 0%" : undefined,
            }}
          >
            <ConflictPane
              side="ours"
              path={path}
              text={doc.ours.text}
              title={file.sources.ours.title}
              description={file.sources.ours.description}
              present={file.ours.present}
              activeRange={activeOursRange}
              showAccept
              acceptLabel="Accept Ours"
              acceptDisabled={busy !== null || !blockActionsAvailable}
              onAccept={() => handleAcceptActive("ours")}
              onScrollerReady={(el) => registerScroller("ours", el)}
            />
          </div>
          {!showBase || !baseAvailable ? (
            <div
              role="separator"
              aria-orientation="vertical"
              onPointerDown={(event) => beginResize("x", event)}
              className="w-1.5 shrink-0 cursor-col-resize bg-slate-800/80 transition hover:bg-emerald-500/40"
              title="Drag to resize Ours / Theirs panes"
            />
          ) : null}
          {showBase && baseAvailable && (
            <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
              <ConflictPane
                side="base"
                path={path}
                text={activeBaseText}
                title={baseTitle}
                description={baseDescription}
                present={file.base.present}
                activeRange={activeBaseRange}
                showAccept={false}
                onScrollerReady={(el) => registerScroller("base", el)}
              />
            </div>
          )}
          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <ConflictPane
              side="theirs"
              path={path}
              text={doc.theirs.text}
              title={file.sources.theirs.title}
              description={file.sources.theirs.description}
              present={file.theirs.present}
              activeRange={activeTheirsRange}
              showAccept
              acceptLabel="Accept Theirs"
              acceptDisabled={busy !== null || !blockActionsAvailable}
              onAccept={() => handleAcceptActive("theirs")}
              onScrollerReady={(el) => registerScroller("theirs", el)}
            />
          </div>
        </div>

        <div
          role="separator"
          aria-orientation="horizontal"
          onPointerDown={(event) => beginResize("y", event)}
          className="h-1.5 shrink-0 cursor-row-resize bg-slate-800/80 transition hover:bg-emerald-500/40"
          title="Drag to resize merge panes and result editor"
        />

        <div className="flex min-h-[190px] min-w-0 flex-1 flex-col">
          <ConflictResultToolbar
            mapping={doc.mapping}
            activeBlock={activeBlock}
            activeStatus={activeStatus}
            canBlockActions={blockActionsAvailable}
            canBatchActions={batchActionsAvailable}
            activeBlockNumber={activeBlockNumber}
            activeBlockCount={model.totalBlocks}
            baseAvailable={baseAvailable}
            showBase={showBase && baseAvailable}
            eolLabel={eolLabel}
            bom={doc.bom}
            syncScroll={syncScroll}
            canUseOurs={file.ours.present}
            canUseTheirs={file.theirs.present}
            disabled={busy !== null}
            canResetToMerge={true}
            onAccept={(choice) => handleAcceptActive(choice)}
            onMarkResolved={(resolved) => {
              if (activeBlock && blockActionsAvailable) {
                controllerRef.current?.markBlockResolved(activeBlock.id, resolved);
              }
            }}
            onResetBlock={() => {
              if (activeBlock && blockActionsAvailable) {
                const ok = controllerRef.current?.resetBlock(activeBlock.id);
                if (ok) setNotice(null);
              }
            }}
            onUndo={() => controllerRef.current?.undo()}
            onRedo={() => controllerRef.current?.redo()}
            onSearch={() => controllerRef.current?.openSearch()}
            onToggleBase={() => setShowBase((value) => !value)}
            onToggleSyncScroll={() => setSyncScroll((value) => !value)}
            onAcceptAll={handleRequestAcceptAll}
            onWholeFile={(side) => setModal({ kind: "whole-file", side })}
            onResetToMerge={requestResetToMerge}
          />

          <div className="min-h-0 flex-1 overflow-hidden" inert={busy !== null || modal !== null}>
            <ConflictResultEditor
              key={editorKey}
              document={doc}
              model={model}
              activeBlockId={activeBlockId}
              onController={handleController}
              onStateChange={handleStateChange}
              onDirty={handleDirty}
              onViewReady={(el) => registerScroller("result", el)}
            />
          </div>

          <footer className="hidden [@media(min-height:760px)]:flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-[var(--tine-panel)] px-3 py-2 text-[11px]">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-slate-400">
              {progress.manualMapping ? (
                <span className="inline-flex flex-wrap items-center gap-1.5 text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Conflict marker mapping unavailable — edit the result directly
                  or reset it to the generated merge.
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={requestResetToMerge}
                    className="rounded border border-amber-500/40 bg-amber-950/30 px-1.5 py-0.5 text-[10px] text-amber-100 hover:bg-amber-900/40 disabled:opacity-40"
                  >
                    Reset to Merge
                  </button>
                </span>
              ) : (
                <>
                  <span
                    className={`inline-flex items-center gap-1.5 ${
                      progress.remaining === 0
                        ? "text-emerald-300"
                        : "text-rose-200"
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        progress.remaining === 0
                          ? "bg-emerald-400"
                          : "bg-rose-400"
                      }`}
                    />
                    {progress.remaining === 0
                      ? "All conflict blocks resolved"
                      : `${progress.remaining} conflict block${
                          progress.remaining === 1 ? "" : "s"
                        } remaining`}
                  </span>
                  <span className="text-slate-500">
                    · {progress.resolved}/{progress.total} resolved
                  </span>
                  {progress.assumedResolved > 0 && (
                    <span className="text-slate-500">
                      · {progress.assumedResolved} already resolved in working
                      tree
                    </span>
                  )}
                </>
              )}
              {doc.file.worktree.size !== null && (
                <span className="hidden text-slate-600 lg:inline">
                  · worktree {formatBytes(doc.file.worktree.size)} ·{" "}
                  {doc.file.snapshot.worktreeKind} · {eolLabel}
                  {doc.bom ? " · BOM" : ""}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={busy !== null}
                onClick={requestClose}
                className={dialogSecondaryButton}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy !== null || !controllerReady}
                onClick={requestSave}
                className={dialogSecondaryButton}
                title="Save to working tree without resolving (Ctrl/Cmd+S)"
              >
                Save
              </button>
              <button
                type="button"
                disabled={busy !== null || !controllerReady}
                onClick={requestSaveResolve}
                className={dialogPrimaryButton}
                title="Save and mark resolved"
              >
                Save & Mark Resolved
              </button>
            </div>
          </footer>
        </div>
      </div>

      {dialogs}
    </div>
  );
}
