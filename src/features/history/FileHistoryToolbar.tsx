import {
  Copy,
  ExternalLink,
  FileDiff,
  FileText,
  User,
} from "lucide-react";
import { statusBadgeMeta } from "@/lib/format";
import type { FileHistoryEntry } from "@/lib/types";
import {
  historyEntryPathLabel,
  type HistoryTab,
} from "./historyModel";

interface FileHistoryToolbarProps {
  selectedEntry: FileHistoryEntry | null;
  activeTab: HistoryTab;
  onTab: (tab: HistoryTab) => void;
  onCopySha: () => void;
  onShowCommit: () => void;
}

const TABS: { key: HistoryTab; label: string; icon: typeof FileDiff }[] = [
  { key: "changes", label: "Changes", icon: FileDiff },
  { key: "file", label: "File", icon: FileText },
  { key: "blame", label: "Blame", icon: User },
];

export function FileHistoryToolbar({
  selectedEntry,
  activeTab,
  onTab,
  onCopySha,
  onShowCommit,
}: FileHistoryToolbarProps) {
  const badge = selectedEntry ? statusBadgeMeta(selectedEntry.status) : null;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[var(--tine-panel)] px-3 py-1.5 text-xs">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {selectedEntry && badge ? (
          <>
            <span
              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-bold ${badge.className}`}
              title={selectedEntry.status}
            >
              {badge.label}
            </span>
            <span className="shrink-0 font-mono text-[11px] font-semibold text-emerald-300">
              {selectedEntry.shortOid}
            </span>
            <span
              className="min-w-0 flex-1 truncate text-slate-200"
              title={selectedEntry.subject}
            >
              {selectedEntry.subject || "(no commit message)"}
            </span>
            <span
              className="hidden min-w-0 max-w-[180px] truncate font-mono text-[10px] text-slate-500 lg:inline"
              title={historyEntryPathLabel(selectedEntry)}
            >
              {historyEntryPathLabel(selectedEntry)}
            </span>
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-slate-500">
            No history commit selected
          </span>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {selectedEntry && (
          <div className="flex items-center gap-0.5 rounded border border-slate-700/80 bg-slate-900 p-0.5">
            <button
              type="button"
              onClick={onCopySha}
              title={`Copy full SHA ${selectedEntry.oid}`}
              aria-label="Copy full commit SHA"
              className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onShowCommit}
              title="Show this commit in Commit History"
              aria-label="Show commit in Commit History"
              className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div className="flex items-center gap-0.5 rounded border border-slate-700/80 bg-slate-900 p-0.5 text-[11px]">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => onTab(key)}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                activeTab === key
                  ? "bg-slate-700 font-medium text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon className="h-3 w-3" />
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
