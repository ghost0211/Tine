import { search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Transaction } from "@codemirror/state";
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
import { createTineEditorAppearance } from "@/features/conflict/editorTheme";
import { loadLanguageExtension } from "@/features/conflict/language";
import { formatLocalizedNumber, useI18n } from "@/i18n";
import { formatLfsBytes } from "@/lib/lfsModel";
import type { HistoricalFileContent, RevisionFileRef } from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";
import {
  describeHistoricalFile,
  formatBytes,
  formatRevisionLabel,
} from "./historyModel";

function ReadOnlyCodeMirror({ text, path }: { text: string; path: string }) {
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const codeFontFamily = useSettingsStore((s) => s.appearance.codeFontFamily);
  const codeFontSize = useSettingsStore((s) => s.appearance.codeFontSize);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const appearanceCompartmentRef = useRef<Compartment | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    const language = new Compartment();
    const appearance = new Compartment();
    appearanceCompartmentRef.current = appearance;
    const initialSettings = useSettingsStore.getState();
    const state = EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        drawSelection(),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        search({ top: true }),
        keymap.of(searchKeymap),
        appearance.of(
          createTineEditorAppearance(initialSettings.resolvedTheme, {
            fontFamily: initialSettings.appearance.codeFontFamily,
            fontSize: initialSettings.appearance.codeFontSize,
          }),
        ),
        language.of([]),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    void loadLanguageExtension(path).then((extension) => {
      if (disposed || !extension) return;
      view.dispatch({ effects: language.reconfigure(extension) });
    });
    return () => {
      disposed = true;
      view.destroy();
      viewRef.current = null;
      appearanceCompartmentRef.current = null;
    };
  }, [text, path]);

  useEffect(() => {
    const view = viewRef.current;
    const compartment = appearanceCompartmentRef.current;
    if (!view || !compartment) return;
    view.dispatch({
      effects: compartment.reconfigure(
        createTineEditorAppearance(resolvedTheme, {
          fontFamily: codeFontFamily,
          fontSize: codeFontSize,
        }),
      ),
      annotations: Transaction.addToHistory.of(false),
    });
  }, [resolvedTheme, codeFontFamily, codeFontSize]);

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
  const { t, locale } = useI18n();
  const status = useMemo(
    () => (content ? describeHistoricalFile(content, t) : null),
    [content, t],
  );

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 bg-bg text-xs text-text-muted">
        <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
        {t("history.file.loading")}
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex h-full items-center justify-center bg-bg p-4 text-xs text-danger-text">
        {t("history.file.loadFailed", {
          message: String((error as { message?: string }).message ?? error),
        })}
      </div>
    );
  }
  if (!content || !status) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-bg text-xs text-text-faint">
        <FileCode2 className="h-8 w-8 text-text-disabled" />
        <p>{t("history.file.selectPrompt")}</p>
      </div>
    );
  }

  const actualPath = content.path || requestedPath;
  const shortOid = content.shortOid || requestedOid.slice(0, 7);

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-panel px-3 py-1.5 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <FileText className="h-3.5 w-3.5 shrink-0 text-text-faint" />
          <span
            className="truncate font-mono text-xs text-text"
            title={actualPath}
          >
            {actualPath}
          </span>
          <span className="shrink-0 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-micro text-accent-text">
            {shortOid}
          </span>
          {content.sizeBytes !== null && (
            <span className="hidden shrink-0 font-mono text-micro text-text-faint sm:inline">
              {formatBytes(content.sizeBytes, t)}
            </span>
          )}
          {content.lineCount !== null && (
            <span className="hidden shrink-0 font-mono text-micro text-text-faint sm:inline">
              {t("history.file.linesCount", {
                count: formatLocalizedNumber(content.lineCount, locale),
              })}
            </span>
          )}
          {content.isLfsPointer && (
            <span className="shrink-0 rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-micro text-info-text">
              {t("history.file.lfsPointer")}
            </span>
          )}
          {content.executable && (
            <span className="shrink-0 rounded border border-border bg-surface px-1.5 py-0.5 text-micro text-text-muted">
              {t("common.executable")}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {status.showText && (
            <button
              type="button"
              onClick={onCopyContent}
              title={t("history.file.copyContent")}
              className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-0.5 text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong"
            >
              <Copy className="h-3 w-3" />
              {t("common.copy")}
            </button>
          )}
          <button
            type="button"
            disabled={!status.showText}
            onClick={onBlameVersion}
            title={
              status.showText
                ? t("graph.detail.blameVersionTooltip")
                : t("history.file.blameUnavailable")
            }
            className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-0.5 text-caption text-text-secondary hover:border-accent-border hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
          >
            <User className="h-3 w-3" />
            {t("history.file.blameVersion")}
          </button>
        </div>
      </div>

      {content.isLfsPointer && (
        <div className="shrink-0 border-b border-info-border bg-info-soft px-3 py-2 text-caption">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-micro font-semibold text-info-text">
                {t("history.file.lfsPointerReadOnly")}
              </span>
              {content.lfsPointer && (
                <>
                  <span className="font-mono text-text-secondary">
                    {t("history.file.lfsSize", {
                      size: formatLfsBytes(content.lfsPointer.size),
                    })}
                  </span>
                  <span
                    className={
                      content.lfsObjectCached
                        ? "text-success-text"
                        : "text-warning-text"
                    }
                  >
                    {content.lfsObjectCached
                      ? t("history.file.lfsCached")
                      : content.lfsObjectCached === false
                        ? t("history.file.lfsNotCached")
                        : t("history.file.lfsCacheUnknown")}
                  </span>
                </>
              )}
              {content.lfsPointerError && (
                <span className="text-danger-text">{content.lfsPointerError}</span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {content.lfsPointer && onCopyLfsOid && (
                <button
                  type="button"
                  onClick={() => onCopyLfsOid(content.lfsPointer!.oid)}
                  className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-0.5 text-micro text-text-secondary hover:bg-control-hover hover:text-text-strong"
                >
                  <Copy className="h-3 w-3" />
                  {t("history.file.copyOid")}
                </button>
              )}
              {content.lfsPointer &&
                content.lfsObjectCached === false &&
                onFetchLfsObject && (
                  <button
                    type="button"
                    disabled={fetchingLfsObject}
                    onClick={onFetchLfsObject}
                    title={t("history.file.fetchToCacheTooltip")}
                    className="inline-flex items-center gap-1 rounded border border-success-border bg-success-soft px-2 py-0.5 text-micro text-success-text hover:opacity-90 disabled:opacity-50"
                  >
                    {fetchingLfsObject ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Download className="h-3 w-3" />
                    )}
                    {t("history.file.fetchToCache")}
                  </button>
                )}
            </div>
          </div>
          {content.lfsPointer && (
            <p className="mt-1 break-all font-mono text-micro text-text-muted">
              {content.lfsPointer.oidType}:{content.lfsPointer.oid}
            </p>
          )}
          {lfsObjectMessage && (
            <p className="mt-1 text-micro text-warning-text">{lfsObjectMessage}</p>
          )}
        </div>
      )}

      {status.message && status.showText && !content.isLfsPointer && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-warning-border bg-warning-soft px-3 py-1 text-caption text-warning-text">
          <AlertTriangle className="h-3 w-3 shrink-0" />
          <span>{status.message}</span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">
        {status.showText && content.content !== null ? (
          <ReadOnlyCodeMirror text={content.content} path={actualPath} />
        ) : status.showSymlink && content.content !== null ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-xs text-text-muted">
            <Link2 className="h-8 w-8 text-info-icon" />
            <p className="font-medium text-text">{t("history.file.symlink")}</p>
            <p className="break-all rounded border border-border bg-surface px-3 py-1.5 font-mono text-caption text-text-secondary">
              {actualPath} → {content.content}
            </p>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-text-muted">
            {content.isBinary ? (
              <Binary className="h-8 w-8 text-text-disabled" />
            ) : (
              <AlertTriangle className="h-8 w-8 text-warning-icon" />
            )}
            <p className="font-medium text-text">{status.title}</p>
            <p className="max-w-md text-text-faint">{status.message}</p>
            {status.showForceLarge && (
              <button
                type="button"
                onClick={onForceLarge}
                className="mt-1 rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text-strong hover:bg-control-hover"
              >
                {t("history.file.loadFull")}
              </button>
            )}
            {status.fallback && (
              <button
                type="button"
                onClick={() => onOpenFallback(status.fallback!)}
                className="mt-1 rounded-md border border-accent-border bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent-text hover:opacity-90"
                title={formatRevisionLabel(status.fallback)}
              >
                {t("history.file.viewFallback", {
                  label: status.fallback.label,
                  sha: status.fallback.shortOid,
                })}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
