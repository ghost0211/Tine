import { useEffect, useRef, type ReactNode, type FormEvent } from "react";
import { X } from "lucide-react";

export const field =
  "mt-1.5 block w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-emerald-500";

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
      className="m-auto w-[430px] rounded-xl border border-slate-700 bg-[var(--tine-panel)] text-xs text-slate-200 shadow-2xl backdrop:bg-black/60"
    >
      <form onSubmit={handle}>
        <header className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <h2 className="text-sm font-semibold text-white">{title}</h2>
          <button
            type="button"
            disabled={pending}
            aria-label="Close dialog"
            onClick={onClose}
            className="rounded p-1 hover:bg-slate-800"
          >
            <X size={15} />
          </button>
        </header>
        <fieldset disabled={pending} className="min-w-0 space-y-4 p-5">
          {children}
        </fieldset>
        <footer className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="rounded-md px-3 py-2 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={pending}
            className={`rounded-md px-3 py-2 font-semibold disabled:opacity-60 ${danger ? "bg-rose-600 text-white hover:bg-rose-500" : "bg-emerald-400 text-slate-950 hover:bg-emerald-300"}`}
          >
            {pending ? "Working…" : submit}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
