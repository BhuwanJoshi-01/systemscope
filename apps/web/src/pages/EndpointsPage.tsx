import {
  defaultBudget,
  formatMs,
  type Graph,
  type GraphEndpoint,
  HTTP_METHODS,
  isMutating,
  toMs,
} from '@systemscope/spec';
import { useMemo, useState } from 'react';
import { useEndpointSpeeds } from '../api/stats.ts';
import { useSelection } from '../state/selection.ts';
import { MethodBadge } from '../ui/parts.tsx';
import { SpeedBadge } from '../ui/speed.tsx';
import { TryLink } from '../ui/TryLink.tsx';
import { EmptyState } from './EmptyState.tsx';

export interface EndpointFilter {
  text: string;
  method: string;
  node: string;
  mutatingOnly: boolean;
}

/** Endpoints that match the filter, sorted by service and then path. */
export function filterEndpoints(graph: Graph, filter: EndpointFilter): GraphEndpoint[] {
  const text = filter.text.trim().toLowerCase();
  return [...graph.endpoints.values()]
    .filter((entry) => {
      const { endpoint } = entry;
      if (filter.method && endpoint.method !== filter.method) return false;
      if (filter.node && entry.node !== filter.node) return false;
      if (filter.mutatingOnly && !isMutating(endpoint)) return false;
      if (!text) return true;
      const haystack = [
        entry.ref,
        endpoint.path,
        endpoint.operation,
        endpoint.channel,
        endpoint.summary,
        graph.nodes.get(entry.node)?.label,
        ...(endpoint.tags ?? []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(text);
    })
    .sort(
      (a, b) =>
        a.node.localeCompare(b.node) ||
        (a.endpoint.path ?? a.id).localeCompare(b.endpoint.path ?? b.id) ||
        (a.endpoint.method ?? '').localeCompare(b.endpoint.method ?? ''),
    );
}

/** Every endpoint of every service in one table. */
export function EndpointsPage({ graph }: { graph: Graph }) {
  const select = useSelection((s) => s.select);
  const selected = useSelection((s) => s.selected);
  const [filter, setFilter] = useState<EndpointFilter>({
    text: '',
    method: '',
    node: '',
    mutatingOnly: false,
  });
  const rows = useMemo(() => filterEndpoints(graph, filter), [graph, filter]);
  const speeds = useEndpointSpeeds();
  const services = [...graph.nodes.values()].filter((n) => n.endpointIds.length > 0);

  if (graph.endpoints.size === 0) {
    return (
      <EmptyState title="No endpoints yet">
        Add an <code className="text-text">endpoints</code> map to a service in your manifest, or
        let the scanner find them in your code.
      </EmptyState>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <h1 className="m-0 mr-2 text-[15px] font-semibold">Endpoints</h1>
        <input
          type="search"
          value={filter.text}
          onChange={(e) => setFilter({ ...filter, text: e.target.value })}
          placeholder="Filter by path, summary or service"
          aria-label="Filter endpoints"
          className="h-8 w-72 rounded-md border border-line bg-bg px-2.5 text-text placeholder:text-text-3 focus:border-accent focus:outline-none"
        />
        <select
          value={filter.method}
          onChange={(e) => setFilter({ ...filter, method: e.target.value })}
          aria-label="Method"
          className="h-8 rounded-md border border-line bg-bg px-2 text-text"
        >
          <option value="">Any method</option>
          {HTTP_METHODS.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        {services.length > 1 && (
          <select
            value={filter.node}
            onChange={(e) => setFilter({ ...filter, node: e.target.value })}
            aria-label="Service"
            className="h-8 rounded-md border border-line bg-bg px-2 text-text"
          >
            <option value="">Every service</option>
            {services.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>
        )}
        <label className="flex items-center gap-1.5 text-text-2">
          <input
            type="checkbox"
            checked={filter.mutatingOnly}
            onChange={(e) => setFilter({ ...filter, mutatingOnly: e.target.checked })}
          />
          Changes data
        </label>
        <span className="ml-auto text-text-3" aria-live="polite">
          {rows.length} of {graph.endpoints.size}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse">
          <thead className="sticky top-0 bg-panel text-left text-text-3">
            <tr>
              <th className="px-4 py-2 font-medium">Endpoint</th>
              <th className="px-2 py-2 font-medium">Service</th>
              <th className="px-2 py-2 font-medium">Summary</th>
              <th className="px-2 py-2 font-medium">Auth</th>
              <th className="px-2 py-2 text-right font-medium">Expected p95</th>
              <th className="px-4 py-2 text-right font-medium">Measured</th>
              <th className="px-2 py-2">
                <span className="sr-only">Try</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((entry) => {
              const { endpoint } = entry;
              const node = graph.nodes.get(entry.node);
              const budget =
                endpoint.budget ?? node?.node.budget ?? defaultBudget(node?.kind ?? 'other');
              const active = selected?.kind === 'endpoint' && selected.id === entry.ref;
              return (
                <tr
                  key={entry.ref}
                  onClick={() => select({ kind: 'endpoint', id: entry.ref })}
                  aria-selected={active}
                  className={`cursor-pointer border-t border-line hover:bg-raised ${active ? 'bg-raised' : ''}`}
                >
                  <td className="px-4 py-1.5">
                    <button
                      type="button"
                      onClick={() => select({ kind: 'endpoint', id: entry.ref })}
                      className="flex items-baseline gap-1 text-left"
                    >
                      <MethodBadge
                        method={endpoint.method ?? (endpoint.operation ? 'GQL' : 'WS')}
                      />
                      <code>{endpoint.path ?? endpoint.operation ?? endpoint.channel}</code>
                      {isMutating(endpoint) && (
                        <span
                          className="ml-1 text-[11px] text-warn"
                          title="Calling it changes data"
                        >
                          changes data
                        </span>
                      )}
                    </button>
                  </td>
                  <td className="px-2 py-1.5 text-text-2">{node?.label ?? entry.node}</td>
                  <td className="max-w-80 truncate px-2 py-1.5 text-text-2">{endpoint.summary}</td>
                  <td className="px-2 py-1.5 text-text-3">{endpoint.auth ?? ''}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-text-2">
                    {budget?.p95 !== undefined ? formatMs(toMs(budget.p95)) : ''}
                  </td>
                  <td className="px-4 py-1.5 text-right">
                    <SpeedBadge stat={speeds?.[entry.ref]} />
                  </td>
                  <td className="px-2 py-1.5">
                    {endpoint.method && endpoint.path && (
                      <TryLink endpointRef={entry.ref} label="Try" />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="px-4 py-6 text-text-3">No endpoint matches this filter.</p>
        )}
      </div>
    </div>
  );
}
