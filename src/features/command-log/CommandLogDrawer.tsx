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
    <div className="flex h-56 shrink-0 flex-col border-t border-slate-800 bg-slate-950">
      <div className="flex items-center gap-3 border-b border-slate-800 px-3 py-1.5 text-xs">
        <Terminal size={14} className="text-emerald-400" />
        <span>
          Git Command Log{" "}
          <span className="text-slate-500">
            ({items.length}/{logs.length})
          </span>
        </span>
        <input
          type="search"
          aria-label="Filter commands"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter command, path, error…"
          className="ml-auto w-60 rounded border border-slate-800 bg-slate-900 px-2 py-1 outline-none focus:border-emerald-600"
        />
        <label className="flex items-center gap-1.5 text-slate-300">
          <input
            type="checkbox"
            checked={failed}
            onChange={(e) => setFailed(e.target.checked)}
            className="accent-emerald-400"
          />
          Failed only
        </label>
        <button
          type="button"
          onClick={() => void clear()}
          className="flex items-center gap-1 rounded p-1 text-slate-400 hover:bg-slate-800"
        >
          <Trash2 size={13} />
          Clear
        </button>
        <button
          type="button"
          onClick={toggle}
          aria-label="Close command log"
          className="rounded p-1 text-slate-400 hover:bg-slate-800"
        >
          <X size={15} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto font-mono text-[11px]">
        {items.length === 0 ? (
          <div className="grid h-full place-content-center text-slate-500">
            {logs.length ? "No matching commands" : "No commands recorded"}
          </div>
        ) : (
          <ul className="divide-y divide-slate-900">
            {items.map((entry) => (
              <li key={entry.id} className="px-3 py-1.5 hover:bg-slate-900/60">
                <div className="flex items-center gap-2">
                  {entry.succeeded ? (
                    <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />
                  ) : (
                    <XCircle size={14} className="shrink-0 text-rose-400" />
                  )}
                  <span className="shrink-0 text-slate-500">
                    {new Date(entry.timestampMs).toLocaleTimeString()}
                  </span>
                  <span className="max-w-36 truncate text-slate-400" title={entry.repoPath ?? ""}>
                    {entry.repoPath?.split(/[\\/]/).pop()}
                  </span>
                  <span className="min-w-0 flex-1 truncate" title={entry.command}>
                    {entry.command}
                  </span>
                  <span className="text-slate-400">exit {entry.exitCode ?? "—"}</span>
                  <span className="w-16 text-right text-slate-500">{entry.durationMs}ms</span>
                  <button
                    title="Copy command and stderr"
                    aria-label="Copy command and stderr"
                    onClick={() => void copy(entry)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-700"
                  >
                    {copied === entry.id ? (
                      <Check size={13} className="text-emerald-400" />
                    ) : (
                      <Copy size={13} />
                    )}
                  </button>
                </div>
                {entry.stderrPreview && (
                  <pre
                    className={`mt-1 overflow-x-auto rounded bg-slate-900/90 p-1.5 text-[10px] ${entry.succeeded ? "text-slate-400" : "text-rose-300"}`}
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
