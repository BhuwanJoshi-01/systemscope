import type { WorkspacePayload } from '@systemscope/spec';
import { Pencil, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { SaveDialog } from './SaveDialog.tsx';
import { useEdit } from './store.ts';

const typing = (target: EventTarget | null) =>
  (target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]') !==
  null;

/**
 * Edit mode in the top bar: a button to start, then the count of unsaved changes with undo,
 * discard and save. E starts and ends it, Ctrl+Z undoes, Ctrl+S saves. Only a runner can write
 * the files, so it is not offered without one, or while the file on disk has errors.
 */
export function EditControls(props: {
  workspace: WorkspacePayload | undefined;
  available: boolean;
}) {
  const { workspace, available } = props;
  const editing = useEdit((s) => s.editing);
  const edits = useEdit((s) => s.edits);
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const state = useEdit.getState();
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === 's' && state.editing) {
        event.preventDefault();
        if (state.edits.length > 0) setSaving(true);
        return;
      }
      if (typing(event.target) || event.altKey) return;
      if (mod && key === 'z' && !event.shiftKey && state.editing) {
        event.preventDefault();
        state.undo();
      } else if (!mod && key === 'e') {
        if (!state.editing && available && workspace) state.start(workspace.version);
        else if (state.editing && state.edits.length === 0) state.stop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [available, workspace]);

  if (!available && !editing) return null;
  if (!editing) {
    return (
      <button
        type="button"
        aria-keyshortcuts="E"
        title="Edit the map (E)"
        onClick={() => workspace && useEdit.getState().start(workspace.version)}
        className="flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 text-text-2 hover:border-line-strong hover:text-text"
      >
        <Pencil size={14} aria-hidden />
        Edit
      </button>
    );
  }

  const count =
    edits.length === 0
      ? 'No changes yet'
      : `${edits.length} unsaved ${edits.length === 1 ? 'change' : 'changes'}`;
  return (
    <fieldset
      aria-label="Editing the map"
      className="m-0 flex h-8 min-w-0 items-center gap-1 rounded-md border border-accent/60 bg-accent/10 py-0 pl-2.5 pr-0.5 text-[12.5px]"
    >
      {discarding ? (
        <>
          <span className="pr-1 text-text">
            Discard {edits.length} {edits.length === 1 ? 'change' : 'changes'}?
          </span>
          <button
            type="button"
            className="rounded px-2 py-1 font-medium text-err hover:bg-raised"
            onClick={() => {
              useEdit.getState().discard();
              setDiscarding(false);
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 text-text-2 hover:bg-raised hover:text-text"
            onClick={() => setDiscarding(false)}
          >
            Keep
          </button>
        </>
      ) : (
        <>
          <span className="pr-1 text-text-2 tabular-nums" aria-live="polite">
            {count}
          </span>
          <button
            type="button"
            aria-label="Undo the last change"
            aria-keyshortcuts="Control+Z Meta+Z"
            title="Undo (Ctrl+Z)"
            disabled={edits.length === 0}
            onClick={() => useEdit.getState().undo()}
            className="grid h-7 w-7 place-items-center rounded text-text-2 hover:bg-raised hover:text-text disabled:opacity-40"
          >
            <Undo2 size={14} aria-hidden />
          </button>
          {edits.length > 0 ? (
            <>
              <button
                type="button"
                className="rounded px-2 py-1 text-text-2 hover:bg-raised hover:text-text"
                onClick={() => setDiscarding(true)}
              >
                Discard
              </button>
              <button
                type="button"
                aria-keyshortcuts="Control+S Meta+S"
                title="Save (Ctrl+S)"
                className="rounded bg-accent px-2.5 py-1 font-medium text-accent-text"
                onClick={() => setSaving(true)}
              >
                Save
              </button>
            </>
          ) : (
            <button
              type="button"
              title="Stop editing (E)"
              className="rounded px-2.5 py-1 text-text-2 hover:bg-raised hover:text-text"
              onClick={() => useEdit.getState().stop()}
            >
              Done
            </button>
          )}
        </>
      )}
      <SaveDialog open={saving} onClose={() => setSaving(false)} />
    </fieldset>
  );
}
