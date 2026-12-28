import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { useI18n } from "@/i18n";
import { ipc } from "@/lib/ipc";

interface WindowControlsProps {
  onRequestClose: () => void;
  /** Optional initial maximized state (primarily for deterministic testing). */
  initialMaximized?: boolean;
}

export function WindowControls({
  onRequestClose,
  initialMaximized = false,
}: WindowControlsProps) {
  const { t } = useI18n();
  const [maximized, setMaximized] = useState(initialMaximized);

  useEffect(() => {
    if (!ipc.isDesktop()) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    const appWindow = getCurrentWindow();

    const syncMaximized = () => {
      void appWindow
        .isMaximized()
        .then((next) => {
          if (!disposed) setMaximized(next);
        })
        .catch(() => {});
    };

    syncMaximized();
    void appWindow
      .onResized(() => {
        syncMaximized();
      })
      .then((stop) => {
        if (disposed) {
          stop();
        } else {
          unlistenFn = stop;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (unlistenFn) {
        unlistenFn();
        unlistenFn = null;
      }
    };
  }, []);

  const handleMinimize = () => {
    if (!ipc.isDesktop()) return;
    void getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = () => {
    if (!ipc.isDesktop()) return;
    const appWindow = getCurrentWindow();
    void appWindow
      .toggleMaximize()
      .then(() => appWindow.isMaximized())
      .then((next) => setMaximized(next))
      .catch(() => {});
  };

  const maximizeLabel = maximized
    ? t("titlebar.windowRestore")
    : t("titlebar.windowMaximize");

  const neutralBtnClass =
    "inline-flex h-full min-h-[36px] w-[46px] items-center justify-center text-text-secondary transition-colors outline-none hover:bg-hover hover:text-text-strong active:bg-active focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset";

  return (
    <div
      role="group"
      aria-label={t("titlebar.windowControlsAria")}
      data-testid="window-controls"
      data-tauri-drag-region="false"
      onDoubleClick={(event) => event.stopPropagation()}
      className="flex h-full shrink-0 items-stretch self-stretch"
    >
      <button
        type="button"
        onClick={handleMinimize}
        title={t("titlebar.windowMinimize")}
        aria-label={t("titlebar.windowMinimize")}
        data-testid="window-control-minimize"
        className={neutralBtnClass}
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          aria-hidden="true"
        >
          <line
            x1="0"
            y1="5"
            x2="10"
            y2="5"
            stroke="currentColor"
            strokeWidth="1.1"
            shapeRendering="crispEdges"
          />
        </svg>
      </button>

      <button
        type="button"
        onClick={handleToggleMaximize}
        title={maximizeLabel}
        aria-label={maximizeLabel}
        data-testid="window-control-maximize"
        className={neutralBtnClass}
      >
        {maximized ? (
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M2.5 2.5V0.5H9.5V7.5H7.5"
              stroke="currentColor"
              strokeWidth="1.1"
              shapeRendering="crispEdges"
            />
            <rect
              x="0.5"
              y="2.5"
              width="7"
              height="7"
              stroke="currentColor"
              strokeWidth="1.1"
              shapeRendering="crispEdges"
            />
          </svg>
        ) : (
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="0.5"
              y="0.5"
              width="9"
              height="9"
              stroke="currentColor"
              strokeWidth="1.1"
              shapeRendering="crispEdges"
            />
          </svg>
        )}
      </button>

      <button
        type="button"
        onClick={onRequestClose}
        title={t("titlebar.windowClose")}
        aria-label={t("titlebar.windowClose")}
        data-testid="window-control-close"
        className="inline-flex h-full min-h-[36px] w-[46px] items-center justify-center text-text-secondary transition-colors outline-none hover:bg-danger-solid hover:text-danger-fg active:bg-danger-solid-hover active:text-danger-fg focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset"
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          aria-hidden="true"
        >
          <line
            x1="1"
            y1="1"
            x2="9"
            y2="9"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
          <line
            x1="9"
            y1="1"
            x2="1"
            y2="9"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}
