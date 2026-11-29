import { type FormEvent, useState } from 'react';
import { useTests } from '../state/tests.ts';
import { Modal } from '../ui/Modal.tsx';

const field =
  'h-8 w-full rounded-md border border-line bg-bg px-2.5 text-text placeholder:text-text-3 focus:border-accent focus:outline-none';

/** The runner's questions before it runs tests: calls that change data, and locked environments. */
export function TestGuards() {
  const pending = useTests((s) => s.pending);
  const dismiss = useTests((s) => s.dismiss);
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string>();
  const question = pending?.request.flow ? 'Run this flow?' : 'Run these tests?';

  async function unlock(event: FormEvent) {
    event.preventDefault();
    const why = await useTests.getState().unlock(typed);
    setProblem(why);
    if (!why) setTyped('');
  }

  return (
    <>
      <Modal open={pending?.kind === 'confirm'} label={question} onClose={dismiss}>
        <h2 className="m-0 text-[15px] font-semibold">{question}</h2>
        <p className="mb-0 mt-1.5 text-text-2">
          {pending?.kind === 'confirm' ? pending.reason : ''}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={dismiss}
            className="rounded-md border border-line px-3 py-1.5 text-text-2 hover:text-text"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void useTests.getState().confirm()}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-text"
          >
            Run them
          </button>
        </div>
      </Modal>

      <Modal
        open={pending?.kind === 'unlock'}
        label={`Unlock ${pending?.kind === 'unlock' ? pending.env : ''}?`}
        onClose={() => {
          setProblem(undefined);
          setTyped('');
          dismiss();
        }}
      >
        <form onSubmit={unlock}>
          <h2 className="m-0 text-[15px] font-semibold">
            Unlock {pending?.kind === 'unlock' ? pending.env : ''}?
          </h2>
          <p className="mb-0 mt-1.5 text-text-2">
            This environment is locked so nothing reaches it by accident. Type its name to unlock it
            for 15 minutes.
          </p>
          <input
            aria-label="Environment name"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            className={`${field} mt-3 font-mono`}
          />
          {problem && (
            <p role="alert" className="mb-0 mt-2 text-err">
              {problem}
            </p>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={dismiss}
              className="rounded-md border border-line px-3 py-1.5 text-text-2 hover:text-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-text"
            >
              Unlock and run
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
