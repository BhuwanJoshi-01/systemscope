import { defaultBudget, type Graph } from '@systemscope/spec';
import { useSelection } from '../state/selection.ts';
import { describeBudget, Facts, MethodBadge, Section, Tag } from '../ui/parts.tsx';

const MODE_WORDS = {
  call: 'calls',
  publish: 'publishes to',
  subscribe: 'subscribes to',
  read: 'reads from',
  write: 'writes to',
  readwrite: 'reads and writes',
} as const;

/** One connection: who talks to whom, how, and which endpoints it uses. */
export function EdgeInspector({ graph, id }: { graph: Graph; id: string }) {
  const select = useSelection((s) => s.select);
  const edge = graph.edgesById.get(id);
  if (!edge) return <p className="text-text-3">This connection is no longer in the manifest.</p>;
  const from = graph.nodes.get(edge.from);
  const to = graph.nodes.get(edge.to);
  const spec = edge.edge;
  const target = to?.node;
  return (
    <div>
      <header className="mb-3">
        <h2 className="m-0 text-[17px] font-semibold leading-tight">
          {from?.label ?? edge.from} {MODE_WORDS[edge.mode]} {to?.label ?? edge.to}
        </h2>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <Tag>{edge.protocol}</Tag>
          <Tag>{edge.mode}</Tag>
          {edge.async && <Tag tone="accent">async</Tag>}
          {spec.confidence === 'inferred' && <Tag tone="warn">inferred</Tag>}
        </div>
        {spec.description && <p className="mb-0 mt-2 text-text-2">{spec.description}</p>}
        {edge.mode === 'subscribe' && (
          <p className="mb-0 mt-2 text-text-3">
            Data flows from {to?.label ?? edge.to} to {from?.label ?? edge.from}, so the arrow
            points that way.
          </p>
        )}
      </header>

      <Section title="Details">
        <Facts
          rows={[
            ['Label', spec.label],
            ['Topic', spec.topic ? <code key="topic">{spec.topic}</code> : undefined],
            ['Name', edge.name ? <code key="name">{edge.name}</code> : undefined],
            ['Expected speed', describeBudget(spec.budget ?? defaultBudget(to?.kind ?? 'other'))],
            ['Evidence', spec.evidence ? <code key="evidence">{spec.evidence}</code> : undefined],
            ['Confidence', spec.confidence],
          ]}
        />
      </Section>

      {(spec.calls ?? []).length > 0 && (
        <Section title="Endpoints used" count={spec.calls?.length}>
          <ul className="m-0 list-none space-y-1 p-0">
            {(spec.calls ?? []).map((endpointId) => {
              const endpoint = target?.endpoints?.[endpointId];
              return (
                <li key={endpointId}>
                  <button
                    type="button"
                    onClick={() => select({ kind: 'endpoint', id: `${edge.to}.${endpointId}` })}
                    className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left hover:bg-raised"
                  >
                    {endpoint?.method && <MethodBadge method={endpoint.method} />}
                    <code className="min-w-0 truncate">{endpoint?.path ?? endpointId}</code>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section title="Ends">
        <div className="flex gap-2">
          {[edge.from, edge.to].map((nodeId) => (
            <button
              key={nodeId}
              type="button"
              onClick={() => select({ kind: 'node', id: nodeId })}
              className="rounded border border-line px-2 py-1 hover:border-line-strong hover:bg-raised"
            >
              {graph.nodes.get(nodeId)?.label ?? nodeId}
            </button>
          ))}
        </div>
      </Section>
    </div>
  );
}
