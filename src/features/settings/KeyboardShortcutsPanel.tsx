import {
  AlertCircle,
  AlertTriangle,
  Check,
  Eraser,
  Keyboard,
  Pencil,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  acquireShortcutRecorderLock,
  trapCommandDialogTab,
  findConflictsForCandidate,
  formatContextList,
  validateShortcutForCommand,
  type ShortcutValidationResult,
} from "@/commands/commandContext";
import {
  COMMAND_CATEGORY_META,
  COMMAND_DEFINITION_MAP,
  COMMAND_DEFINITIONS,
} from "@/commands/commandDefinitions";
import type { CommandDefinition, CommandId } from "@/commands/commandTypes";
import {
  isMacShortcutPlatform,
  MODIFIER_KEY_NAMES,
  serializeShortcut,
} from "@/lib/shortcutModel";
import {
  formatShortcut,
  isAltGraphEvent,
  isImeEvent,
  shortcutFromKeyboardEvent,
} from "@/lib/shortcutParser";
import { useSettingsStore } from "@/stores/settingsStore";
import {
  filterShortcutRows,
  type ShortcutFilterMode,
} from "./keyboardShortcutsModel";

interface CapturedChordState {
  canonical: string;
  formatted: string;
  validation: ShortcutValidationResult;
  conflicts: CommandDefinition[];
}

interface PendingResetConflict {
  command: CommandDefinition;
  defaultFormatted: string;
  conflicts: CommandDefinition[];
}

interface ShortcutRecorderModalProps {
  command: CommandDefinition;
  currentShortcut: string | null;
  effectiveShortcuts: Readonly<Record<CommandId, string | null>>;
  mac: boolean;
  onSave: (canonical: string, unbindIds: CommandId[]) => void;
  onClear: () => void;
  onReset: () => void;
  onCancel: () => void;
}

function formatHeldModifiers(
  event: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
  mac: boolean,
): string | null {
  if (mac) {
    const label =
      (event.ctrlKey ? "⌃" : "") +
      (event.altKey ? "⌥" : "") +
      (event.shiftKey ? "⇧" : "") +
      (event.metaKey ? "⌘" : "");
    return label ? `${label}…` : null;
  }
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Meta");
  return parts.length > 0 ? `${parts.join("+")}+…` : null;
}

