import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface FileContextMenuItem {
  id: string;
  label: string;
  description?: string;
  icon: ReactNode;
  disabledReason?: string | null;
  danger?: boolean;
  onSelect: () => void;
}

interface FileContextMenuProps {
  title: string;
  subtitle?: string | null;
  items: FileContextMenuItem[];
  x: number;
  y: number;
  onClose: () => void;
}

const MENU_MARGIN = 8;

export function FileContextMenu({
  title,
  subtitle,
  items,
  x,
  y,
  onClose,
}: FileContextMenuProps) {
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
  }, [x, y, title, subtitle, items.length]);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const firstEnabled = menu.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not([disabled])',
    );
    const first = firstEnabled ?? menu.querySelector<HTMLButtonElement>('[role="menuitem"]');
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
      const allItems = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
      if (allItems.length === 0) return;
      const enabledItems = allItems.filter((item) => !item.disabled);
      const candidates = enabledItems.length > 0 ? enabledItems : allItems;
      const current = candidates.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        candidates[(current + 1 + candidates.length) % candidates.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        candidates[(current - 1 + candidates.length) % candidates.length]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        candidates[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        candidates[candidates.length - 1]?.focus();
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

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={title}
      style={{ left: position.left, top: position.top }}
      className="fixed z-[80] w-72 max-w-[calc(100vw-16px)] overflow-hidden rounded-lg border border-border-strong bg-popover py-1 text-xs text-text shadow-2xl"
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="border-b border-border px-3 py-2">
        <div className="truncate font-mono text-caption text-accent-text" title={title}>
          {title}
        </div>
        {subtitle && (
          <div className="mt-0.5 truncate text-caption text-text-muted" title={subtitle}>
            {subtitle}
          </div>
        )}
      </div>
      {items.map((item) => {
        const disabled = Boolean(item.disabledReason);
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={disabled}
            title={disabled ? item.disabledReason ?? undefined : item.description}
            onClick={() => {
              if (disabled) return;
              item.onSelect();
              onClose();
            }}
            className={`flex w-full items-start gap-2 px-3 py-2 text-left outline-none focus:bg-hover focus:ring-1 focus:ring-focus-ring focus:ring-inset ${
              disabled
                ? "cursor-not-allowed text-text-disabled"
                : item.danger
                  ? "hover:bg-danger-soft"
                  : "hover:bg-hover"
            }`}
          >
            <span
              className={`mt-0.5 shrink-0 ${
                disabled ? "text-text-disabled" : item.danger ? "text-danger-icon" : "text-accent-icon"
              }`}
            >
              {item.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className={`block font-medium ${disabled ? "text-text-disabled" : "text-text-strong"}`}>{item.label}</span>
              <span
                className={`mt-0.5 block text-micro ${
                  disabled ? "text-text-disabled" : "text-text-faint"
                }`}
              >
                {disabled ? item.disabledReason : item.description}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
