import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle2, Copy, Terminal, Trash2, X, XCircle } from "lucide-react";
import { useState } from "react";
import { formatLocalizedTime, useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { CommandLogEntry } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

export function CommandLogDrawer() {
  const { t, locale } = useI18n();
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
      if (stderr === null) throw Error(t("commandLog.entryExpired"));
      await ipc.copyText(
        [
          entry.repoPath,
          entry.command,
          t("commandLog.exitCode", { code: entry.exitCode ?? "—" }),
          stderr,
        ]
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
          {t("commandLog.title")}{" "}
          <span className="font-normal text-text-faint">
            ({items.length}/{logs.length})
          </span>
        </span>
        <input
          type="search"
          aria-label={t("commandLog.filterAria")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("commandLog.filterPlaceholder")}
          className="ml-auto w-60 rounded border border-input-border bg-input-bg px-2 py-1 text-text placeholder:text-text-faint outline-none focus:border-focus-ring"
        />
        <label className="flex items-center gap-1.5 text-text-secondary">
          <input
            type="checkbox"
            checked={failed}
            onChange={(e) => setFailed(e.target.checked)}
            className="accent-accent"
          />
          {t("commandLog.failedOnly")}
        </label>
        <button
          type="button"
          onClick={() => void clear()}
          className="flex items-center gap-1 rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
        >
          <Trash2 size={13} />
          {t("commandLog.clear")}
        </button>
        <button
          type="button"
          onClick={toggle}
          aria-label={t("commandLog.closeAria")}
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
            {logs.length ? t("commandLog.noMatching") : t("commandLog.noRecorded")}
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
                    {formatLocalizedTime(entry.timestampMs, locale)}
                  </span>
                  <span className="max-w-36 truncate text-text-muted" title={entry.repoPath ?? ""}>
                    {entry.repoPath?.split(/[\\/]/).pop()}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-text" title={entry.command}>
                    {entry.command}
                  </span>
                  <span className="text-text-muted">
                    {t("commandLog.exitCode", { code: entry.exitCode ?? "—" })}
                  </span>
                  <span className="w-16 text-right text-text-faint">
                    {t("commandLog.durationMs", { ms: entry.durationMs })}
                  </span>
                  <button
                    title={t("commandLog.copyTooltip")}
                    aria-label={t("commandLog.copyTooltip")}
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
