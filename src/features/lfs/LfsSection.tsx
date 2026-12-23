import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  HardDrive,
  Plus,
  RefreshCw,
} from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  describeLfsEnvSummary,
  lfsEnvQueryKey,
  lfsFilesQueryKey,
  lfsRulesQueryKey,
} from "@/lib/lfsModel";
import type { OpenedRepo } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

const LfsManagerDialog = lazy(() =>
  import("./LfsManagerDialog").then((m) => ({ default: m.LfsManagerDialog })),
);

interface LfsSectionProps {
  repo: OpenedRepo;
  onNotice?: (message: string, tone?: "success" | "warning") => void;
}

export function LfsSection({ repo, onNotice }: LfsSectionProps) {
  const { repoId } = repo;
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(true);
  const [managerOpen, setManagerOpen] = useState(false);
  const [initialTab, setInitialTab] = useState<"overview" | "files" | "rules" | "activity">(
    "overview",
  );
  const [openTrackOnLaunch, setOpenTrackOnLaunch] = useState(false);

  const envQuery = useQuery({
    queryKey: lfsEnvQueryKey(repoId),
    queryFn: () => ipc.detectLfsEnv(repoId, false),
    enabled: ipc.isDesktop(),
    staleTime: 60_000,
  });
  const env = envQuery.data;
  const summary = describeLfsEnvSummary(env);

  const rulesQuery = useQuery({
    queryKey: lfsRulesQueryKey(repoId),
    queryFn: () => ipc.listLfsRules(repoId),
    enabled: ipc.isDesktop() && Boolean(env?.repoUsesLfs),
    staleTime: 30_000,
  });

  // Never fetch the full file list eagerly when a repository does not use LFS.
  const filesQuery = useQuery({
    queryKey: lfsFilesQueryKey(repoId),
    queryFn: () => ipc.listLfsFiles(repoId),
    enabled: ipc.isDesktop() && Boolean(env?.repoUsesLfs) && expanded,
    staleTime: 30_000,
  });

  const openManager = (
    tab: "overview" | "files" | "rules" | "activity",
    withTrack = false,
  ) => {
    setInitialTab(tab);
    setOpenTrackOnLaunch(withTrack);
    setManagerOpen(true);
  };

  const recheck = async () => {
    try {
      const fresh = await ipc.detectLfsEnv(repoId, true);
      queryClient.setQueryData(lfsEnvQueryKey(repoId), fresh);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: lfsRulesQueryKey(repoId) }),
        queryClient.invalidateQueries({ queryKey: lfsFilesQueryKey(repoId) }),
      ]);
      onNotice?.(
        fresh.installed
          ? `Git LFS ${fresh.major ?? "?"}.${fresh.minor ?? "?"}.${fresh.patch ?? "?"} detected.`
          : "Git LFS is not installed on this machine.",
        fresh.installed ? "success" : "warning",
      );
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    }
  };

  const dotClass =
    summary.tone === "emerald"
      ? "bg-emerald-400"
      : summary.tone === "amber"
        ? "bg-amber-400"
        : summary.tone === "rose"
          ? "bg-rose-400"
          : "bg-slate-500";

  const rulesCount = rulesQuery.data?.rules.filter((r) => !r.isExcluded).length ?? 0;
  const filesCount = filesQuery.data?.totalCount ?? 0;
  const missingCount = filesQuery.data?.missingCacheCount ?? 0;

  return (
    <section className="mb-2 border-t border-slate-800/70 pt-1">
      <div className="flex items-center px-2 text-slate-400">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-[11px] font-semibold tracking-wider uppercase hover:text-white"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span className="truncate">Git LFS</span>
          <span
            className={`ml-auto mr-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
            title={summary.title}
          />
          <span className="mr-1 text-[10px] font-normal text-slate-500">
            {env?.repoUsesLfs ? filesCount : summary.label}
          </span>
        </button>
        <button
          type="button"
          onClick={() => void recheck()}
          title="Re-detect Git LFS environment"
          aria-label="Re-detect Git LFS environment"
          className="rounded p-1 hover:bg-slate-800 hover:text-white"
        >
          <RefreshCw size={12} className={envQuery.isFetching ? "animate-spin" : ""} />
        </button>
        <button
          type="button"
          disabled={!env?.installed || !env?.supported || repo.info.isBare}
          onClick={() => openManager("rules", true)}
          title={
            !env?.installed
              ? "Git LFS is not installed"
              : repo.info.isBare
                ? "Tracking rules require a working tree"
                : "Track Pattern with Git LFS"
          }
          aria-label="Track Pattern with Git LFS"
          className="rounded p-1 hover:bg-slate-800 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus size={14} />
        </button>
      </div>

      {expanded && (
        <div className="space-y-1 px-2 pb-1 text-xs text-slate-300">
          <button
            type="button"
            onClick={() => openManager(env?.repoUsesLfs ? "files" : "overview")}
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] hover:bg-slate-800 hover:text-white"
            title={summary.title}
          >
            <HardDrive size={13} className="shrink-0 text-slate-400" />
            <span className="min-w-0 flex-1 truncate">{summary.label}</span>
            {env?.repoUsesLfs && (
              <span className="shrink-0 text-[10px] text-slate-500">
                {rulesCount} {rulesCount === 1 ? "rule" : "rules"}
              </span>
            )}
          </button>

          {missingCount > 0 && (
            <button
              type="button"
              onClick={() => openManager("files")}
              className="flex w-full items-center gap-1.5 rounded border border-amber-500/25 bg-amber-950/20 px-2 py-1 text-left text-[10px] text-amber-200 hover:bg-amber-950/40"
            >
              <Download size={11} className="shrink-0 text-amber-300" />
              <span className="truncate">
                {missingCount} object{missingCount === 1 ? "" : "s"} missing locally
              </span>
            </button>
          )}

          {env?.repoUsesLfs && !env.installed && (
            <button
              type="button"
              onClick={() => openManager("overview")}
              className="flex w-full items-center gap-1.5 rounded border border-rose-500/30 bg-rose-950/25 px-2 py-1 text-left text-[10px] text-rose-200 hover:bg-rose-950/40"
            >
              <AlertTriangle size={11} className="shrink-0 text-rose-300" />
              <span className="truncate">Install Git LFS for full support</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => openManager("overview")}
            className="w-full rounded border border-slate-800 bg-slate-900/70 px-2 py-1 text-center text-[11px] text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white"
          >
            Manage Git LFS…
          </button>
        </div>
      )}

      {managerOpen && (
        <Suspense fallback={null}>
          <LfsManagerDialog
            repo={repo}
            initialTab={initialTab}
            openTrackInitially={openTrackOnLaunch}
            onClose={() => {
              setManagerOpen(false);
              setOpenTrackOnLaunch(false);
            }}
            onNotice={onNotice}
          />
        </Suspense>
      )}
    </section>
  );
}
