import { useEffect, useRef, type ReactNode, type FormEvent } from "react";
import { X } from "lucide-react";
import { useI18n } from "@/i18n";

export const field =
  "mt-1.5 block w-full rounded-md border border-input-border bg-input-bg px-3 py-2 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring";

export function ActionDialog({
  title,
  submit,
  onClose,
  onSubmit,
  children,
  pending = false,
  danger = false,
}: {
  title: string;
  submit: string;
  onClose: () => void;
  onSubmit: (form: FormData) => void;
  children: ReactNode;
  pending?: boolean;
  danger?: boolean;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>("input[type=text]")?.select();
    return () => dialog.close();
  }, []);
  function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending) onSubmit(new FormData(event.currentTarget));
  }
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) onClose();
      }}
      className="m-auto w-[430px] rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl"
    >
      <form onSubmit={handle}>
        <header className="flex items-center justify-between border-b border-border bg-chrome px-5 py-4">
          <h2 className="text-sm font-semibold text-text-strong">{title}</h2>
          <button
            type="button"
            disabled={pending}
            aria-label={t("common.closeDialog")}
            onClick={onClose}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
          >
            <X size={15} />
          </button>
        </header>
        <fieldset disabled={pending} className="min-w-0 space-y-4 p-5">
          {children}
        </fieldset>
        <footer className="flex justify-end gap-2 border-t border-border bg-chrome px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="rounded-md px-3 py-2 text-text-secondary hover:bg-hover hover:text-text-strong"
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={pending}
            className={`rounded-md px-3 py-2 font-semibold disabled:opacity-60 ${danger ? "bg-danger-solid text-danger-fg hover:bg-danger-solid-hover" : "bg-accent text-accent-fg hover:bg-accent-hover"}`}
          >
            {pending ? t("sync.working") : submit}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
