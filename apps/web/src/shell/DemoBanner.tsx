import { FlaskConical } from 'lucide-react';
import { isDemo, useSource } from '../state/source.ts';

/** Says plainly that the system on screen is made up, and how to see your own. */
export function DemoBanner() {
  const source = useSource((s) => s.source);
  if (!isDemo(source)) return null;
  return (
    <div
      role="note"
      className="flex items-center gap-3 border-b border-line bg-accent/10 px-4 py-2.5"
    >
      <FlaskConical size={16} aria-hidden className="shrink-0 text-accent" />
      <p className="m-0 min-w-0 flex-1">
        {source === 'demo' ? (
          <>
            This is <span className="font-semibold">Demo Shop</span>, a made-up system. To map your
            own, run <code className="text-text">systemscope serve</code> in your project.
          </>
        ) : (
          <>
            <span className="font-semibold">No SystemScope runner is answering</span>, so this is
            the demo, a made-up system. Start one in your project with{' '}
            <code className="text-text">systemscope serve</code> and open the link it prints.
          </>
        )}
      </p>
      {source === 'demo' && (
        <a
          href={window.location.pathname}
          className="shrink-0 rounded-md border border-line px-2.5 py-1 text-text-2 no-underline hover:border-line-strong hover:text-text"
        >
          Leave the demo
        </a>
      )}
    </div>
  );
}
