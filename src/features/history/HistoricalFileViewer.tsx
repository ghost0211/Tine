import { search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import {
  AlertTriangle,
  Binary,
  Copy,
  Download,
  FileCode2,
  FileText,
  Link2,
  Loader2,
  User,
} from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { tineEditorTheme, tineHighlighting } from "@/features/conflict/editorTheme";
import { loadLanguageExtension } from "@/features/conflict/language";
import { formatLfsBytes } from "@/lib/lfsModel";
import type { HistoricalFileContent, RevisionFileRef } from "@/lib/types";
import {
  describeHistoricalFile,
  formatBytes,
  formatRevisionLabel,
} from "./historyModel";

function ReadOnlyCodeMirror({ text, path }: { text: string; path: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    const language = new Compartment();
    const state = EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        drawSelection(),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        search({ top: true }),
        keymap.of(searchKeymap),
        tineEditorTheme,
        tineHighlighting(),
        language.of([]),
      ],
    });
    const view = new EditorView({ state, parent: host });
    void loadLanguageExtension(path).then((extension) => {
      if (disposed || !extension) return;
      view.dispatch({ effects: language.reconfigure(extension) });
    });
    return () => {
      disposed = true;
      view.destroy();
    };
  }, [text, path]);

  return <div ref={hostRef} className="h-full min-h-0 w-full overflow-hidden" />;
}

interface HistoricalFileViewerProps {
  content: HistoricalFileContent | null;
  isLoading: boolean;
  error: unknown;
  requestedPath: string;
  requestedOid: string;
  onForceLarge: () => void;
  onCopyContent: () => void;
  onCopyLfsOid?: (oid: string) => void;
  onFetchLfsObject?: () => void;
  fetchingLfsObject?: boolean;
  lfsObjectMessage?: string | null;
  onBlameVersion: () => void;
  onOpenFallback: (fallback: RevisionFileRef) => void;
}

