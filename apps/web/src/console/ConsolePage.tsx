import type {
  BlockedPayload,
  ConfirmPayload,
  Graph,
  GraphEndpoint,
  Manifest,
  RunRecord,
} from '@systemscope/spec';
import { Copy, Plus, Send, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { sendJson } from '../api/client.ts';
import { useRun } from '../api/runs.ts';
import { useRoute } from '../router.ts';
import { useEnvironment } from '../state/environment.ts';
import { MethodBadge } from '../ui/parts.tsx';
import { curlFor } from './curl.ts';
import { callPayload, type Draft, draftFromEndpoint, EMPTY_DRAFT, type Row } from './draft.ts';
import { ResponseView } from './ResponseView.tsx';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const field =
  'h-8 w-full rounded-md border border-line bg-bg px-2.5 text-text placeholder:text-text-3 focus:border-accent focus:outline-none';

function Rows({
  label,
  rows,
  onChange,
}: {
  label: string;
  rows: Row[];
  onChange: (rows: Row[]) => void;
}) {
  const set = (index: number, part: Partial<Row>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...part } : row)));
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[12.5px] font-semibold text-text-2">{label}</legend>
      <div className="space-y-1.5">
        {rows.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place; the key must survive typing in the name field.
          <div key={index} className="flex gap-1.5">
            <input
              aria-label={`${label} name`}
              value={row.key}
              onChange={(e) => set(index, { key: e.target.value })}
              placeholder="name"
              className={`${field} w-2/5 font-mono text-[12.5px]`}
            />
            <input
              aria-label={`${label} value`}
              value={row.value}
              onChange={(e) => set(index, { value: e.target.value })}
              placeholder="value"
              className={`${field} font-mono text-[12.5px]`}
            />
            <button
              type="button"
              aria-label={`Remove ${row.key || 'this row'}`}
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-text-3 hover:bg-raised hover:text-text"
            >
              <X size={14} />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange([...rows, { key: '', value: '' }])}
          className="flex items-center gap-1 text-[12.5px] text-text-3 hover:text-text"
        >
          <Plus size={13} aria-hidden /> Add
        </button>
      </div>
    </fieldset>
  );
}

