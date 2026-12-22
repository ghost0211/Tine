import {
  ChevronDown,
  ChevronRight,
  Cloud,
  FileDiff,
  GitBranch,
  History,
  Tag,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { RefInfo } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

interface SidebarProps {
  refs: RefInfo[];
  changesCount: number;
  conflictCount: number;
}

function CollapsibleRefGroup({
  title,
  icon,
  items,
  defaultOpen = true,
}: {
  title: string;
  icon: React.ReactNode;
  items: RefInfo[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold tracking-wider text-slate-400 uppercase hover:text-slate-200"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        )}
        <span className="truncate">{title}</span>
        <span className="ml-auto text-[10px] font-normal text-slate-500">{items.length}</span>
      </button>

      {open && (
        <ul className="mt-0.5 space-y-0.5 px-1.5">
          {items.length === 0 ? (
            <li className="px-3 py-1 text-[11px] text-slate-600 italic">None</li>
          ) : (
            items.map((item) => (
              <li
                key={item.fullName}
                className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${
                  item.isHead
                    ? "bg-emerald-500/15 font-medium text-emerald-200"
                    : "text-slate-300 hover:bg-slate-800/60"
                }`}
                title={`${item.fullName} → ${item.targetOid.slice(0, 7)}`}
              >
                <span className="shrink-0 text-slate-500">{icon}</span>
                <span className="truncate">{item.name}</span>
                {item.isHead && (
                  <span className="ml-auto shrink-0 rounded bg-emerald-500/25 px-1 py-0.2 text-[9px] font-semibold text-emerald-200 uppercase">
                    HEAD
                  </span>
                )}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

export function Sidebar({ refs, changesCount, conflictCount }: SidebarProps) {
  const activeView = useUiStore((s) => s.activeView);
  const setActiveView = useUiStore((s) => s.setActiveView);

  const grouped = useMemo(() => {
    const local: RefInfo[] = [];
    const remote: RefInfo[] = [];
    const tags: RefInfo[] = [];
    for (const r of refs) {
      if (r.kind === "localBranch") local.push(r);
      else if (r.kind === "remoteBranch") remote.push(r);
      else if (r.kind === "tag") tags.push(r);
    }
    return { local, remote, tags };
  }, [refs]);

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-slate-800 bg-[var(--tine-panel)] select-none">
      {/* Workspace views */}
      <div className="space-y-1 border-b border-slate-800 p-2">
        <button
          type="button"
          onClick={() => setActiveView("changes")}
          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            activeView === "changes"
              ? "bg-slate-800 text-white"
              : "text-slate-300 hover:bg-slate-800/50"
          }`}
        >
          <FileDiff className="h-4 w-4 text-amber-400" />
          <span>Local Changes</span>
          {conflictCount > 0 ? (
            <span className="ml-auto rounded-full bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200">
              {conflictCount} !
            </span>
          ) : changesCount > 0 ? (
            <span className="ml-auto rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
              {changesCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => setActiveView("graph")}
          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            activeView === "graph"
              ? "bg-slate-800 text-white"
              : "text-slate-300 hover:bg-slate-800/50"
          }`}
        >
          <History className="h-4 w-4 text-emerald-400" />
          <span>Commit History</span>
        </button>
      </div>

      {/* Ref tree */}
      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        <CollapsibleRefGroup
          title="Branches"
          icon={<GitBranch className="h-3.5 w-3.5" />}
          items={grouped.local}
        />
        <CollapsibleRefGroup
          title="Remotes"
          icon={<Cloud className="h-3.5 w-3.5" />}
          items={grouped.remote}
          defaultOpen={grouped.remote.length <= 20}
        />
        <CollapsibleRefGroup
          title="Tags"
          icon={<Tag className="h-3.5 w-3.5" />}
          items={grouped.tags}
          defaultOpen={false}
        />
      </div>
    </aside>
  );
}
