import type { Graph } from '@systemscope/spec';
import { Search } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { copyMapAsMermaid } from '../map/mermaid.ts';
import { PAGES, type PageId, useRoute } from '../router.ts';
import { usePalette } from '../state/palette.ts';
import { useSelection } from '../state/selection.ts';
import { useTheme } from '../state/theme.ts';
import { useToast } from '../state/toast.ts';
import { type PaletteEntry, pageForSelection, paletteEntries, searchPalette } from './search.ts';

const pathOf = (page: PageId) => PAGES.find((p) => p.id === page)?.path ?? '/';

/** Jump to any node, endpoint, connection, group or page, or run an action. */
export function CommandPalette({
  graph,
  title,
}: {
  graph: Graph | undefined;
  /** The system's name, for what the palette copies. */
  title: string | undefined;
}) {
  const setOpen = usePalette((s) => s.setOpen);
  const theme = useTheme((s) => s.theme);
  const toggleTheme = useTheme((s) => s.toggle);
  const say = useToast((s) => s.show);
  const select = useSelection((s) => s.select);
  const page = useRoute((s) => s.page);
  const navigate = useRoute((s) => s.navigate);
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();

  const entries = useMemo(() => paletteEntries(graph, theme), [graph, theme]);
  const results = useMemo(() => searchPalette(entries, query), [entries, query]);

  // Ctrl+K (⌘K on a Mac) opens and closes the palette from anywhere, even from inside a field.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const k = event.key.toLowerCase() === 'k';
      if (k && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        setOpen(!usePalette.getState().open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);

  // The native dialog traps focus, closes on Esc and puts the rest of the page behind a backdrop.
  // It follows the store directly rather than through a render, so a quick close-then-open
  // can never be merged into "no change" and leave the old dialog showing.
  useEffect(
    () =>
      usePalette.subscribe(({ open }) => {
        const element = dialog.current;
        if (!element) return;
        if (open && !element.open) element.showModal();
        else if (!open && element.open) element.close();
      }),
    [],
  );

  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);

  const choose = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    setOpen(false);
    const { action } = entry;
    if (action.type === 'toggle-theme') toggleTheme();
    else if (action.type === 'copy-mermaid') {
      if (graph) void copyMapAsMermaid(graph, title, say);
    } else if (action.type === 'navigate') navigate(pathOf(action.page));
    else {
      navigate(pathOf(pageForSelection(action.selection, page)));
      select(action.selection);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => (i + step + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(results[active]);
    }
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop mirrors Esc, which the dialog handles natively.
    <dialog
      ref={dialog}
      aria-label="Command palette"
      onClose={() => {
        // Every way of closing ends here (Esc, a choice, a backdrop click), so the next
        // opening always starts empty.
        setOpen(false);
        setQuery('');
        setActive(0);
      }}
      onClick={(event) => {
        if (event.target === dialog.current) setOpen(false);
      }}
      className="mx-auto mt-[12vh] w-[min(640px,calc(100vw-32px))] overflow-hidden rounded-xl border border-line-strong bg-panel p-0 text-text shadow-2xl backdrop:bg-black/50"
    >
      <div className="flex items-center gap-2 border-b border-line px-3">
        <Search size={16} aria-hidden className="shrink-0 text-text-3" />
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={results[active] ? `${listId}-${active}` : undefined}
          aria-label="Search nodes, endpoints, connections and pages"
          placeholder="Search nodes, endpoints, connections and pages"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          className="h-11 min-w-0 flex-1 bg-transparent text-[14px] text-text placeholder:text-text-3 focus:outline-none"
        />
        <kbd className="shrink-0 font-sans text-[11px] text-text-3">Esc</kbd>
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="Results"
        className="max-h-[50vh] overflow-auto p-1.5"
      >
        {results.map((entry, i) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: options are chosen with the keyboard from the search field (aria-activedescendant).
          <div
            key={entry.key}
            id={`${listId}-${i}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === active}
            onMouseMove={() => {
              if (i !== active) setActive(i);
            }}
            onClick={() => choose(entry)}
            className={`flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-1.5 ${
              i === active ? 'bg-raised' : ''
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{entry.title}</span>
              {entry.detail && (
                <span className="block truncate text-[12px] text-text-3">{entry.detail}</span>
              )}
            </span>
            <span className="shrink-0 text-[11.5px] text-text-3">{entry.hint}</span>
          </div>
        ))}
      </div>
      {results.length === 0 && (
        <p className="m-0 px-4 pb-5 pt-2 text-text-3">Nothing matches “{query.trim()}”.</p>
      )}
    </dialog>
  );
}
