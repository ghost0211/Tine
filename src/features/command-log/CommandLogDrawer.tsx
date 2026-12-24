import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle2, Copy, Terminal, Trash2, X, XCircle } from "lucide-react";
import { useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { CommandLogEntry } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

export function CommandLogDrawer() {
  const open = useUiStore((s) => s.commandLogOpen);
  const toggle = useUiStore((s) => s.toggleCommandLog);
  const setError = useUiStore((s) => s.setLastError);
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState("");
  const [copied, setCopied] = useState<number | null>(null);
  const { data: logs = [] } = useQuery({
    queryKey: ["commandLog"],
    queryFn: ipc.getCommandLog,
    enabled: open && ipc.isDesktop(),
    refetchInterval: open ? 2000 : false,
  });
  if (!open) return null;
  const search = filter.trim().toLowerCase();
  const items = logs.filter(
    (l) =>
      (!failed || !l.succeeded) &&
      [l.command, l.repoPath, l.stderrPreview].some((text) => text?.toLowerCase().includes(search)),
  );
  async function copy(entry: CommandLogEntry) {
    try {
      const stderr = await ipc.getLogStderr(entry.id);
      if (stderr === null) throw Error("This entry has expired.");
      await ipc.copyText(
        [entry.repoPath, entry.command, "Exit code " + (entry.exitCode ?? "—"), stderr]
          .filter(Boolean)
          .join("\n"),
      );
      setCopied(entry.id);
      window.setTimeout(() => setCopied((prev) => (prev === entry.id ? null : prev)), 1600);
    } catch (err) {
      setError(normalizeAppError(err));
    }
  }
  async function clear() {
    try {
      await ipc.clearCommandLog();
      await queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } catch (err) {
      setError(normalizeAppError(err));
    }
  }
  return (
    <div className="flex h-56 shrink-0 flex-col border-t border-border bg-chrome">
      <div className="flex items-center gap-3 border-b border-border px-3 py-1.5 text-xs">
        <Terminal size={14} className="text-accent-icon" />
        <span className="font-medium text-text-strong">
          Git Command Log{" "}
          <span className="font-normal text-text-faint">
            ({items.length}/{logs.length})
          </span>
        </span>
        <input
          type="search"
          aria-label="Filter commands"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter command, path, error…"
          className="ml-auto w-60 rounded border border-input-border bg-input-bg px-2 py-1 text-text placeholder:text-text-faint outline-none focus:border-focus-ring"
        />
        <label className="flex items-center gap-1.5 text-text-secondary">
          <input
            type="checkbox"
            checked={failed}
            onChange={(e) => setFailed(e.target.checked)}
            className="accent-accent"
          />
          Failed only
        </label>
        <button
          type="button"
          onClick={() => void clear()}
          className="flex items-center gap-1 rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
        >
          <Trash2 size={13} />
          Clear
        </button>
        <button
          type="button"
          onClick={toggle}
          aria-label="Close command log"
          className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
        >
          <X size={15} />
        </button>
      </div>
      <div
        style={{ fontSize: "max(10px, calc(var(--tine-code-font-size) - 1px))" }}
        className="min-h-0 flex-1 overflow-auto bg-bg font-mono"
      >
        {items.length === 0 ? (
          <div className="grid h-full place-content-center text-text-faint">
            {logs.length ? "No matching commands" : "No commands recorded"}
          </div>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {items.map((entry) => (
              <li key={entry.id} className="px-3 py-1.5 hover:bg-hover">
                <div className="flex items-center gap-2">
                  {entry.succeeded ? (
                    <CheckCircle2 size={14} className="shrink-0 text-success-icon" />
                  ) : (
                    <XCircle size={14} className="shrink-0 text-danger-icon" />
                  )}
                  <span className="shrink-0 text-text-faint">
                    {new Date(entry.timestampMs).toLocaleTimeString()}
                  </span>
                  <span className="max-w-36 truncate text-text-muted" title={entry.repoPath ?? ""}>
                    {entry.repoPath?.split(/[\\/]/).pop()}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-text" title={entry.command}>
                    {entry.command}
                  </span>
                  <span className="text-text-muted">exit {entry.exitCode ?? "—"}</span>
                  <span className="w-16 text-right text-text-faint">{entry.durationMs}ms</span>
                  <button
                    title="Copy command and stderr"
                    aria-label="Copy command and stderr"
                    onClick={() => void copy(entry)}
                    className="rounded p-1 text-text-muted hover:bg-active hover:text-text-strong"
                  >
                    {copied === entry.id ? (
                      <Check size={13} className="text-success-icon" />
                    ) : (
                      <Copy size={13} />
                    )}
                  </button>
                </div>
                {entry.stderrPreview && (
                  <pre
                    className={`mt-1 overflow-x-auto rounded border border-border-subtle bg-surface-subtle p-1.5 text-micro ${entry.succeeded ? "text-text-muted" : "text-danger-text"}`}
                  >
                    {entry.stderrPreview}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
