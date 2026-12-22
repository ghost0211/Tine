import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Terminal, Trash2, X, XCircle } from "lucide-react";
import { ipc } from "@/lib/ipc";
import { useUiStore } from "@/stores/uiStore";

export function CommandLogDrawer() {
  const open = useUiStore((s) => s.commandLogOpen);
  const toggle = useUiStore((s) => s.toggleCommandLog);
  const queryClient = useQueryClient();

  const { data: logs = [] } = useQuery({
    queryKey: ["commandLog"],
    queryFn: ipc.getCommandLog,
    enabled: open && ipc.isDesktop(),
    refetchInterval: open ? 2000 : false,
  });

  if (!open) return null;

  const handleClear = async () => {
    await ipc.clearCommandLog();
    void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
  };

  return (
    <div className="flex h-52 shrink-0 flex-col border-t border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2 font-medium text-slate-300">
          <Terminal className="h-3.5 w-3.5 text-emerald-400" />
          <span>Git Command Log</span>
          <span className="text-slate-500">({logs.length})</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleClear()}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <Trash2 className="h-3 w-3" />
            Clear
          </button>
          <button
            type="button"
            onClick={toggle}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            aria-label="Close command log"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto font-mono text-[11px]">
        {logs.length === 0 ? (
          <div className="flex h-full items-center justify-center text-slate-600">
            No Git CLI commands executed yet.
          </div>
        ) : (
          <ul className="divide-y divide-slate-900">
            {logs.map((entry) => (
              <li key={entry.id} className="px-3 py-1.5 hover:bg-slate-900/60">
                <div className="flex items-center gap-2">
                  {entry.succeeded ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  )}
                  <span className="text-slate-500">
                    {new Date(entry.timestampMs).toLocaleTimeString()}
                  </span>
                  <span className="truncate text-slate-200">{entry.command}</span>
                  <span className="ml-auto shrink-0 text-slate-500">{entry.durationMs}ms</span>
                </div>
                {entry.stderrPreview && (
                  <pre className="mt-1 overflow-x-auto rounded bg-slate-900/90 p-1.5 text-[10px] text-rose-300">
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