/** A native modal dialog that opens while `open` is true. */
function Modal({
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

/** Copies the run's request as a curl command; hidden values become shell variables. */
function CopyCurl({ run }: { run: RunRecord }) {
  const [copied, setCopied] = useState(false);
  const request = run.steps[0]?.request;
  if (!request) return null;
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(curlFor(request));
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-[12.5px] text-text-2 hover:border-line-strong hover:text-text"
    >
      <Copy size={13} aria-hidden />
      {copied ? 'Copied' : 'Copy as curl'}
    </button>
  );
}

type Pending =
  | { kind: 'confirm'; reason: string; confirmId: string; payload: Record<string, unknown> }
  | { kind: 'unlock'; env: string; payload: Record<string, unknown> };

/** Endpoints that can be called from the Console, grouped by the service that answers them. */
function callable(graph: Graph): [string, GraphEndpoint[]][] {
  const groups = new Map<string, GraphEndpoint[]>();
  for (const entry of graph.endpoints.values()) {
    if (!entry.endpoint.method || !entry.endpoint.path) continue;
    groups.set(entry.node, [...(groups.get(entry.node) ?? []), entry]);
  }
  return [...groups.entries()];
}

/** Call any endpoint, see the answer with its timings. Every guard of the runner applies. */
export function ConsolePage({ graph, manifest }: { graph: Graph; manifest: Manifest }) {
  const env = useEnvironment((s) => s.env);
  const search = useRoute((s) => s.search);
  const requested = search.get('endpoint') ?? '';
  const stored = useRun(search.get('run') ?? undefined);
  const [draft, setDraft] = useState<Draft>(
    () => draftFromEndpoint(graph, requested) ?? EMPTY_DRAFT,
  );
  const [run, setRun] = useState<RunRecord>();
  const [problem, setProblem] = useState<string>();
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<Pending>();
  const [typed, setTyped] = useState('');
  const [unlockProblem, setUnlockProblem] = useState<string>();

  // A "Try" link opens an endpoint here.
  useEffect(() => {
    const next = requested ? draftFromEndpoint(graph, requested) : undefined;
    if (next) setDraft(next);
  }, [requested, graph]);

  const groups = useMemo(() => callable(graph), [graph]);
  const environment = env ? manifest.environments?.[env] : undefined;
  const profiles = Object.keys({ ...(manifest.auth ?? {}), ...(environment?.auth ?? {}) });
  const endpoint = draft.endpoint ? graph.endpoints.get(draft.endpoint)?.endpoint : undefined;
  const choose = (ref: string) =>
    setDraft(
      ref
        ? (draftFromEndpoint(graph, ref) ?? EMPTY_DRAFT)
        : { ...EMPTY_DRAFT, node: groups[0]?.[0] ?? '' },
    );

  async function send(payload: Record<string, unknown>) {
    setSending(true);
    setProblem(undefined);
    try {
      const answer = await sendJson('POST', '/api/requests', payload);
      if (answer.status === 200) {
        setRun(answer.body as RunRecord);
      } else if (answer.status === 428) {
        const question = answer.body as ConfirmPayload;
        setPending({
          kind: 'confirm',
          reason: question.reason,
          confirmId: question.confirmId,
          payload,
        });
      } else if (answer.status === 403 && (answer.body as BlockedPayload).code === 'locked') {
        setTyped('');
        setUnlockProblem(undefined);
        setPending({ kind: 'unlock', env: String(payload.env), payload });
      } else {
        setProblem(
          (answer.body as { error?: string }).error ?? `The runner answered ${answer.status}.`,
        );
      }
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setSending(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!env) {
      setProblem('Add an environment to the manifest first: calls need an address to go to.');
      return;
    }
    const result = callPayload(draft, env);
    if ('problem' in result) setProblem(result.problem);
    else void send(result.payload);
  }

  async function unlockAndSend(event: FormEvent) {
    event.preventDefault();
    if (pending?.kind !== 'unlock') return;
    const answer = await sendJson('POST', '/api/unlock', { env: pending.env, name: typed });
    if (answer.status !== 200) {
      setUnlockProblem((answer.body as { error?: string }).error ?? 'That did not unlock it.');
      return;
    }
    const { payload } = pending;
    setPending(undefined);
    void send(payload);
  }

  const showBody = draft.body !== '' || !['GET', 'HEAD'].includes(endpoint?.method ?? draft.method);
  return (
    <div className="grid h-full grid-cols-[minmax(340px,440px)_1fr] overflow-hidden">
      <form onSubmit={onSubmit} className="space-y-4 overflow-auto border-r border-line p-4">
        <h1 className="m-0 text-[15px] font-semibold">Console</h1>
        <label className="block">
          <span className="mb-1 block text-[12.5px] font-semibold text-text-2">Endpoint</span>
          <select
            aria-label="Endpoint"
            value={draft.endpoint}
            onChange={(e) => choose(e.target.value)}
            className={field}
          >
            <option value="">A free-form call…</option>
            {groups.map(([node, entries]) => (
              <optgroup key={node} label={graph.nodes.get(node)?.label ?? node}>
                {entries.map((entry) => (
                  <option key={entry.ref} value={entry.ref}>
                    {entry.endpoint.method} {entry.endpoint.path}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {endpoint ? (
          <p className="m-0 flex flex-wrap items-baseline gap-1.5 text-text-2">
            <MethodBadge method={endpoint.method ?? 'GET'} />
            <code className="text-text">{endpoint.path}</code>
            {endpoint.summary && <span>{endpoint.summary}</span>}
          </p>
        ) : (
          <div className="grid grid-cols-[1fr_7rem] gap-1.5">
            <select
              aria-label="Service"
              value={draft.node}
              onChange={(e) => setDraft({ ...draft, node: e.target.value })}
              className={`${field} col-span-2`}
            >
              {[...graph.nodes.values()]
                .filter((n) => environment?.urls?.[n.id])
                .map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}
                  </option>
                ))}
            </select>
            <input
              aria-label="Path"
              value={draft.path}
              onChange={(e) => setDraft({ ...draft, path: e.target.value })}
              className={`${field} font-mono`}
            />
            <select
              aria-label="Method"
              value={draft.method}
              onChange={(e) => setDraft({ ...draft, method: e.target.value })}
              className={field}
            >
              {METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
        )}
        {draft.params.length > 0 && (
          <Rows
            label="Path"
            rows={draft.params}
            onChange={(params) => setDraft({ ...draft, params })}
          />
        )}
        <Rows
          label="Query"
          rows={draft.query}
          onChange={(query) => setDraft({ ...draft, query })}
        />
        <Rows
          label="Headers"
          rows={draft.headers}
          onChange={(headers) => setDraft({ ...draft, headers })}
        />
        {showBody && (
          <label className="block">
            <span className="mb-1 block text-[12.5px] font-semibold text-text-2">Body</span>
            <textarea
              aria-label="Body"
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              spellCheck={false}
              rows={7}
              placeholder='{ "key": "value" }'
              className="w-full rounded-md border border-line bg-bg p-2.5 font-mono text-[12.5px] text-text placeholder:text-text-3 focus:border-accent focus:outline-none"
            />
          </label>
        )}
        <label className="block">
          <span className="mb-1 block text-[12.5px] font-semibold text-text-2">Sign in as</span>
          <select
            aria-label="Sign in as"
            value={draft.auth}
            onChange={(e) => setDraft({ ...draft, auth: e.target.value })}
            className={field}
          >
            <option value="">
              {endpoint?.auth && endpoint.auth !== 'none'
                ? `As the endpoint says (${endpoint.auth})`
                : 'As the endpoint says (no sign-in)'}
            </option>
            {profiles.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
            <option value="none">Nobody (no sign-in)</option>
          </select>
        </label>
        <p className="m-0 text-[12.5px] text-text-3">
          Placeholders such as <code>{'${env:API_TOKEN}'}</code> are filled in by the runner;
          secrets never reach this page.
        </p>
        {problem && (
          <p role="alert" className="m-0 text-err">
            {problem}
          </p>
        )}
        <button
          type="submit"
          disabled={sending}
          className="flex h-9 items-center gap-2 rounded-md bg-accent px-4 font-medium text-accent-text disabled:opacity-50"
        >
          <Send size={14} aria-hidden />
          {sending ? 'Sending…' : 'Send'}
        </button>
      </form>

      <section aria-label="Answer" className="min-w-0 overflow-auto p-4">
        {run ? (
          <>
            <div className="mb-3 flex justify-end">
              <CopyCurl run={run} />
            </div>
            <ResponseView run={run} />
          </>
        ) : stored.data ? (
          <>
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <p className="m-0 text-text-2">
                {stored.data.label} in {stored.data.env},{' '}
                {new Date(stored.data.startedAt).toLocaleString()}
              </p>
              <CopyCurl run={stored.data} />
            </div>
            <ResponseView run={stored.data} />
          </>
        ) : (
          <p className="m-0 text-text-3">
            Send a request to see the answer here, with where the time went.
          </p>
        )}
      </section>

      <Modal
        open={pending?.kind === 'confirm'}
        label="Send this call?"
        onClose={() => setPending(undefined)}
      >
        <h2 className="m-0 text-[15px] font-semibold">Send this call?</h2>
        <p className="mb-0 mt-1.5 text-text-2">
          {pending?.kind === 'confirm' ? pending.reason : ''}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setPending(undefined)}
            className="rounded-md border border-line px-3 py-1.5 text-text-2 hover:text-text"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              if (pending?.kind !== 'confirm') return;
              const { payload, confirmId } = pending;
              setPending(undefined);
              void send({ ...payload, confirm: confirmId });
            }}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-text"
          >
            Send it
          </button>
        </div>
      </Modal>

      <Modal
        open={pending?.kind === 'unlock'}
        label={`Unlock ${pending?.kind === 'unlock' ? pending.env : ''}?`}
        onClose={() => setPending(undefined)}
      >
        <form onSubmit={unlockAndSend}>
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
          {unlockProblem && (
            <p role="alert" className="mb-0 mt-2 text-err">
              {unlockProblem}
            </p>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPending(undefined)}
              className="rounded-md border border-line px-3 py-1.5 text-text-2 hover:text-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-text"
            >
              Unlock and send
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
