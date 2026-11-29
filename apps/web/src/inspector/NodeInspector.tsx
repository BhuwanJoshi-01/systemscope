import {
  defaultBudget,
  formatMs,
  type Graph,
  type Issue,
  NODE_KINDS,
  severityRank,
  techInfo,
  toMs,
} from '@systemscope/spec';
import { useNodeSpeed } from '../api/stats.ts';
import { EditableText, fieldEdit } from '../edit/EditableText.tsx';
import { useEdit } from '../edit/store.ts';
import { useSelection } from '../state/selection.ts';
import { describeBudget, Facts, FactsSection, MethodBadge, Section, Tag } from '../ui/parts.tsx';
import { MeasuredSpeed } from '../ui/speed.tsx';

interface Props {
  graph: Graph;
  id: string;
  issues: Record<string, Issue>;
}

const LAYER_NAMES = {
  client: 'Client',
  edge: 'Edge',
  compute: 'Compute',
  data: 'Data',
  external: 'Outside service',
} as const;

/** Everything the manifest says about one node. */
export function NodeInspector({ graph, id, issues }: Props) {
  const select = useSelection((s) => s.select);
  const editing = useEdit((s) => s.editing);
  const push = useEdit((s) => s.push);
  const speed = useNodeSpeed(id);
  const node = graph.nodes.get(id);
  if (!node) return <p className="text-text-3">This node is no longer in the manifest.</p>;
  const spec = node.node;
  const own = spec.budget ?? spec.health?.budget;
  const budget = defaultBudget(node.kind, own);
  const outgoing = graph.edges.filter((e) => e.from === id);
  const incoming = graph.edges.filter((e) => e.to === id);
  const pinned = Object.entries(issues)
    .filter(([, issue]) => issue.nodes.includes(id) && issue.status !== 'resolved')
    .sort(([, a], [, b]) => severityRank(a.severity) - severityRank(b.severity));

  return (
    <div>
      <header className="mb-3">
        {editing ? (
          <EditableText
            label="Label"
            value={node.label}
            placeholder={id}
            className="text-[17px] font-semibold leading-tight"
            onCommit={(text) => {
              const edit = fieldEdit(['nodes', id, 'label'], text, spec.label, id);
              if (edit) push(edit);
            }}
          />
        ) : (
          <h2 className="m-0 text-[17px] font-semibold leading-tight">{node.label}</h2>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-text-3">
          {editing ? (
            <select
              aria-label="Kind"
              value={spec.kind}
              onChange={(event) =>
                push({ op: 'set', path: ['nodes', id, 'kind'], value: event.target.value })
              }
              className="rounded-md border border-dashed border-line bg-bg px-1 py-0.5 text-[12px] text-text-2 hover:border-line-strong focus:border-solid focus:border-accent focus:outline-none"
            >
              {NODE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </select>
          ) : (
            <Tag>{node.kind}</Tag>
          )}
          <Tag>{LAYER_NAMES[node.layer]}</Tag>
          {spec.confidence === 'inferred' && <Tag tone="warn">inferred</Tag>}
          {node.label !== id && <code className="text-[11px]">{id}</code>}
        </div>
        {editing ? (
          <div className="mt-2 text-text-2">
            <EditableText
              multiline
              label="Description"
              value={spec.description ?? ''}
              placeholder="What this part does"
              onCommit={(text) => {
                const edit = fieldEdit(['nodes', id, 'description'], text, spec.description);
                if (edit) push(edit);
              }}
            />
          </div>
        ) : (
          spec.description && <p className="mb-0 mt-2 text-text-2">{spec.description}</p>
        )}
      </header>

      {(spec.tech ?? []).length > 0 && (
        <Section title="Technology">
          <ul className="m-0 list-none space-y-2 p-0">
            {(spec.tech ?? []).map((tech) => {
              const info = techInfo(tech);
              return (
                <li key={tech}>
                  <div className="font-medium">{info?.name ?? tech}</div>
                  {info && <div className="text-text-3">{info.description}</div>}
                  {info?.typical && (
                    <div className="text-text-3">
                      Typically {formatMs(info.typical.minMs)}–{formatMs(info.typical.maxMs)} per{' '}
                      {info.typical.operation}.
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section title="Expected speed">
        <Facts
          rows={[
            ['Budget', describeBudget(budget) ?? 'None set'],
            [
              'Source',
              own ? 'set in the manifest' : budget ? `default for a ${node.kind}` : undefined,
            ],
            [
              'Rate limit',
              spec.limits
                ? `${spec.limits.requests} requests per ${formatMs(toMs(spec.limits.window))}`
                : undefined,
            ],
            [
              'Health check',
              spec.health?.skip ? (
                'skipped'
              ) : spec.health?.path ? (
                <code key="health">GET {spec.health.path}</code>
              ) : undefined,
            ],
          ]}
        />
      </Section>

      <MeasuredSpeed stat={speed} />

      {node.endpointIds.length > 0 && (
        <Section title="Endpoints" count={node.endpointIds.length}>
          <ul className="m-0 list-none space-y-1 p-0">
            {node.endpointIds.map((endpointId) => {
              const endpoint = spec.endpoints?.[endpointId];
              if (!endpoint) return null;
              return (
                <li key={endpointId}>
                  <button
                    type="button"
                    onClick={() => select({ kind: 'endpoint', id: `${id}.${endpointId}` })}
                    className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left hover:bg-raised"
                  >
                    <MethodBadge method={endpoint.method ?? (endpoint.operation ? 'GQL' : 'WS')} />
                    <code className="min-w-0 truncate">
                      {endpoint.path ?? endpoint.operation ?? endpoint.channel}
                    </code>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {(outgoing.length > 0 || incoming.length > 0) && (
        <Section title="Connections" count={outgoing.length + incoming.length}>
          <ul className="m-0 list-none space-y-1 p-0">
            {[
              ...outgoing.map((e) => ['uses', e] as const),
              ...incoming.map((e) => ['used by', e] as const),
            ].map(([direction, edge]) => {
              const other = direction === 'uses' ? edge.to : edge.from;
              return (
                <li key={`${direction}:${edge.id}`}>
                  <button
                    type="button"
                    onClick={() => select({ kind: 'edge', id: edge.id })}
                    className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left hover:bg-raised"
                  >
                    <span className="w-14 shrink-0 text-text-3">{direction}</span>
                    <span className="min-w-0 flex-1 truncate">
                      {graph.nodes.get(other)?.label ?? other}
                    </span>
                    <span className="text-[11px] text-text-3">{edge.protocol}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {pinned.length > 0 && (
        <Section title="Known issues" count={pinned.length}>
          <ul className="m-0 list-none space-y-2 p-0">
            {pinned.map(([issueId, issue]) => (
              <li key={issueId}>
                <div className="font-medium">{issue.title}</div>
                <div className="text-text-3">
                  {issue.severity}
                  {issue.next ? `. Next: ${issue.next}` : ''}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <FactsSection
        title="Source"
        rows={[
          ['Code', spec.code ? <code key="code">{spec.code}</code> : undefined],
          ['Evidence', spec.evidence ? <code key="evidence">{spec.evidence}</code> : undefined],
          ['Confidence', spec.confidence],
          ['Owner', spec.owner],
          ['Environments', spec.envs?.join(', ')],
          [
            'Telemetry name',
            spec.otel?.serviceName ? <code key="otel">{spec.otel.serviceName}</code> : undefined,
          ],
        ]}
      />
    </div>
  );
}
