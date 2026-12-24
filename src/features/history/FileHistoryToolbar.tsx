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
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-panel px-3 py-1.5 text-xs">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {selectedEntry && badge ? (
          <>
            <span
              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-micro font-bold ${badge.className}`}
              title={selectedEntry.status}
            >
              {badge.label}
            </span>
            <span className="shrink-0 font-mono text-caption font-semibold text-accent-text">
              {selectedEntry.shortOid}
            </span>
            <span
              className="min-w-0 flex-1 truncate text-text-strong"
              title={selectedEntry.subject}
            >
              {selectedEntry.subject || "(no commit message)"}
            </span>
            <span
              className="hidden min-w-0 max-w-[180px] truncate font-mono text-micro text-text-faint lg:inline"
              title={historyEntryPathLabel(selectedEntry)}
            >
              {historyEntryPathLabel(selectedEntry)}
            </span>
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-text-faint">
            No history commit selected
          </span>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {selectedEntry && (
          <div className="flex items-center gap-0.5 rounded border border-border bg-surface-subtle p-0.5">
            <button
              type="button"
              onClick={onCopySha}
              title={`Copy full SHA ${selectedEntry.oid}`}
              aria-label="Copy full commit SHA"
              className="rounded p-1 text-text-muted hover:bg-control-hover hover:text-text-strong"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onShowCommit}
              title="Show this commit in Commit History"
              aria-label="Show commit in Commit History"
              className="rounded p-1 text-text-muted hover:bg-control-hover hover:text-text-strong"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div className="flex items-center gap-0.5 rounded border border-border bg-surface-subtle p-0.5 text-caption">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => onTab(key)}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                activeTab === key
                  ? "bg-segment-active font-medium text-text-strong shadow-xs"
                  : "text-text-muted hover:text-text-strong"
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
