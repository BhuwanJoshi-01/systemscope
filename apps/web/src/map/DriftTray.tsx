import type { Graph } from '@systemscope/spec';
import { Panel } from '@xyflow/react';
import { Copy, RefreshCw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useDrift } from '../api/drift.ts';
import { type TrayItem, trayCount, traySections } from './drift.ts';

const DOT: Record<TrayItem['severity'], string> = {
  error: 'var(--err)',
  warning: 'var(--warn)',
  info: 'var(--text-3)',
};

type Paste = NonNullable<TrayItem['paste']>;

/** Copies an item's line for the manifest, and says so for a moment. */
function CopyLine(props: { paste: Paste; onDone: (copied: boolean) => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={`Copy the line that goes under ${props.paste.under} in ${props.paste.file}`}
      className="flex shrink-0 items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-[11.5px] text-text-2 hover:border-line-strong hover:text-text"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(props.paste.yaml);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
          props.onDone(true);
        } catch {
          props.onDone(false);
        }
      }}
    >
      <Copy size={11} aria-hidden />
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** Says where the last copied line goes, or shows it when the browser would not copy it. */
function PasteHint(props: { last: { paste: Paste; copied: boolean } | undefined }) {
  const { last } = props;
  const code = 'text-text-2';
  if (!last) {
    return (
      <>
        Copy a line, then add it to the manifest. <code className={code}>systemscope check</code>{' '}
        reports the same list in CI.
      </>
    );
  }
  const where = (
    <>
      under <code className={code}>{last.paste.under}</code> in{' '}
      <code className={code}>{last.paste.file}</code>
    </>
  );
  if (last.copied) return <>Copied. Paste it {where}.</>;
  return (
    <>
      The browser blocked copying. Add this line {where}:
      <code className="mt-1 block select-all break-all font-mono text-text-2">
        {last.paste.yaml}
      </code>
    </>
  );
}

/**
 * Where the map and the code differ: routes and calls the map lacks, endpoints the code no longer
 * has, and code that moved. Read-only for now: each line copies what to add to the manifest, and
 * clicking one selects its part. Hidden when the map matches the code.
 */
export function DriftTray(props: { graph: Graph; onSelect: (node: string) => void }) {
  const { graph, onSelect } = props;
  const drift = useDrift(true);
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState<{ paste: Paste; copied: boolean }>();
  const chip = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const sections = useMemo(
    () =>
      traySections(
        drift.data?.items ?? [],
        (ref) => graph.endpoints.get(ref)?.endpoint,
        drift.data?.manifestDir,
      ),
    [drift.data, graph],
  );

  // Focus follows the tray: into it when it opens, back to the chip when it closes.
  useEffect(() => {
    if (open) {
      opened.current = true;
      close.current?.focus();
    } else if (opened.current) {
      chip.current?.focus();
    }
  }, [open]);

  const count = trayCount(sections);
  if (count.total === 0) return null;
  const differences = `${count.total} ${count.total === 1 ? 'difference' : 'differences'}`;
  return (
    <Panel position="top-right" className="!m-3">
      {open ? (
        <section
          aria-label="Differences from the code"
          className="flex max-h-[min(60vh,560px)] w-[380px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border border-line bg-panel text-[12.5px] shadow-lg"
          data-testid="drift-tray"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            setOpen(false);
          }}
        >
          <header className="flex items-center gap-1 border-b border-line py-1.5 pr-1.5 pl-3">
            <h2 className="m-0 flex-1 text-[13px] font-semibold text-text">
              Differences from the code
            </h2>
            <button
              type="button"
              className="flex items-center gap-1 rounded-md px-2 py-1 text-text-3 hover:bg-raised hover:text-text disabled:opacity-60"
              disabled={drift.scanning}
              onClick={() => void drift.scanAgain()}
            >
              <RefreshCw
                size={12}
                aria-hidden
                className={drift.scanning ? 'motion-safe:animate-spin' : ''}
              />
              {drift.scanning ? 'Scanning…' : 'Scan again'}
            </button>
            <button
              ref={close}
              type="button"
              aria-label="Close"
              className="rounded-md p-1.5 text-text-3 hover:bg-raised hover:text-text"
              onClick={() => setOpen(false)}
            >
              <X size={14} aria-hidden />
            </button>
          </header>
          <div className="overflow-y-auto">
            {sections.map((section) => (
              <div key={section.title} className="border-b border-line last:border-b-0">
                <h3 className="m-0 px-3 pt-2.5 text-[12.5px] font-medium text-text-2">
                  {section.title} <span className="text-text-3">{section.items.length}</span>
                </h3>
                <p className="m-0 px-3 pb-1.5 text-[11.5px] text-text-3">{section.hint}</p>
                <ul className="m-0 list-none p-0">
                  {section.items.map((item) => (
                    <li
                      key={item.key}
                      className="flex items-start gap-2 px-3 py-1.5 focus-within:bg-raised hover:bg-raised"
                    >
                      <button
                        type="button"
                        title={item.message}
                        disabled={!item.node}
                        className="flex min-w-0 flex-1 items-start gap-2 text-left focus-visible:outline-none disabled:cursor-default"
                        onClick={() => item.node && onSelect(item.node)}
                      >
                        <span
                          aria-hidden
                          className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ background: DOT[item.severity] }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-mono text-[12px] text-text">
                            {item.label}
                          </span>
                          {item.at ? (
                            <span className="block truncate text-[11.5px] text-text-3">
                              {item.at}
                            </span>
                          ) : null}
                        </span>
                      </button>
                      {item.paste ? (
                        <CopyLine
                          paste={item.paste}
                          onDone={(copied) => item.paste && setLast({ paste: item.paste, copied })}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <footer
            aria-live="polite"
            className="border-t border-line px-3 py-2 text-[11.5px] text-text-3"
          >
            <PasteHint last={last} />
          </footer>
        </section>
      ) : (
        <button
          ref={chip}
          type="button"
          className="flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1.5 text-[12.5px] text-text-2 shadow-md hover:border-line-strong hover:text-text"
          onClick={() => setOpen(true)}
          data-testid="drift-chip"
        >
          <span
            aria-hidden
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: count.errors > 0 ? 'var(--err)' : 'var(--warn)' }}
          />
          <span>
            <span className="tabular-nums text-text">{differences}</span> from the code
          </span>
        </button>
      )}
    </Panel>
  );
}
