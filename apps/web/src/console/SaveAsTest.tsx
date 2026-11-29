import { additionEdit, type Endpoint } from '@systemscope/spec';
import { FlaskConical } from 'lucide-react';
import { useState } from 'react';
import { useWorkspace } from '../api/workspace.ts';
import { draftOf, useEdit } from '../edit/store.ts';
import type { Draft } from './draft.ts';
import { type TestKind, testFromDraft } from './save-test.ts';

const CHOICES: { kind: TestKind; title: string; detail: string }[] = [
  { kind: 'latency', title: 'Latency test', detail: 'Times this call against its budget.' },
  {
    kind: 'contract',
    title: 'Contract test',
    detail: 'Checks the answer matches the response schema.',
  },
];

/**
 * Turns the call just sent into a test in the manifest, as an unsaved edit: the same endpoint,
 * with what was entered, in this environment. Reviewed and saved like any other edit.
 */
export function SaveAsTest(props: {
  draft: Draft;
  endpoint: Endpoint | undefined;
  env: string | null;
}) {
  const { draft, endpoint, env } = props;
  const workspace = useWorkspace().data;
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<{ id: string; dropped: string[] }>();
  if (!draft.endpoint || !env || !workspace?.manifest || workspace.stale) return null;
  const manifest = workspace.manifest;

  const save = (kind: TestKind) => {
    const state = useEdit.getState();
    if (!state.editing) state.start(workspace.version);
    const current = draftOf(manifest, useEdit.getState().edits);
    const saved = testFromDraft(draft, kind, env, new Set(Object.keys(current?.tests ?? {})));
    if ('problem' in saved) return;
    useEdit
      .getState()
      .push(additionEdit(current, { path: ['tests', saved.id], value: saved.test }));
    setAdded({ id: saved.id, dropped: saved.dropped });
    setOpen(false);
  };
  const hasSchema = endpoint?.response?.schema !== undefined;
  const closeOnEscape = (event: { key: string }) => {
    if (event.key === 'Escape') setOpen(false);
  };

  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((now) => !now)}
        onKeyDown={closeOnEscape}
        className="flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-[12.5px] text-text-2 hover:border-line-strong hover:text-text"
      >
        <FlaskConical size={13} aria-hidden />
        Save as test
      </button>
      {open ? (
        <div className="absolute right-0 top-full z-10 mt-1 w-72 rounded-lg border border-line bg-panel p-1 shadow-lg">
          {CHOICES.map((choice) => {
            const disabled = choice.kind === 'contract' && !hasSchema;
            return (
              <button
                key={choice.kind}
                type="button"
                disabled={disabled}
                onClick={() => save(choice.kind)}
                onKeyDown={closeOnEscape}
                className="block w-full rounded-md px-2.5 py-1.5 text-left hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="block text-[12.5px] text-text">{choice.title}</span>
                <span className="block text-[11.5px] text-text-3">
                  {disabled ? 'Needs a response schema on the endpoint.' : choice.detail}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {added ? (
        <p
          role="status"
          className="absolute right-0 top-full z-0 mt-1 w-80 text-right text-[11.5px] text-text-3"
        >
          Added <code className="text-text-2">tests.{added.id}</code> as an unsaved change: review
          it and save from the top bar.
          {added.dropped.length > 0
            ? ` Left out ${added.dropped.join(', ')}: a test signs in with an auth profile instead.`
            : ''}
        </p>
      ) : null}
    </div>
  );
}
