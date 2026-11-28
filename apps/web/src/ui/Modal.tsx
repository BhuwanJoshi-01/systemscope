import { type ReactNode, useEffect, useRef } from 'react';

/** A native modal dialog that opens while `open` is true. */
export function Modal({
  open,
  label,
  onClose,
  children,
}: {
  open: boolean;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (open && element && !element.open) element.showModal();
    if (!open && element?.open) element.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onClose={onClose}
      className="mx-auto mt-[18vh] w-[min(460px,calc(100vw-32px))] rounded-xl border border-line-strong bg-panel p-5 text-text shadow-2xl backdrop:bg-black/50"
    >
      {children}
    </dialog>
  );
}
