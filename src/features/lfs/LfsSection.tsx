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
import { useCommandHandlers } from "@/commands/commandRegistry";
import { useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  lfsEnvQueryKey,
  lfsFilesQueryKey,
  lfsRulesQueryKey,
} from "@/lib/lfsModel";
import type { LfsEnvironment, OpenedRepo } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

function localizedLfsEnvSummary(
  env: LfsEnvironment | undefined,
  t: TranslateFn,
): {
  label: string;
  tone: "emerald" | "amber" | "rose" | "slate" | "sky";
  title: string;
} {
  if (!env) {
    return {
      label: t("lfs.env.checking"),
      tone: "slate",
      title: t("lfs.envTitle.checking"),
    };
  }
  if (!env.installed) {
    return {
      label: env.repoUsesLfs ? t("lfs.env.missing") : t("lfs.env.notInstalled"),
      tone: env.repoUsesLfs ? "rose" : "slate",
      title: env.repoUsesLfs
        ? t("lfs.envTitle.missingRepoUses")
        : t("lfs.envTitle.notInstalledOptional"),
    };
  }
  if (!env.supported) {
    return {
      label: t("lfs.env.outdated"),
      tone: "rose",
      title: t("lfs.envTitle.outdated", { min: env.minSupported }),
    };
  }
  if (!env.repoUsesLfs && !env.filterConfigured) {
    return {
      label: t("lfs.env.unused"),
      tone: "slate",
      title: t("lfs.envTitle.unused"),
    };
  }
  if (env.configuredOk) {
    const version = `${env.major ?? "?"}.${env.minor ?? "?"}.${env.patch ?? "?"}`;
    return {
      label: t("lfs.env.ready"),
      tone: "emerald",
      title: t("lfs.envTitle.ready", { version }),
    };
  }
  if (env.hookState === "customHook" || env.hookState === "sharedHooksDir") {
    return {
      label: t("lfs.env.manualHook"),
      tone: "amber",
      title: env.hookWarning ?? t("lfs.envTitle.manualHook"),
    };
  }
  return {
    label: t("lfs.env.setupNeeded"),
    tone: "amber",
    title: env.filterConfigured
      ? t("lfs.envTitle.missingHook")
      : t("lfs.envTitle.missingFilters"),
  };
}

const LfsManagerDialog = lazy(() =>
  import("./LfsManagerDialog").then((m) => ({ default: m.LfsManagerDialog })),
);

interface LfsSectionProps {
  repo: OpenedRepo;
  onNotice?: (message: string, tone?: "success" | "warning") => void;
}

export function LfsSection({ repo, onNotice }: LfsSectionProps) {
  const { t } = useI18n();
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
  const summary = localizedLfsEnvSummary(env, t);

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

  useCommandHandlers(repoId, {
    "repo.openLfsManagement": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => openManager(env?.repoUsesLfs ? "files" : "overview"),
    },
  });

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
          ? t("lfs.detectedNotice", {
              version: `${fresh.major ?? "?"}.${fresh.minor ?? "?"}.${fresh.patch ?? "?"}`,
            })
          : t("lfs.notInstalledNotice"),
        fresh.installed ? "success" : "warning",
      );
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    }
  };

  const dotClass =
    summary.tone === "emerald"
      ? "bg-success-solid"
      : summary.tone === "amber"
        ? "bg-warning-solid"
        : summary.tone === "rose"
          ? "bg-danger-solid"
          : "bg-text-faint";

  const rulesCount = rulesQuery.data?.rules.filter((r) => !r.isExcluded).length ?? 0;
  const filesCount = filesQuery.data?.totalCount ?? 0;
  const missingCount = filesQuery.data?.missingCacheCount ?? 0;

  return (
    <section className="mb-2 border-t border-border-subtle pt-1">
      <div className="flex items-center px-2 text-text-muted">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-caption font-semibold tracking-wider uppercase hover:text-text-strong"
        >
          {expanded ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}
          <span className="shrink-0 whitespace-nowrap">{t("lfs.title")}</span>
          <span
            className={`ml-auto mr-1 h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
            title={summary.title}
          />
          <span
            className="mr-1 min-w-0 truncate whitespace-nowrap text-micro font-normal text-text-faint"
            title={summary.title}
          >
            {env?.repoUsesLfs ? filesCount : summary.label}
          </span>
        </button>
        <button
          type="button"
          onClick={() => void recheck()}
          title={t("lfs.redetect")}
          aria-label={t("lfs.redetect")}
          className="rounded p-1 hover:bg-hover hover:text-text-strong"
        >
          <RefreshCw size={12} className={envQuery.isFetching ? "animate-spin text-accent-icon" : ""} />
        </button>
        <button
          type="button"
          disabled={!env?.installed || !env?.supported || repo.info.isBare}
          onClick={() => openManager("rules", true)}
          title={
            !env?.installed
              ? t("lfs.notInstalled")
              : repo.info.isBare
                ? t("lfs.requiresWorktree")
                : t("lfs.trackPattern")
          }
          aria-label={t("lfs.trackPattern")}
          className="rounded p-1 hover:bg-hover hover:text-accent-text disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus size={14} />
        </button>
      </div>

      {expanded && (
        <div className="space-y-1 px-2 pb-1 text-xs text-text-secondary">
          <button
            type="button"
            onClick={() => openManager(env?.repoUsesLfs ? "files" : "overview")}
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-caption hover:bg-hover hover:text-text-strong"
            title={summary.title}
          >
            <HardDrive size={13} className="shrink-0 text-text-muted" />
            <span className="min-w-0 flex-1 truncate">{summary.label}</span>
            {env?.repoUsesLfs && (
              <span className="shrink-0 text-micro text-text-faint">
                {rulesCount === 1
                  ? t("lfs.rulesCountOne")
                  : t("lfs.rulesCountMany", { count: rulesCount })}
              </span>
            )}
          </button>

          {missingCount > 0 && (
            <button
              type="button"
              onClick={() => openManager("files")}
              className="flex w-full items-center gap-1.5 rounded border border-warning-border bg-warning-soft px-2 py-1 text-left text-micro text-warning-text hover:bg-hover"
            >
              <Download size={11} className="shrink-0 text-warning-icon" />
              <span className="truncate">
                {missingCount === 1
                  ? t("lfs.objectsMissingOne")
                  : t("lfs.objectsMissingMany", { count: missingCount })}
              </span>
            </button>
          )}

          {env?.repoUsesLfs && !env.installed && (
            <button
              type="button"
              onClick={() => openManager("overview")}
              className="flex w-full items-center gap-1.5 rounded border border-danger-border bg-danger-soft px-2 py-1 text-left text-micro text-danger-text hover:bg-hover"
            >
              <AlertTriangle size={11} className="shrink-0 text-danger-icon" />
              <span className="truncate">{t("lfs.installPrompt")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => openManager("overview")}
            className="w-full rounded border border-border bg-control-bg px-2 py-1 text-center text-caption text-text-secondary transition hover:border-border-strong hover:bg-control-hover hover:text-text-strong"
          >
            {t("lfs.manage")}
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
