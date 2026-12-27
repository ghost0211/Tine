import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, Copy, Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hasBlockingModalOrMenu,
  updateRepoRuntimeSurface,
} from "@/commands/commandContext";
import { useCommandHandlers } from "@/commands/commandRegistry";
import { t as translateGlobal, useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRepo } from "@/lib/repoRefresh";
import type {
  AppError,
  ConflictSide,
  MergeDocument,
} from "@/lib/types";
import {
  formatWithShortcut,
  useCommandShortcutLabel,
} from "@/stores/settingsStore";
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
  describeEol,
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
  const { t } = useI18n();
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
  const saveShortcut = useCommandShortcutLabel("conflict.save");
  const saveResolveShortcut = useCommandShortcutLabel("conflict.saveAndResolve");

  // Publish active conflict path to the runtime context surface while mounted.
  useEffect(() => {
    updateRepoRuntimeSurface(repoId, { conflictPath: path });
    return () => {
      updateRepoRuntimeSurface(repoId, { conflictPath: null });
    };
  }, [path, repoId]);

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
              t("conflict.stageFailedSaved", { message: result.stageError.message }),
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
        setNotice(result.notice ?? t("conflict.savedUnresolvedNotice"));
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
          t,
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
              t("conflict.stageFailedUpdated", { message: result.stageError.message }),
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
      const label =
        choice === "ours" ? t("conflict.oursShort") : t("conflict.theirsShort");
      const editedNote =
        editedCount > 0
          ? editedCount === 1
            ? t("conflict.modal.batchEditedOne")
            : t("conflict.modal.batchEditedMany", { count: editedCount })
          : "";
      setModal({
        kind: "batch",
        choice,
        message: t("conflict.modal.batchBody", { side: label, editedNote }),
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
      .then(() => setNotice(t("conflict.copiedResultNotice")))
      .catch((err) => setLastError(normalizeAppError(err)));
  }

  // Register conflict merge commands through the unified command registry so
  // custom shortcuts, Command Palette, and modal-layer isolation all apply consistently.
  useCommandHandlers(repoId, {
    "conflict.next": {
      getAvailability: () => {
        if (!doc || !model) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.loadingDoc") };
        }
        if (doc.blocks.length === 0) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.noBlocks") };
        }
        if (modal || busy !== null) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.finishDialogOrSave") };
        }
        return { enabled: true, reason: null };
      },
      execute: () => navigate(1),
    },
    "conflict.previous": {
      getAvailability: () => {
        if (!doc || !model) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.loadingDoc") };
        }
        if (doc.blocks.length === 0) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.noBlocks") };
        }
        if (modal || busy !== null) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.finishDialogOrSave") };
        }
        return { enabled: true, reason: null };
      },
      execute: () => navigate(-1),
    },
    "conflict.find": {
      getAvailability: () => {
        if (!doc || !controllerReady) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.editorNotReady") };
        }
        if (modal || busy !== null) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.closeDialogFirst") };
        }
        return { enabled: true, reason: null };
      },
      execute: () => controllerRef.current?.openSearch(),
    },
    "conflict.save": {
      getAvailability: () => {
        if (!doc || !controllerReady) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.editorNotReady") };
        }
        if (busy !== null || busyRef.current) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.saveInProgress") };
        }
        if (modal) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.closeDialogFirst") };
        }
        return { enabled: true, reason: null };
      },
      validateSnapshot: (snapshot) => {
        if (snapshot.conflictPath !== path) {
          return translateGlobal("conflict.cmd.staleSave");
        }
        return null;
      },
      execute: () => requestSave(),
    },
    "conflict.saveAndResolve": {
      getAvailability: () => {
        if (!doc || !model || !progress || !controllerReady) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.editorNotReady") };
        }
        if (busy !== null || busyRef.current) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.saveInProgress") };
        }
        if (modal) {
          return { enabled: false, reason: translateGlobal("conflict.cmd.closeDialogFirst") };
        }
        return { enabled: true, reason: null };
      },
      validateSnapshot: (snapshot) => {
        if (snapshot.conflictPath !== path) {
          return translateGlobal("conflict.cmd.staleResolve");
        }
        return null;
      },
      execute: () => requestSaveResolve(),
    },
  });

  // Escape requests closing the Conflict Editor only when no modal or CodeMirror search panel is open.
  const escapeActionsRef = useRef({
    requestClose,
    modalOpen: Boolean(modal),
  });
  escapeActionsRef.current = {
    requestClose,
    modalOpen: Boolean(modal),
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (escapeActionsRef.current.modalOpen || hasBlockingModalOrMenu()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(".cm-search")) return;
      escapeActionsRef.current.requestClose();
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
          title={t("conflict.modal.unresolvedTitle")}
          tone="warning"
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={modal.retry}
                className={dialogPrimaryButton}
              >
                {t("conflict.saveAndResolve")}
              </button>
            </>
          }
        >
          <p>{modal.message}</p>
          <p className="text-caption leading-5 text-warning-text">
            {t("conflict.modal.unresolvedNote")}
          </p>
        </ConflictDialog>
      )}
      {modal?.kind === "discard" && (
        <ConflictDialog
          title={t("conflict.modal.discardTitle")}
          tone="warning"
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                {t("conflict.modal.continueEditing")}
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
                {t("conflict.modal.discardButton")}
              </button>
            </>
          }
        >
          <p>{t("conflict.modal.discardBody")}</p>
          <p className="text-caption text-text-muted">
            {t("conflict.modal.discardHint")}
          </p>
        </ConflictDialog>
      )}
      {modal?.kind === "batch" && (
        <ConflictDialog
          title={t("conflict.modal.batchTitle", {
            side:
              modal.choice === "ours"
                ? t("conflict.oursShort")
                : t("conflict.theirsShort"),
          })}
          tone="warning"
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={modal.action}
                className={dialogPrimaryButton}
              >
                {t("conflict.modal.batchConfirm")}
              </button>
            </>
          }
        >
          <p>{modal.message}</p>
        </ConflictDialog>
      )}
      {modal?.kind === "reset" && (
        <ConflictDialog
          title={t("conflict.modal.resetTitle")}
          tone="warning"
          onCancel={() => setModal(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                className={dialogSecondaryButton}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={doResetToMerge}
                className={dialogPrimaryButton}
              >
                {t("conflict.resetToMerge")}
              </button>
            </>
          }
        >
          <p>{t("conflict.modal.resetBody")}</p>
          <p className="text-caption text-text-muted">
            {t("conflict.modal.resetHint")}
          </p>
          <button
            type="button"
            onClick={copyEditorText}
            className={`${dialogSecondaryButton} inline-flex items-center gap-1`}
          >
            <Copy className="h-3.5 w-3.5" />
            {t("conflict.staleCopyResult")}
          </button>
        </ConflictDialog>
      )}
      {modal?.kind === "whole-file" && (
        <ConflictDialog
          title={t("conflict.modal.wholeFileTitle", {
            side:
              modal.side === "ours"
                ? t("conflict.oursShort")
                : t("conflict.theirsShort"),
          })}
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
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={busy === "whole"}
                onClick={() => performWholeFile(modal.side)}
                className={dialogDangerButton}
              >
                {busy === "whole"
                  ? t("conflict.resolving")
                  : t("conflict.modal.wholeFileConfirm", {
                      side:
                        modal.side === "ours"
                          ? t("conflict.oursShort")
                          : t("conflict.theirsShort"),
                    })}
              </button>
            </>
          }
        >
          <p>
            {t("conflict.modal.wholeFileBody", {
              stage:
                modal.side === "ours"
                  ? t("conflict.modal.wholeFileStageOurs")
                  : t("conflict.modal.wholeFileStageTheirs"),
            })}
          </p>
          <p className="text-caption leading-5 text-danger-text">
            {t("conflict.modal.wholeFileWarning")}
          </p>
        </ConflictDialog>
      )}
    </>
  );

  if (!isDesktop) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-text-muted">
        {t("conflict.desktopOnly")}
      </div>
    );
  }

  if (!file && fileQuery.isLoading) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-bg text-xs text-text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-accent-icon" />
        <p>{t("conflict.loadingFile", { path })}</p>
        <button type="button" onClick={onClose} className={dialogSecondaryButton}>
          {t("conflict.backToConflicts")}
        </button>
      </div>
    );
  }

  if (!file && fileError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-bg p-6 text-xs text-text-secondary">
        <AlertCircle className="h-6 w-6 text-danger-icon" />
        <p className="max-w-lg text-center">{fileError.message}</p>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className={dialogSecondaryButton}>
            {t("conflict.backToConflicts")}
          </button>
          <button
            type="button"
            onClick={() => setLoadSeq((value) => value + 1)}
            className={dialogPrimaryButton}
          >
            {t("common.retry")}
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
      <div className="flex h-full flex-col bg-bg">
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
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-xs text-text-muted">
          <Loader2 className="h-5 w-5 animate-spin text-accent-icon" />
          <p>{t("conflict.computingMerge")}</p>
        </div>
      </div>
    );
  }

  if (!doc && docError) {
    return (
      <div className="flex h-full flex-col bg-bg">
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
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-xs text-text-secondary">
          <AlertCircle className="h-6 w-6 text-danger-icon" />
          <p className="max-w-lg text-center">{docError.message}</p>
          <div className="flex gap-2">
            <button type="button" onClick={requestClose} className={dialogSecondaryButton}>
              {t("conflict.backToConflicts")}
            </button>
            <button
              type="button"
              onClick={() => setLoadSeq((value) => value + 1)}
              className={dialogPrimaryButton}
            >
              {t("common.retry")}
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
  const baseTitle = t("conflict.baseStage");
  const baseDescription = t("conflict.baseDescFull");
  const eolLabel = describeEol(doc.eol.style, t);

  return (
    <div
      data-tine-context="conflict-editor"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-bg"
    >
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
        <div className="flex shrink-0 items-start gap-2 border-b border-warning-border bg-warning-soft px-3 py-1.5 text-caption text-warning-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
          <span className="min-w-0 flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 rounded px-1 text-warning-text hover:bg-hover"
          >
            {t("common.dismiss")}
          </button>
        </div>
      )}

      {doc.notices.length > 0 && (
        <div className="flex shrink-0 flex-col gap-0.5 border-b border-border bg-surface-subtle px-3 py-1.5 text-micro text-text-muted">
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
              acceptLabel={t("conflict.acceptOurs")}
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
              className="w-1.5 shrink-0 cursor-col-resize bg-border transition hover:bg-accent-border"
              title={t("conflict.resizePanesTooltip")}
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
              acceptLabel={t("conflict.acceptTheirs")}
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
          className="h-1.5 shrink-0 cursor-row-resize bg-border transition hover:bg-accent-border"
          title={t("conflict.resizeResultTooltip")}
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

          <footer className="hidden [@media(min-height:760px)]:flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-panel px-3 py-2 text-caption">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-text-muted">
              {progress.manualMapping ? (
                <span className="inline-flex flex-wrap items-center gap-1.5 text-warning-text">
                  <AlertTriangle className="h-3.5 w-3.5 text-warning-icon" />
                  {t("conflict.footer.manualWarning")}
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={requestResetToMerge}
                    className="rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro text-warning-text hover:bg-hover disabled:opacity-40"
                  >
                    {t("conflict.resetToMerge")}
                  </button>
                </span>
              ) : (
                <>
                  <span
                    className={`inline-flex items-center gap-1.5 ${
                      progress.remaining === 0
                        ? "text-success-text"
                        : "text-danger-text"
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        progress.remaining === 0
                          ? "bg-success-solid"
                          : "bg-danger-solid"
                      }`}
                    />
                    {progress.remaining === 0
                      ? t("conflict.allBlocksResolved")
                      : progress.remaining === 1
                        ? t("conflict.footer.remainingOne")
                        : t("conflict.footer.remainingMany", {
                            count: progress.remaining,
                          })}
                  </span>
                  <span className="text-text-faint">
                    ·{" "}
                    {t("conflict.progressResolved", {
                      resolved: progress.resolved,
                      total: progress.total,
                    })}
                  </span>
                  {progress.assumedResolved > 0 && (
                    <span className="text-text-faint">
                      ·{" "}
                      {t("conflict.footer.assumedResolved", {
                        count: progress.assumedResolved,
                      })}
                    </span>
                  )}
                </>
              )}
              {doc.file.worktree.size !== null && (
                <span className="hidden text-text-faint lg:inline">
                  ·{" "}
                  {t("conflict.footer.worktreeMeta", {
                    size: formatBytes(doc.file.worktree.size),
                    kind: doc.file.snapshot.worktreeKind,
                    eol: eolLabel,
                  })}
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
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={busy !== null || !controllerReady}
                onClick={requestSave}
                className={dialogSecondaryButton}
                title={formatWithShortcut(
                  t("conflict.footer.saveTooltip"),
                  saveShortcut,
                )}
              >
                {t("common.save")}
              </button>
              <button
                type="button"
                disabled={busy !== null || !controllerReady}
                onClick={requestSaveResolve}
                className={dialogPrimaryButton}
                title={formatWithShortcut(
                  t("conflict.footer.saveResolveTooltip"),
                  saveResolveShortcut,
                )}
              >
                {t("conflict.saveAndResolve")}
              </button>
            </div>
          </footer>
        </div>
      </div>

      {dialogs}
    </div>
  );
}
