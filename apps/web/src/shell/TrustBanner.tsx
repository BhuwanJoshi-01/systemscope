import type { TrustPayload } from '@systemscope/spec';
import { ShieldQuestion } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { describeReach, useSetTrust } from '../api/trust.ts';

function List({ title, items, mono = true }: { title: string; items: string[]; mono?: boolean }) {
  if (items.length === 0) return null;
  return (
    <section className="mt-4">
      <h3 className="m-0 mb-1.5 text-[12.5px] font-semibold text-text-2">{title}</h3>
      <ul className="m-0 list-none space-y-0.5 p-0">
        {items.map((item) => (
          <li key={item} className={mono ? 'font-mono text-[12px]' : ''}>
            {item}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Shown until the person trusts the workspace. Nothing is called and no secret is read before
 * that; the dialog lists exactly what trusting allows.
 */
export function TrustBanner({ trust }: { trust: TrustPayload }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const setTrust = useSetTrust();

  useEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    if (!open && element?.open) element.close();
  }, [open]);

  if (trust.trusted) return null;
  const { reach } = trust;
  return (
    <section
      aria-label="Workspace trust"
      className="flex items-center gap-3 border-b border-line bg-warn/10 px-4 py-2.5"
    >
      <ShieldQuestion size={16} aria-hidden className="shrink-0 text-warn" />
      <p className="m-0 min-w-0 flex-1">
        <span className="font-semibold">
          SystemScope has not called anything for this workspace yet.
        </span>{' '}
        <span className="text-text-2">
          Trusting it lets SystemScope reach {describeReach(reach)} named in its manifest.
        </span>
      </p>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="shrink-0 rounded-md border border-line px-2.5 py-1 text-text-2 hover:border-line-strong hover:text-text"
      >
        Review and trust
      </button>
      <dialog
        ref={dialog}
        aria-label="Trust this workspace"
        onClose={() => setOpen(false)}
        className="mx-auto mt-[10vh] w-[min(560px,calc(100vw-32px))] rounded-xl border border-line-strong bg-panel p-5 text-text shadow-2xl backdrop:bg-black/50"
      >
        <h2 className="m-0 text-[15px] font-semibold">Trust this workspace?</h2>
        <p className="mb-0 mt-1.5 text-text-2">
          Only trust manifests you wrote or reviewed. Once trusted, SystemScope may call these
          addresses and read these files and variables to fill in secrets. It asks again if the
          manifest adds anything new or moves its project folder.
        </p>
        <List title="Project folder, where it reads files" items={[reach.projectRoot]} />
        <List title="Addresses it may call" items={reach.hosts} />
        <List title="Addresses that come from a secret" items={reach.hiddenAddresses} />
        <List title="Files it may read" items={reach.files} />
        <List title="Environment variables it may read" items={reach.envVars} />
        {setTrust.error && (
          <p role="alert" className="mb-0 mt-4 text-err">
            {setTrust.error.message}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md border border-line px-3 py-1.5 text-text-2 hover:text-text"
          >
            Not now
          </button>
          <button
            type="button"
            disabled={setTrust.isPending}
            onClick={() => setTrust.mutate(true, { onSuccess: () => setOpen(false) })}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-text disabled:opacity-50"
          >
            Trust this workspace
          </button>
        </div>
      </dialog>
    </section>
  );
}
