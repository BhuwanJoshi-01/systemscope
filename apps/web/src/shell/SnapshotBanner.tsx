import type { SnapshotOmission } from '@systemscope/spec';
import { Camera } from 'lucide-react';
import { pageSnapshot } from '../snapshot/snapshot.ts';
import { useSource } from '../state/source.ts';

/** What an export left out, in a sentence. */
export function omissionText(omitted: readonly SnapshotOmission[]): string | undefined {
  const addresses = omitted.includes('addresses');
  const issues = omitted.includes('issues');
  if (addresses && issues) return 'Environment addresses and issues were left out.';
  if (addresses) return 'Environment addresses were left out.';
  if (issues) return 'Issues were left out.';
  return undefined;
}

/** Says plainly that the map on screen is an exported copy that calls nothing. */
export function SnapshotBanner({ name }: { name: string | undefined }) {
  const source = useSource((s) => s.source);
  if (source !== 'snapshot') return null;
  const reading = pageSnapshot();
  const left = reading?.ok ? omissionText(reading.snapshot.omitted) : undefined;
  return (
    <div
      role="note"
      className="flex items-center gap-3 border-b border-line bg-accent/10 px-4 py-2.5"
    >
      <Camera size={16} aria-hidden className="shrink-0 text-accent" />
      <p className="m-0 min-w-0 flex-1">
        A snapshot of the {name ? <span className="font-semibold">{name}</span> : null} map,
        exported with <code className="text-text">systemscope export static</code>: it shows the
        system as described, and calls nothing.{left ? ` ${left}` : ''} To call and test it, run{' '}
        <code className="text-text">systemscope serve</code> in its project.
      </p>
    </div>
  );
}
