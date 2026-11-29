import type { Diagnostic, EditPreview } from '@systemscope/spec';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type EditFailure, previewEdits, saveEdits } from '../api/edit.ts';
import { WORKSPACE_KEY } from '../api/workspace.ts';
import { Modal } from '../ui/Modal.tsx';
import { type DiffLine, diffLines, hunks } from './diff.ts';
import { useEdit } from './store.ts';

type Step =
  | { kind: 'loading' }
  | { kind: 'ready'; preview: EditPreview }
  | { kind: 'saving'; preview: EditPreview }
  | { kind: 'failed'; failure: EditFailure; preview?: EditPreview }
  | { kind: 'conflict'; failure: EditFailure };

const isFailure = (body: unknown): body is EditFailure =>
  typeof body === 'object' && body !== null && 'error' in body;

const LINE: Record<DiffLine['kind'], string> = {
  same: 'text-text-2',
  removed: 'bg-[color-mix(in_srgb,var(--err)_14%,transparent)] text-text',
  added: 'bg-[color-mix(in_srgb,var(--ok)_14%,transparent)] text-text',
};
const SIGN: Record<DiffLine['kind'], string> = { same: ' ', removed: '−', added: '+' };

function FileDiff({ file, before, after }: EditPreview['files'][number]) {
  const shown = hunks(diffLines(before, after));
  return (
    <section className="overflow-hidden rounded-lg border border-line">
      <h3 className="m-0 border-b border-line bg-raised px-3 py-1.5 font-mono text-[12px] font-normal text-text-2">
        {file}
      </h3>
      <div className="overflow-x-auto font-mono text-[12px] leading-[1.6]">
        {shown.map((hunk) => (
          <div
            key={`${hunk[0]?.old}-${hunk[0]?.new}`}
            className="border-b border-line last:border-b-0"
          >
            {hunk.map((line) => (
              <div
                key={`${line.kind}-${line.old}-${line.new}`}
                className={`flex ${LINE[line.kind]}`}
              >
                <span className="w-10 shrink-0 select-none pr-2 text-right text-text-3 tabular-nums">
                  {line.old ?? ''}
                </span>
                <span className="w-10 shrink-0 select-none pr-2 text-right text-text-3 tabular-nums">
                  {line.new ?? ''}
                </span>
                <span aria-hidden className="w-4 shrink-0 select-none text-text-3">
                  {SIGN[line.kind]}
                </span>
                <span className="sr-only">{line.kind === 'same' ? '' : `${line.kind}: `}</span>
                <span className="whitespace-pre pr-3">{line.text}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function Problems({ problems }: { problems: Diagnostic[] }) {
  return (
    <ul className="m-0 list-none space-y-1.5 p-0">
      {problems.map((problem) => (
        <li
          key={`${problem.code}-${problem.path.join('.')}-${problem.message}`}
          className="text-[12.5px]"
        >
          <span className="text-err">{problem.message}</span>{' '}
          <span className="font-mono text-text-3">
            {problem.code}
            {problem.line ? ` · line ${problem.line}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Saving: the changes, file by file, as they will be written, then the save itself. Errors from
 * the runner are shown as it wrote them. When someone else changed the same things meanwhile,
 * the person chooses whose version wins.
 */
export function SaveDialog(props: { open: boolean; onClose: () => void }) {
  const { open, onClose } = props;
  const base = useEdit((s) => s.base);
  const edits = useEdit((s) => s.edits);
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const client = useQueryClient();

  useEffect(() => {
    if (!open || !base || edits.length === 0) return;
    let live = true;
    setStep({ kind: 'loading' });
    previewEdits({ baseVersion: base, edits })
      .then(({ status, body }) => {
        if (!live) return;
        if (status === 409 && isFailure(body)) setStep({ kind: 'conflict', failure: body });
        else if (isFailure(body)) setStep({ kind: 'failed', failure: body });
        else setStep({ kind: 'ready', preview: body });
      })
      .catch(
        (error: Error) => live && setStep({ kind: 'failed', failure: { error: error.message } }),
      );
    return () => {
      live = false;
    };
  }, [open, base, edits]);

  const save = async (preview: EditPreview) => {
    if (!base) return;
    setStep({ kind: 'saving', preview });
    try {
      const { status, body } = await saveEdits({ baseVersion: base, edits });
      if (status === 409 && isFailure(body)) setStep({ kind: 'conflict', failure: body });
      else if (isFailure(body)) setStep({ kind: 'failed', failure: body, preview });
      else {
        useEdit.getState().saved(body.version);
        await client.invalidateQueries({ queryKey: WORKSPACE_KEY });
        onClose();
      }
    } catch (error) {
      setStep({ kind: 'failed', failure: { error: (error as Error).message }, preview });
    }
  };

  const preview = 'preview' in step ? step.preview : undefined;
  const count = `${edits.length} ${edits.length === 1 ? 'change' : 'changes'}`;
  return (
    <Modal open={open} label="Save changes" onClose={onClose} wide>
      <div className="flex max-h-[80vh] flex-col gap-3">
        <header>
          <h2 className="m-0 text-[16px] font-semibold">Save changes</h2>
          <p className="m-0 mt-0.5 text-text-3">
            {preview
              ? `${count} to ${preview.files.map((f) => f.file).join(', ') || 'no file: they cancel out'}.`
              : `${count}.`}
          </p>
        </header>

        {step.kind === 'loading' && <p className="m-0 text-text-3">Working out what changes…</p>}

        {step.kind === 'conflict' && (
          <div className="rounded-lg border border-warn/50 bg-warn/10 p-3 text-[13px]">
            <p className="m-0 font-medium text-text">Someone else changed this while you edited.</p>
            {(step.failure.conflicts ?? []).length > 0 ? (
              <p className="m-0 mt-1 text-text-2">
                Both of you changed{' '}
                {(step.failure.conflicts ?? []).map((path) => (
                  <code key={path.join('.')} className="mr-1 text-text">
                    {path.join('.')}
                  </code>
                ))}
              </p>
            ) : (
              <p className="m-0 mt-1 text-text-2">{step.failure.error}</p>
            )}
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                className="rounded-md bg-accent px-3 py-1.5 text-[12.5px] font-medium text-accent-text"
                onClick={() => {
                  // Mine win: the edits are planned again on top of their version, which shows the diff anew.
                  if (step.failure.version) useEdit.getState().rebase(step.failure.version);
                }}
              >
                Keep mine
              </button>
              <button
                type="button"
                className="rounded-md border border-line px-3 py-1.5 text-[12.5px] text-text-2 hover:text-text"
                onClick={() => {
                  useEdit.getState().discard();
                  if (step.failure.version) useEdit.getState().rebase(step.failure.version);
                  onClose();
                }}
              >
                Use theirs
              </button>
            </div>
          </div>
        )}

        {step.kind === 'failed' && (
          <div role="alert" className="rounded-lg border border-err/50 bg-err/10 p-3 text-[13px]">
            <p className="m-0 font-medium text-text">{step.failure.error}</p>
            {step.failure.problems && (
              <div className="mt-2">
                <Problems problems={step.failure.problems} />
              </div>
            )}
          </div>
        )}

        {preview && preview.problems.length > 0 && step.kind !== 'failed' && (
          <div className="rounded-lg border border-err/50 bg-err/10 p-3 text-[13px]">
            <p className="m-0 mb-2 font-medium text-text">
              These changes would leave the manifest with errors, so they cannot be saved yet.
            </p>
            <Problems problems={preview.problems} />
          </div>
        )}

        {preview && (
          <div className="min-h-0 space-y-3 overflow-y-auto">
            {preview.files.map((file) => (
              <FileDiff key={file.file} {...file} />
            ))}
          </div>
        )}

        <footer className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            className="rounded-md border border-line px-3 py-1.5 text-text-2 hover:text-text"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!preview || preview.problems.length > 0 || step.kind === 'saving'}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-text disabled:opacity-50"
            onClick={() => preview && void save(preview)}
          >
            {step.kind === 'saving' ? 'Saving…' : 'Save'}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
