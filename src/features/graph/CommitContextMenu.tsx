import { FolderGit2, RotateCcw, Undo2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n";

export interface CommitContextTarget {
  oid: string;
  shortOid: string;
  subject: string;
}

interface CommitContextMenuProps {
  target: CommitContextTarget;
  x: number;
  y: number;
  onClose: () => void;
  onCherryPick: (oid: string) => void;
  onRevert: (oid: string) => void;
  onCreateWorktree?: (oid: string) => void;
}

const MENU_MARGIN = 8;

export function CommitContextMenu({
  target,
  x,
  y,
  onClose,
  onCherryPick,
  onRevert,
  onCreateWorktree,
}: CommitContextMenuProps) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [position, setPosition] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    const maxLeft = Math.max(MENU_MARGIN, window.innerWidth - rect.width - MENU_MARGIN);
    const maxTop = Math.max(MENU_MARGIN, window.innerHeight - rect.height - MENU_MARGIN);
    setPosition({
      left: Math.min(Math.max(MENU_MARGIN, x), maxLeft),
      top: Math.min(Math.max(MENU_MARGIN, y), maxTop),
    });
  }, [x, y, target.oid]);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const first = menu.querySelector<HTMLButtonElement>('[role="menuitem"]');
    first?.focus();

    const close = () => onCloseRef.current();
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key === "Tab") {
        close();
        return;
      }
      const items = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[(current + 1 + items.length) % items.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[(current - 1 + items.length) % items.length]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };
    const onScroll = () => close();
    const onResize = () => close();
    const onBlur = () => close();

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const run = (action: (oid: string) => void) => {
    action(target.oid);
    onClose();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t("graph.menu.actionsAria", { sha: target.shortOid })}
      style={{ left: position.left, top: position.top }}
      className="fixed z-[70] w-60 overflow-hidden rounded-lg border border-border-strong bg-popover py-1 text-xs text-text shadow-2xl"
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="border-b border-border px-3 py-2">
        <div className="font-mono text-caption text-accent-text">{target.shortOid}</div>
        <div className="mt-0.5 truncate text-caption text-text-muted" title={target.subject}>
          {target.subject || t("common.noCommitMessage")}
        </div>
      </div>
      <button
        type="button"
        role="menuitem"
        onClick={() => run(onCherryPick)}
        className="flex w-full items-start gap-2 px-3 py-2 text-left outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-focus-ring focus:ring-inset"
      >
        <Undo2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-icon" />
        <span>
          <span className="block font-medium text-text-strong">{t("graph.detail.cherryPick")}</span>
          <span className="mt-0.5 block text-micro text-text-faint">
            {t("graph.menu.cherryPickDesc")}
          </span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => run(onRevert)}
        className="flex w-full items-start gap-2 px-3 py-2 text-left outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-danger-icon focus:ring-inset"
      >
        <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
        <span>
          <span className="block font-medium text-text-strong">{t("graph.detail.revert")}</span>
          <span className="mt-0.5 block text-micro text-text-faint">
            {t("graph.menu.revertDesc")}
          </span>
        </span>
      </button>
      {onCreateWorktree && (
        <button
          type="button"
          role="menuitem"
          onClick={() => run(onCreateWorktree)}
          className="flex w-full items-start gap-2 border-t border-border px-3 py-2 text-left outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-info-icon focus:ring-inset"
        >
          <FolderGit2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-info-icon" />
          <span>
            <span className="block font-medium text-text-strong">{t("graph.menu.createWorktree")}</span>
            <span className="mt-0.5 block text-micro text-text-faint">
              {t("graph.menu.createWorktreeDesc")}
            </span>
          </span>
        </button>
      )}
    </div>
  );
}