function ShortcutRecorderModal({
  command,
  currentShortcut,
  effectiveShortcuts,
  mac,
  onSave,
  onClear,
  onReset,
  onCancel,
}: ShortcutRecorderModalProps) {
  const [listening, setListening] = useState(true);
  const [heldPreview, setHeldPreview] = useState<string | null>(null);
  const [modifierOnlyHint, setModifierOnlyHint] = useState(false);
  const [captured, setCaptured] = useState<CapturedChordState | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const saveButtonRef = useRef<HTMLButtonElement | null>(null);

  const currentFormatted = formatShortcut(currentShortcut, mac);
  const defaultFormatted = formatShortcut(command.defaultShortcut, mac);
  const isCustomized = currentShortcut !== command.defaultShortcut;

  // Hold the global Layer-2 recorder lock for the entire lifetime of this modal
  // so no app or repository shortcuts can fire behind it.
  useEffect(() => acquireShortcutRecorderLock(), []);

  useEffect(() => {
    modalRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeEvent(event) || isAltGraphEvent(event)) return;

      // Escape always cancels recording cleanly without closing SettingsDialog.
      if (
        event.key === "Escape" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onCancel();
        return;
      }

      if (!listening) {
        trapCommandDialogTab(event, modalRef.current);
        // While reviewing a captured chord, still block app shortcuts like Ctrl+W / F5.
        if (
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.key === "F5" ||
          event.key === "F7"
        ) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
        }
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      if (event.repeat) return;

      if (MODIFIER_KEY_NAMES.has(event.key)) {
        setHeldPreview(formatHeldModifiers(event, mac));
        setModifierOnlyHint(true);
        return;
      }

      setHeldPreview(null);
      setModifierOnlyHint(false);

      const parsed = shortcutFromKeyboardEvent(event, mac);
      if (!parsed) {
        setCaptured({
          canonical: "",
          formatted: event.key || "Unsupported key",
          validation: {
            status: "error",
            message: "This key is not supported as a shortcut.",
          },
          conflicts: [],
        });
        return;
      }

      const canonical = serializeShortcut(parsed);
      const formatted = formatShortcut(canonical, mac) ?? canonical;
      const validation = validateShortcutForCommand(canonical, command, mac);
      const conflicts =
        validation.status === "error"
          ? []
          : findConflictsForCandidate(
              command,
              canonical,
              COMMAND_DEFINITIONS,
              effectiveShortcuts,
              mac,
            );

      setCaptured({ canonical, formatted, validation, conflicts });
      setListening(false);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (!listening) return;
      setHeldPreview(formatHeldModifiers(event, mac));
    };

    const onBlur = () => {
      // Clear any held modifier state if the window loses focus during recording.
      setHeldPreview(null);
      setModifierOnlyHint(false);
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [command, effectiveShortcuts, listening, mac, onCancel]);

  useEffect(() => {
    if (!listening && captured && captured.validation.status !== "error") {
      saveButtonRef.current?.focus();
    }
  }, [captured, listening]);

  const canSaveCaptured =
    Boolean(captured) &&
    Boolean(captured?.canonical) &&
    captured?.validation.status !== "error";

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-overlay p-4"
      role="presentation"
      data-tine-modal="true"
      data-tine-shortcut-recorder="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-recorder-title"
        className="w-full max-w-lg rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl outline-none"
      >
        <header className="flex items-start justify-between gap-3 border-b border-border bg-chrome px-4 py-3">
          <div className="min-w-0">
            <h3
              id="shortcut-recorder-title"
              className="flex items-center gap-2 text-sm font-semibold text-text-strong"
            >
              <Keyboard className="h-4 w-4 shrink-0 text-accent-icon" />
              <span className="truncate">Edit Shortcut · {command.title}</span>
            </h3>
            <p className="mt-0.5 truncate text-caption text-text-muted">
              {COMMAND_CATEGORY_META[command.category].label} · Context:{" "}
              {formatContextList(command.contexts)}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel shortcut recording"
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-text-muted">
            <span>
              Current:{" "}
              {currentFormatted ? (
                <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-text-strong">
                  {currentFormatted}
                </kbd>
              ) : (
                <span className="italic">Unbound</span>
              )}
            </span>
            <span>
              Default:{" "}
              {defaultFormatted ? (
                <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-text-secondary">
                  {defaultFormatted}
                </kbd>
              ) : (
                <span className="italic">Unbound</span>
              )}
            </span>
          </div>

          {/* Live capture well */}
          <div
            data-testid="shortcut-recorder-well"
            className={`flex min-h-[84px] flex-col items-center justify-center rounded-lg border-2 px-4 py-3 text-center transition ${
              listening
                ? "border-accent bg-accent-soft/40"
                : captured?.validation.status === "error"
                  ? "border-danger-border bg-danger-soft"
                  : captured && captured.conflicts.length > 0
                    ? "border-warning-border bg-warning-soft"
                    : "border-border-strong bg-surface"
            }`}
          >
            {listening ? (
              <>
                <div className="font-mono text-base font-semibold text-text-strong">
                  {heldPreview ?? "Press desired key combination…"}
                </div>
                <p className="mt-1 text-caption text-text-muted">
                  {modifierOnlyHint
                    ? "Modifier-only keys cannot be saved. Press a non-modifier key to complete."
                    : "Application shortcuts are paused while recording. Press Esc to cancel."}
                </p>
              </>
            ) : captured ? (
              <>
                <kbd className="rounded-md border border-border-strong bg-panel px-3 py-1 font-mono text-base font-semibold text-text-strong shadow-xs">
                  {captured.formatted}
                </kbd>
                <p className="mt-1.5 text-micro font-mono text-text-faint">
                  {captured.canonical || "Invalid binding"}
                </p>
              </>
            ) : null}
          </div>

          {/* Validation error or caution */}
          {captured && captured.validation.status === "error" && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
              <span>{captured.validation.message}</span>
            </div>
          )}

          {captured && captured.validation.status === "warning" && (
            <div className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
              <span>{captured.validation.message}</span>
            </div>
          )}

          {/* Conflict panel */}
          {captured && captured.conflicts.length > 0 && (
            <div
              role="alert"
              data-testid="shortcut-conflict-warning"
              className="space-y-1.5 rounded-md border border-warning-border bg-warning-soft px-3 py-2.5 text-caption text-warning-text"
            >
              <div className="flex items-start gap-2 font-semibold">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                <span>
                  Conflicts with {captured.conflicts.length} existing{" "}
                  {captured.conflicts.length === 1 ? "command" : "commands"}
                </span>
              </div>
              <p className="text-micro opacity-90">
                Replacing this shortcut will unbind the following conflicting{" "}
                {captured.conflicts.length === 1 ? "command" : "commands"}:
              </p>
              <ul className="space-y-1 rounded border border-warning-border/60 bg-panel/70 p-2 text-text">
                {captured.conflicts.map((conflict) => (
                  <li
                    key={conflict.id}
                    className="flex items-center justify-between gap-2 text-caption"
                  >
                    <span className="min-w-0 truncate font-medium text-text-strong">
                      {conflict.title}
                    </span>
                    <span className="shrink-0 text-micro text-text-muted">
                      {formatContextList(conflict.contexts)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-chrome px-4 py-2.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClear}
              disabled={currentShortcut === null}
              title="Unbind this command"
              className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Eraser className="h-3.5 w-3.5" />
              Clear Binding
            </button>
            {isCustomized && (
              <button
                type="button"
                onClick={onReset}
                title="Restore default shortcut"
                className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Default
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {!listening && (
              <button
                type="button"
                onClick={() => {
                  setCaptured(null);
                  setHeldPreview(null);
                  setModifierOnlyHint(false);
                  setListening(true);
                  modalRef.current?.focus();
                }}
                className="rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary hover:bg-control-hover hover:text-text-strong"
              >
                Record Again
              </button>
            )}
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary hover:bg-control-hover hover:text-text-strong"
            >
              Cancel
            </button>
            {canSaveCaptured && captured && (
              <button
                ref={saveButtonRef}
                type="button"
                data-testid="shortcut-recorder-save"
                onClick={() =>
                  onSave(
                    captured.canonical,
                    captured.conflicts.map((item) => item.id),
                  )
                }
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-caption font-semibold transition ${
                  captured.conflicts.length > 0
                    ? "bg-warning-solid text-warning-fg hover:opacity-90"
                    : "bg-accent text-accent-fg hover:bg-accent-hover"
                }`}
              >
                <Check className="h-3.5 w-3.5" />
                {captured.conflicts.length > 0
                  ? "Replace & Unbind"
                  : "Save Shortcut"}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

interface KeyboardShortcutsPanelProps {
  disabled: boolean;
}

const FILTER_OPTIONS: readonly { id: ShortcutFilterMode; label: string }[] = [
  { id: "all", label: "All" },
  { id: "customized", label: "Customized" },
  { id: "unbound", label: "Unbound" },
  { id: "conflicts", label: "Conflicts" },
];

export function KeyboardShortcutsPanel({ disabled }: KeyboardShortcutsPanelProps) {
  const effectiveShortcuts = useSettingsStore((s) => s.effectiveShortcuts);
  const setCommandShortcut = useSettingsStore((s) => s.setCommandShortcut);
  const clearCommandShortcut = useSettingsStore((s) => s.clearCommandShortcut);
  const resetCommandShortcut = useSettingsStore((s) => s.resetCommandShortcut);

  const mac = useMemo(() => isMacShortcutPlatform(), []);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ShortcutFilterMode>("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [recordingCommand, setRecordingCommand] =
    useState<CommandDefinition | null>(null);
  const [pendingResetConflict, setPendingResetConflict] =
    useState<PendingResetConflict | null>(null);

  const editButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const listRef = useRef<HTMLDivElement | null>(null);
  const returnFocusCommandRef = useRef<CommandId | null>(null);

  const filtered = useMemo(
    () =>
      filterShortcutRows(
        COMMAND_DEFINITIONS,
        effectiveShortcuts,
        query,
        filter,
        mac,
      ),
    [effectiveShortcuts, filter, mac, query],
  );

  useEffect(() => {
    setSelectedIndex((current) => {
      if (filtered.rows.length === 0) return 0;
      return Math.min(current, filtered.rows.length - 1);
    });
  }, [filtered.rows.length]);

  const restoreEditFocus = useCallback((commandId: CommandId | null) => {
    if (!commandId) return;
    window.requestAnimationFrame(() => {
      const btn = editButtonRefs.current[commandId];
      if (btn?.isConnected && !document.querySelector("[data-shortcut-reset-confirm]")) btn.focus();
    });
  }, []);

  const beginRecording = (command: CommandDefinition) => {
    if (disabled) return;
    returnFocusCommandRef.current = command.id;
    setRecordingCommand(command);
  };

  const closeRecorder = useCallback(() => {
    const targetId = returnFocusCommandRef.current;
    setRecordingCommand(null);
    restoreEditFocus(targetId);
  }, [restoreEditFocus]);

  const requestResetSingle = (command: CommandDefinition) => {
    if (disabled) return;
    const conflicts = findConflictsForCandidate(
      command,
      command.defaultShortcut,
      COMMAND_DEFINITIONS,
      effectiveShortcuts,
      mac,
    );
    if (conflicts.length > 0 && command.defaultShortcut) {
      returnFocusCommandRef.current = command.id;
      setPendingResetConflict({
        command,
        defaultFormatted:
          formatShortcut(command.defaultShortcut, mac) ??
          command.defaultShortcut,
        conflicts,
      });
      return;
    }
    resetCommandShortcut(command.id);
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (filtered.rows.length === 0 || event.target !== event.currentTarget) return;
    let next = -1;
    if (event.key === "ArrowDown") {
      next = Math.min(filtered.rows.length - 1, selectedIndex + 1);
    } else if (event.key === "ArrowUp") {
      next = Math.max(0, selectedIndex - 1);
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = filtered.rows.length - 1;
    } else if (event.key === "Enter" && !disabled) {
      const target = filtered.rows[selectedIndex];
      if (target) {
        event.preventDefault();
        beginRecording(target.definition);
      }
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    setSelectedIndex(next);
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-shortcut-row-index="${next}"]`,
    );
    node?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="shrink-0">
        <h3 className="text-sm font-semibold text-text-strong">
          Keyboard Shortcuts
        </h3>
        <p className="mt-0.5 text-caption text-text-muted">
          Customize in-window keyboard shortcuts for Tine. Shortcuts adapt to active views, modals, and text inputs.
        </p>
      </div>

      {filtered.totalConflicts > 0 && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
            <span>
              {filtered.totalConflicts} commands currently have conflicting
              shortcuts on this platform.
            </span>
          </span>
          {filter !== "conflicts" && (
            <button
              type="button"
              onClick={() => setFilter("conflicts")}
              className="rounded border border-warning-border bg-surface px-2 py-0.5 text-micro font-medium text-text hover:bg-control-hover"
            >
              Show Conflicts
            </button>
          )}
        </div>
      )}

      {/* Search & filter controls */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-text-faint" />
          <input
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Search commands or shortcuts…"
            aria-label="Search keyboard shortcuts"
            data-testid="shortcuts-search-input"
            className="w-full rounded-md border border-input-border bg-input-bg py-1.5 pr-7 pl-8 text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear shortcut search"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-text-faint hover:text-text-strong"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div
          role="group"
          aria-label="Filter keyboard shortcuts"
          className="inline-flex flex-wrap items-center gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
        >
          {FILTER_OPTIONS.map((option) => {
            const active = filter === option.id;
            const count = filtered.counts[option.id];
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                data-shortcut-filter={option.id}
                onClick={() => {
                  setFilter(option.id);
                  setSelectedIndex(0);
                }}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-caption transition ${
                  active
                    ? "bg-segment-active font-medium text-text-strong shadow-xs"
                    : "text-text-muted hover:text-text-strong"
                }`}
              >
                <span>{option.label}</span>
                <span
                  className={`font-mono text-micro ${
                    option.id === "conflicts" && count > 0
                      ? "text-warning-text"
                      : "text-text-faint"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable command table */}
      <div
        ref={listRef}
        tabIndex={0}
        onKeyDown={handleListKeyDown}
        aria-label="Keyboard shortcuts list"
        className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-surface outline-none focus-visible:ring-1 focus-visible:ring-focus-ring"
      >
        <div className="sticky top-0 z-10 grid grid-cols-[minmax(0,1.65fr)_minmax(108px,0.75fr)_116px] items-center gap-2 border-b border-border bg-chrome px-3 py-1.5 text-micro font-semibold tracking-wide text-text-muted uppercase lg:grid-cols-[minmax(0,1.65fr)_minmax(108px,0.75fr)_minmax(100px,0.75fr)_116px]">
          <span>Command</span>
          <span>Shortcut</span>
          <span className="hidden lg:inline">Context</span>
          <span className="text-right">Actions</span>
        </div>

        {filtered.rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center text-text-faint">
            <Keyboard className="h-7 w-7 text-text-disabled" />
            <p className="font-medium text-text-secondary">
              No matching commands
            </p>
            <p className="text-caption">
              Try a different keyword or switch back to the All filter.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {filtered.rows.map((row, index) => {
              const selected = index === selectedIndex;
              const conflictTitles = row.conflictingIds
                .map((id) => COMMAND_DEFINITION_MAP.get(id)?.title ?? id)
                .join(", ");
              return (
                <li
                  key={row.definition.id}
                  data-command-id={row.definition.id}
                  data-shortcut-row-index={index}
                  onClick={() => setSelectedIndex(index)}
                  className={`grid grid-cols-[minmax(0,1.65fr)_minmax(108px,0.75fr)_116px] items-center gap-2 px-3 py-2 transition lg:grid-cols-[minmax(0,1.65fr)_minmax(108px,0.75fr)_minmax(100px,0.75fr)_116px] ${
                    selected ? "bg-selected/70" : "hover:bg-hover"
                  }`}
                >
                  {/* Command name & metadata */}
                  <div className="min-w-0">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium text-text-strong">
                        {row.definition.title}
                      </span>
                      <span className="shrink-0 rounded border border-border bg-surface-subtle px-1 py-0.2 text-micro text-text-faint">
                        {row.categoryLabel}
                      </span>
                      {row.isCustomized && (
                        <span className="shrink-0 rounded border border-accent-border bg-accent-soft px-1 py-0.2 text-micro font-medium text-accent-text">
                          Custom
                        </span>
                      )}
                    </div>
                    <p
                      className="mt-0.5 truncate text-micro text-text-muted"
                      title={`${row.definition.description} (${row.definition.id})`}
                    >
                      {row.definition.description}
                    </p>
                  </div>

                  {/* Current binding */}
                  <div className="flex min-w-0 items-center gap-1.5">
                    {row.formattedShortcut ? (
                      <kbd
                        data-testid={`shortcut-badge-${row.definition.id}`}
                        className={`truncate rounded border px-1.5 py-0.5 font-mono text-caption ${
                          row.conflictingIds.length > 0
                            ? "border-warning-border bg-warning-soft font-semibold text-warning-text"
                            : "border-border-strong bg-panel text-text-strong"
                        }`}
                        title={
                          row.conflictingIds.length > 0
                            ? `Conflicts with: ${conflictTitles}`
                            : (row.effectiveShortcut ?? undefined)
                        }
                      >
                        {row.formattedShortcut}
                      </kbd>
                    ) : (
                      <span
                        data-testid={`shortcut-badge-${row.definition.id}`}
                        className="text-micro text-text-faint italic"
                      >
                        Unbound
                      </span>
                    )}
                    {row.conflictingIds.length > 0 && (
                      <span
                        title={`Conflicts with: ${conflictTitles}`}
                        aria-label={`Conflicts with ${conflictTitles}`}
                        className="shrink-0 text-warning-icon"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                      </span>
                    )}
                  </div>

                  {/* Context */}
                  <div
                    className="hidden min-w-0 truncate text-micro text-text-muted lg:block"
                    title={row.contextLabel}
                  >
                    {row.contextLabel}
                  </div>

                  {/* Row actions */}
                  <div className="flex shrink-0 items-center justify-end gap-1">
                    <button
                      ref={(node) => {
                        editButtonRefs.current[row.definition.id] = node;
                      }}
                      type="button"
                      disabled={disabled}
                      data-edit-shortcut={row.definition.id}
                      onClick={(event) => {
                        event.stopPropagation();
                        beginRecording(row.definition);
                      }}
                      title={`Record shortcut for ${row.definition.title}`}
                      aria-label={`Edit shortcut for ${row.definition.title}`}
                      className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-1 text-micro font-medium text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Pencil className="h-3 w-3" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled || row.isUnbound}
                      onClick={(event) => {
                        event.stopPropagation();
                        clearCommandShortcut(row.definition.id);
                      }}
                      title="Unbind shortcut"
                      aria-label={`Clear shortcut for ${row.definition.title}`}
                      className="rounded border border-transparent p-1 text-text-muted hover:border-border hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <Eraser className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || !row.isCustomized}
                      onClick={(event) => {
                        event.stopPropagation();
                        requestResetSingle(row.definition);
                      }}
                      title={
                        row.formattedDefault
                          ? `Reset to default (${row.formattedDefault})`
                          : "Reset to default (Unbound)"
                      }
                      aria-label={`Reset shortcut for ${row.definition.title}`}
                      className="rounded border border-transparent p-1 text-text-muted hover:border-border hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Shortcut recorder overlay */}
      {recordingCommand && (
        <ShortcutRecorderModal
          command={recordingCommand}
          currentShortcut={effectiveShortcuts[recordingCommand.id] ?? null}
          effectiveShortcuts={effectiveShortcuts}
          mac={mac}
          onSave={(canonical, unbindIds) => {
            setCommandShortcut(recordingCommand.id, canonical, {
              unbindCommandIds: unbindIds,
            });
            closeRecorder();
          }}
          onClear={() => {
            clearCommandShortcut(recordingCommand.id);
            closeRecorder();
          }}
          onReset={() => {
            const cmd = recordingCommand;
            closeRecorder();
            requestResetSingle(cmd);
          }}
          onCancel={closeRecorder}
        />
      )}

      {/* Single-command restore conflict confirmation */}
      {pendingResetConflict && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-overlay p-4"
          role="presentation"
          data-tine-modal="true"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setPendingResetConflict(null);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            data-shortcut-reset-confirm=""
            onKeyDown={(event) => {
              if (event.key !== "Escape" || isImeEvent(event.nativeEvent)) return;
              event.preventDefault();
              event.stopPropagation();
              setPendingResetConflict(null);
              restoreEditFocus(returnFocusCommandRef.current);
            }}
            aria-label="Resolve shortcut conflict on reset"
            className="w-full max-w-md rounded-xl border border-warning-border bg-panel text-xs text-text shadow-2xl"
          >
            <header className="flex items-center gap-2 border-b border-border bg-chrome px-4 py-3 text-sm font-semibold text-text-strong">
              <AlertTriangle className="h-4 w-4 text-warning-icon" />
              <span>Restore default shortcut?</span>
            </header>
            <div className="space-y-2.5 p-4 text-text-secondary">
              <p>
                Restoring{" "}
                <strong className="text-text-strong">
                  {pendingResetConflict.command.title}
                </strong>{" "}
                to{" "}
                <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-text-strong">
                  {pendingResetConflict.defaultFormatted}
                </kbd>{" "}
                conflicts with:
              </p>
              <ul className="space-y-1 rounded border border-warning-border bg-warning-soft p-2 text-caption text-warning-text">
                {pendingResetConflict.conflicts.map((conflict) => (
                  <li key={conflict.id} className="font-medium">
                    {conflict.title} ({formatContextList(conflict.contexts)})
                  </li>
                ))}
              </ul>
              <p className="text-caption text-text-muted">
                Confirming will restore the default shortcut and unbind the
                conflicting{" "}
                {pendingResetConflict.conflicts.length === 1
                  ? "command"
                  : "commands"}
                .
              </p>
            </div>
            <footer className="flex justify-end gap-2 border-t border-border bg-chrome px-4 py-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => {
                  const target = returnFocusCommandRef.current;
                  setPendingResetConflict(null);
                  restoreEditFocus(target);
                }}
                className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-caption font-medium text-text-secondary hover:bg-control-hover"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingResetConflict;
                  setPendingResetConflict(null);
                  resetCommandShortcut(target.command.id, {
                    unbindCommandIds: target.conflicts.map((c) => c.id),
                  });
                  restoreEditFocus(target.command.id);
                }}
                className="rounded-md bg-warning-solid px-3 py-1.5 text-caption font-semibold text-warning-fg hover:opacity-90"
              >
                Restore &amp; Unbind Conflicting
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
