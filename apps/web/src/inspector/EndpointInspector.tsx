import {
  defaultBudget,
  formatMs,
  type Graph,
  isMutating,
  type Manifest,
  parseEndpointRef,
  resolveEndpointRef,
  toMs,
} from '@systemscope/spec';
import { useEndpointSpeed } from '../api/stats.ts';
import { useSelection } from '../state/selection.ts';
import { describeBudget, Facts, FactsSection, MethodBadge, Section, Tag } from '../ui/parts.tsx';
import { MeasuredSpeed } from '../ui/speed.tsx';
import { TryLink } from '../ui/TryLink.tsx';

function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="m-0 max-h-56 overflow-auto rounded border border-line bg-bg p-2 text-[11.5px] leading-snug">
      <code>{JSON.stringify(value, null, 2)}</code>
    </pre>
  );
}

/** Which flows and tests call this endpoint. */
export function usagesOf(manifest: Manifest | undefined, graph: Graph, ref: string) {
  const same = (candidate: string) => resolveEndpointRef(graph, candidate)?.ref === ref;
  const flows = Object.entries(manifest?.flows ?? {})
    .filter(([, flow]) => flow.steps.some((step) => 'call' in step && same(step.call)))
    .map(([id, flow]) => flow.label ?? id);
  const tests = Object.entries(manifest?.tests ?? {})
    .filter(([, test]) => {
      const targets: unknown[] =
        'target' in test && test.target !== undefined ? [test.target].flat() : [];
      const calls = test.type === 'smoke' ? (test.calls ?? []) : [];
      return [...targets, ...calls].some(
        (t) => typeof t === 'string' && parseEndpointRef(t) && same(t),
      );
    })
    .map(([id, test]) => test.label ?? id);
  return { flows, tests };
}

/** One endpoint: how to call it, what it touches, how fast it should be. */
export function EndpointInspector({
  graph,
  id,
  manifest,
}: {
  graph: Graph;
  id: string;
  manifest?: Manifest;
}) {
  const select = useSelection((s) => s.select);
  const speed = useEndpointSpeed(id);
  const entry = graph.endpoints.get(id);
  if (!entry) return <p className="text-text-3">This endpoint is no longer in the manifest.</p>;
  const { endpoint } = entry;
  const node = graph.nodes.get(entry.node);
  const budget = endpoint.budget ?? node?.node.budget ?? defaultBudget(node?.kind ?? 'other');
  const auth =
    endpoint.auth && endpoint.auth !== 'none' ? manifest?.auth?.[endpoint.auth] : undefined;
  const usages = usagesOf(manifest, graph, entry.ref);
  const example = Object.fromEntries(
    (['params', 'query', 'headers', 'body'] as const)
      .filter((key) => endpoint[key] !== undefined)
      .map((key) => [key, endpoint[key]]),
  );
  return (
    <div>
      <header className="mb-3">
        <h2 className="m-0 flex items-baseline gap-1 text-[16px] font-semibold leading-tight">
          {endpoint.method && <MethodBadge method={endpoint.method} />}
          <code className="min-w-0 break-all">
            {endpoint.path ?? endpoint.operation ?? endpoint.channel}
          </code>
        </h2>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => select({ kind: 'node', id: entry.node })}
            className="text-accent hover:underline"
          >
            {node?.label ?? entry.node}
          </button>
          <code className="text-[11px] text-text-3">{entry.ref}</code>
          {isMutating(endpoint) ? <Tag tone="warn">changes data</Tag> : <Tag>read only</Tag>}
          {endpoint.deprecated && <Tag tone="warn">deprecated</Tag>}
        </div>
        {(endpoint.summary || endpoint.description) && (
          <p className="mb-0 mt-2 text-text-2">{endpoint.summary ?? endpoint.description}</p>
        )}
        {endpoint.method && endpoint.path && (
          <div className="mt-2.5">
            <TryLink endpointRef={entry.ref} label="Try in the Console" />
          </div>
        )}
      </header>

      <Section title="Calling it">
        <Facts
          rows={[
            [
              'Auth',
              endpoint.auth === 'none'
                ? 'none (public)'
                : auth
                  ? `${endpoint.auth} (${auth.type})`
                  : endpoint.auth,
            ],
            [
              'Rate limit',
              endpoint.limits
                ? `${endpoint.limits.requests} per ${formatMs(toMs(endpoint.limits.window))}`
                : undefined,
            ],
            ['Expected speed', describeBudget(budget)],
            ['Success status', endpoint.response?.status],
            [
              'Handler',
              endpoint.handler ? <code key="handler">{endpoint.handler}</code> : undefined,
            ],
          ]}
        />
      </Section>

      <MeasuredSpeed stat={speed} />

      {(endpoint.touches ?? []).length > 0 && (
        <Section title="Touches" count={endpoint.touches?.length}>
          <div className="flex flex-wrap gap-1.5">
            {(endpoint.touches ?? []).map((nodeId) => (
              <button
                key={nodeId}
                type="button"
                onClick={() => select({ kind: 'node', id: nodeId })}
                className="rounded border border-line px-2 py-0.5 hover:border-line-strong hover:bg-raised"
              >
                {graph.nodes.get(nodeId)?.label ?? nodeId}
              </button>
            ))}
          </div>
        </Section>
      )}

      {Object.keys(example).length > 0 && (
        <Section title="Example request">
          <JsonBlock value={example} />
        </Section>
      )}

      {endpoint.response?.example !== undefined && (
        <Section title="Example response">
          <JsonBlock value={endpoint.response.example} />
        </Section>
      )}

      {(usages.flows.length > 0 || usages.tests.length > 0) && (
        <Section title="Used by">
          <Facts
            rows={[
              ['Flows', usages.flows.join(', ') || undefined],
              ['Tests', usages.tests.join(', ') || undefined],
            ]}
          />
        </Section>
      )}

      <FactsSection
        title="Source"
        rows={[
          [
            'Evidence',
            endpoint.evidence ? <code key="evidence">{endpoint.evidence}</code> : undefined,
          ],
          ['Confidence', endpoint.confidence],
          ['Tags', endpoint.tags?.join(', ')],
        ]}
      />
    </div>
  );
}