export function HistoricalFileViewer({
  content,
  isLoading,
  error,
  requestedPath,
  requestedOid,
  onForceLarge,
  onCopyContent,
  onCopyLfsOid,
  onFetchLfsObject,
  fetchingLfsObject = false,
  lfsObjectMessage = null,
  onBlameVersion,
  onOpenFallback,
}: HistoricalFileViewerProps) {
  const status = useMemo(
    () => (content ? describeHistoricalFile(content) : null),
    [content],
  );

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 bg-[var(--tine-bg)] text-xs text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
        Loading historical file...
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--tine-bg)] p-4 text-xs text-rose-300">
        Failed to load historical file:{" "}
        {String((error as { message?: string }).message ?? error)}
      </div>
    );
  }
  if (!content || !status) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-[var(--tine-bg)] text-xs text-slate-500">
        <FileCode2 className="h-8 w-8 text-slate-700" />
        <p>Select a history commit to inspect this file version.</p>
      </div>
    );
  }

  const actualPath = content.path || requestedPath;
  const shortOid = content.shortOid || requestedOid.slice(0, 7);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--tine-bg)]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[var(--tine-panel)] px-3 py-1.5 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span
            className="truncate font-mono text-[12px] text-slate-200"
            title={actualPath}
          >
            {actualPath}
          </span>
          <span className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
            {shortOid}
          </span>
          {content.sizeBytes !== null && (
            <span className="hidden shrink-0 font-mono text-[10px] text-slate-500 sm:inline">
              {formatBytes(content.sizeBytes)}
            </span>
          )}
          {content.lineCount !== null && (
            <span className="hidden shrink-0 font-mono text-[10px] text-slate-500 sm:inline">
              {content.lineCount.toLocaleString()} lines
            </span>
          )}
          {content.isLfsPointer && (
            <span className="shrink-0 rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300">
              LFS pointer
            </span>
          )}
          {content.executable && (
            <span className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400">
              executable
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {status.showText && (
            <button
              type="button"
              onClick={onCopyContent}
              title="Copy file content"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-600 hover:text-white"
            >
              <Copy className="h-3 w-3" />
              Copy
            </button>
          )}
          <button
            type="button"
            disabled={!status.showText}
            onClick={onBlameVersion}
            title={
              status.showText
                ? "Blame this file version"
                : "Blame is unavailable for this file type"
            }
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:border-emerald-500/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <User className="h-3 w-3" />
            Blame This Version
          </button>
        </div>
      </div>

      {content.isLfsPointer && (
        <div className="shrink-0 border-b border-sky-500/30 bg-sky-950/20 px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                Git LFS Pointer (Read-Only)
              </span>
              {content.lfsPointer && (
                <>
                  <span className="font-mono text-slate-300">
                    Size: {formatLfsBytes(content.lfsPointer.size)}
                  </span>
                  <span
                    className={
                      content.lfsObjectCached
                        ? "text-emerald-300"
                        : "text-amber-300"
                    }
                  >
                    {content.lfsObjectCached
                      ? "Cached locally"
                      : content.lfsObjectCached === false
                        ? "Not cached locally"
                        : "Cache status unknown"}
                  </span>
                </>
              )}
              {content.lfsPointerError && (
                <span className="text-rose-300">{content.lfsPointerError}</span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {content.lfsPointer && onCopyLfsOid && (
                <button
                  type="button"
                  onClick={() => onCopyLfsOid(content.lfsPointer!.oid)}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:text-white"
                >
                  <Copy className="h-3 w-3" />
                  Copy OID
                </button>
              )}
              {content.lfsPointer &&
                content.lfsObjectCached === false &&
                onFetchLfsObject && (
                  <button
                    type="button"
                    disabled={fetchingLfsObject}
                    onClick={onFetchLfsObject}
                    title="Downloads the historical object into the local LFS cache without modifying the working tree"
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/30 px-2 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-950/50 disabled:opacity-50"
                  >
                    {fetchingLfsObject ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Download className="h-3 w-3" />
                    )}
                    Fetch Object to Cache
                  </button>
                )}
            </div>
          </div>
          {content.lfsPointer && (
            <p className="mt-1 break-all font-mono text-[10px] text-slate-400">
              {content.lfsPointer.oidType}:{content.lfsPointer.oid}
            </p>
          )}
          {lfsObjectMessage && (
            <p className="mt-1 text-[10px] text-amber-200">{lfsObjectMessage}</p>
          )}
        </div>
      )}

      {status.message && status.showText && !content.isLfsPointer && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-amber-500/25 bg-amber-950/20 px-3 py-1 text-[11px] text-amber-200">
          <AlertTriangle className="h-3 w-3 shrink-0" />
          <span>{status.message}</span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">
        {status.showText && content.content !== null ? (
          <ReadOnlyCodeMirror text={content.content} path={actualPath} />
        ) : status.showSymlink && content.content !== null ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-xs text-slate-400">
            <Link2 className="h-8 w-8 text-sky-400/70" />
            <p className="font-medium text-slate-200">Symbolic link</p>
            <p className="break-all rounded border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-300">
              {actualPath} → {content.content}
            </p>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-400">
            {content.isBinary ? (
              <Binary className="h-8 w-8 text-slate-600" />
            ) : (
              <AlertTriangle className="h-8 w-8 text-amber-400" />
            )}
            <p className="font-medium text-slate-200">{status.title}</p>
            <p className="max-w-md text-slate-500">{status.message}</p>
            {status.showForceLarge && (
              <button
                type="button"
                onClick={onForceLarge}
                className="mt-1 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
              >
                Load Full File
              </button>
            )}
            {status.fallback && (
              <button
                type="button"
                onClick={() => onOpenFallback(status.fallback!)}
                className="mt-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20"
                title={formatRevisionLabel(status.fallback)}
              >
                View {status.fallback.label} version {status.fallback.shortOid}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
