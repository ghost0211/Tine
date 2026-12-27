import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileCode2, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { redactLfsDiagnostic } from "@/lib/lfsModel";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type { FileHistoryEntry } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import { HistoricalFileViewer } from "./HistoricalFileViewer";
import { useHistoryStore } from "./historyStore";
import {
  historicalFileQueryKey,
  type HistoryWorkspace,
} from "./historyModel";

interface HistoryFilePaneProps {
  repoId: string;
  workspace: HistoryWorkspace;
  selectedEntry: FileHistoryEntry | null;
}

export function HistoryFilePane({
  repoId,
  workspace,
  selectedEntry,
}: HistoryFilePaneProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [fetchingLfsKey, setFetchingLfsKey] = useState<string | null>(null);
  const [lfsMsg, setLfsMsg] = useState<string | null>(null);

  const patch = (updater: Partial<HistoryWorkspace>) => {
    useHistoryStore.getState().patch(repoId, workspace.id, updater);
  };

  const override = workspace.fileOverride;
  const target = override
    ? { oid: override.oid, path: override.path }
    : selectedEntry
      ? { oid: selectedEntry.oid, path: selectedEntry.path }
      : null;
  const forceLarge = workspace.fileForceLarge;
  const targetKey = target ? `${repoId}:${target.oid}:${target.path}` : "";
  const activeTargetKeyRef = useRef(targetKey);
  activeTargetKeyRef.current = targetKey;
  const fetchingLfs = fetchingLfsKey !== null && fetchingLfsKey === targetKey;

  useEffect(() => {
    setLfsMsg(null);
  }, [targetKey]);

  const query = useQuery({
    queryKey: historicalFileQueryKey(
      repoId,
      target?.oid ?? "",
      target?.path ?? "",
      forceLarge,
    ),
    queryFn: ({ signal }) =>
      ipc.getHistoricalFile(
        repoId,
        {
          oid: target!.oid,
          path: target!.path,
          forceLarge,
        },
        signal,
      ),
    enabled: Boolean(target) && ipc.isDesktop(),
    staleTime: 5 * 60_000,
    gcTime: workspace.fileForceLarge ? 0 : 5 * 60_000,
  });

  if (!target) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-text-faint">
        <FileCode2 className="h-8 w-8 text-text-disabled" />
        <p>{t("history.file.selectCommit")}</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {override && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-info-border bg-info-soft px-3 py-1 text-caption text-info-text">
          <span className="min-w-0 truncate">
            {t("history.file.viewingOverride", {
              sha: override.oid.slice(0, 7),
              path: override.path,
            })}
          </span>
          <button
            type="button"
            onClick={() => patch({ fileOverride: null, fileForceLarge: false })}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-border-strong bg-control-bg px-1.5 py-0.5 text-text-secondary hover:bg-control-hover hover:text-text-strong"
          >
            <RotateCcw className="h-3 w-3" />
            {t("history.changes.backToSelected")}
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <HistoricalFileViewer
          content={query.data ?? null}
          isLoading={query.isLoading}
          error={query.error}
          requestedPath={target.path}
          requestedOid={target.oid}
          onForceLarge={() => patch({ fileForceLarge: true })}
          onCopyContent={() => {
            if (query.data?.content === null || query.data?.content === undefined) return;
            void ipc.copyText(query.data.content).catch((err) =>
              useUiStore.getState().setLastError(normalizeAppError(err)),
            );
          }}
          onCopyLfsOid={(oid) => {
            void ipc.copyText(oid).catch(() => {});
          }}
          fetchingLfsObject={fetchingLfs}
          lfsObjectMessage={lfsMsg}
          onFetchLfsObject={() => {
            const ptr = query.data?.lfsPointer;
            if (!ptr || !target || fetchingLfsKey !== null) return;
            const requestKey = targetKey;
            const reqOid = target.oid;
            const reqPath = target.path;
            setFetchingLfsKey(requestKey);
            setLfsMsg(null);
            void (async () => {
              try {
                const remotes = await ipc.listRemotes(repoId);
                const remote =
                  remotes.find((r) => r.name === "origin")?.name ??
                  remotes[0]?.name;
                if (!remote) {
                  if (activeTargetKeyRef.current === requestKey) {
                    setLfsMsg(t("history.file.noRemoteForLfs"));
                  }
                  return;
                }
                const outcome = await ipc.fetchHistoricalLfsObject(
                  repoId,
                  crypto.randomUUID(),
                  remote,
                  reqOid,
                  reqPath,
                  ptr.oid,
                  (ev) => {
                    if (activeTargetKeyRef.current === requestKey) {
                      setLfsMsg(redactLfsDiagnostic(ev.message));
                    }
                  },
                );
                if (activeTargetKeyRef.current === requestKey) {
                  setLfsMsg(redactLfsDiagnostic(outcome.message));
                }
                await queryClient.invalidateQueries({
                  queryKey: historicalFileQueryKey(
                    repoId,
                    reqOid,
                    reqPath,
                    forceLarge,
                  ),
                });
                if (outcome.succeeded) {
                  await refreshRelatedWorktrees(queryClient, repoId, false);
                }
              } catch (err) {
                if (activeTargetKeyRef.current === requestKey) {
                  setLfsMsg(redactLfsDiagnostic(normalizeAppError(err).message));
                }
              } finally {
                setFetchingLfsKey((cur) => (cur === requestKey ? null : cur));
              }
            })();
          }}
          onBlameVersion={() =>
            patch({
              activeTab: "blame",
              blameTarget: {
                mode: "commit",
                oid: target.oid,
                path: target.path,
              },
              blameTrail: [],
              blameSelectedLine: null,
              blameNotice: null,
              blameLineScrollRequest: null,
              blameForceLarge: false,
              blameScrollTop: 0,
              fileOverride: null,
              fileForceLarge: false,
            })
          }
          onOpenFallback={(fallback) =>
            patch({
              fileOverride: { oid: fallback.oid, path: fallback.path },
              fileForceLarge: false,
            })
          }
        />
      </div>
    </div>
  );
}
