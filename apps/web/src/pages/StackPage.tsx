import {
  formatMs,
  type Graph,
  type TechCategory,
  type TechInfo,
  techInfo,
} from '@systemscope/spec';
import { TECH_ICONS } from '../map/techIcons.ts';
import { useSelection } from '../state/selection.ts';
import { EmptyState } from './EmptyState.tsx';

export interface StackEntry {
  id: string;
  info?: TechInfo;
  /** Node ids that use this tech. */
  nodes: string[];
}

export type StackGroup = { category: TechCategory | 'other'; title: string; entries: StackEntry[] };

const ORDER: [TechCategory | 'other', string][] = [
  ['language', 'Languages'],
  ['framework', 'Frameworks'],
  ['runtime', 'Runtimes'],
  ['database', 'Databases'],
  ['cache', 'Caches'],
  ['queue', 'Queues and jobs'],
  ['search', 'Search'],
  ['storage', 'Storage'],
  ['email', 'Email'],
  ['service', 'Outside services'],
  ['infrastructure', 'Infrastructure'],
  ['protocol', 'Protocols'],
  ['other', 'Other'],
];

/** Every technology in the manifest, grouped by category, each with the nodes that use it. */
export function stackSummary(graph: Graph): StackGroup[] {
  const entries = new Map<string, StackEntry>();
  for (const node of graph.nodes.values()) {
    for (const tech of node.node.tech ?? []) {
      const key = tech.toLowerCase();
      const entry = entries.get(key) ?? { id: tech, nodes: [] };
      const info = techInfo(tech);
      if (info) entry.info = info;
      if (!entry.nodes.includes(node.id)) entry.nodes.push(node.id);
      entries.set(key, entry);
    }
  }
  return ORDER.map(([category, title]) => ({
    category,
    title,
    entries: [...entries.values()]
      .filter((e) => (e.info?.category ?? 'other') === category)
      .sort(
        (a, b) =>
          b.nodes.length - a.nodes.length ||
          (a.info?.name ?? a.id).localeCompare(b.info?.name ?? b.id),
      ),
  })).filter((group) => group.entries.length > 0);
}

/** How many connections use each protocol. */
export function protocolCounts(graph: Graph): [string, number][] {
  const counts = new Map<string, number>();
  for (const edge of graph.edges) counts.set(edge.protocol, (counts.get(edge.protocol) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function Logo({ info }: { info?: TechInfo }) {
  const icon = info?.icon ? TECH_ICONS[info.icon] : undefined;
  return (
    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-raised text-text-2">
      {icon ? (
        <svg
          viewBox="0 0 24 24"
          width={16}
          height={16}
          fill="currentColor"
          role="img"
          aria-label={icon.title}
        >
          <path d={icon.path} />
        </svg>
      ) : (
        <span aria-hidden className="text-[13px] font-semibold">
          {(info?.name ?? '?').slice(0, 1)}
        </span>
      )}
    </span>
  );
}

/** The technologies behind the system, in plain words. */
export function StackPage({ graph }: { graph: Graph }) {
  const select = useSelection((s) => s.select);
  const groups = stackSummary(graph);
  const protocols = protocolCounts(graph);
  if (groups.length === 0) {
    return (
      <EmptyState title="No technology listed yet">
        Add <code className="text-text">tech: [typescript, express]</code> to your nodes to see the
        stack here.
      </EmptyState>
    );
  }
  return (
    <div className="h-full overflow-auto px-6 py-5">
      <h1 className="m-0 text-[15px] font-semibold">Stack</h1>
      <p className="mb-0 mt-1 max-w-[64ch] text-text-2">
        What the system is built with. Typical latencies are rough orders of magnitude for one
        simple operation on a local network; your own numbers will differ.
      </p>
      {groups.map((group) => (
        <section key={group.category} className="mt-6">
          <h2 className="m-0 mb-2 text-[13px] font-semibold text-text-2">{group.title}</h2>
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-2 p-0">
            {group.entries.map((entry) => (
              <li key={entry.id} className="flex gap-3 rounded-lg border border-line bg-panel p-3">
                <Logo info={entry.info} />
                <div className="min-w-0">
                  <div className="font-semibold">{entry.info?.name ?? entry.id}</div>
                  <div className="text-text-3">
                    {entry.info?.description ?? 'Not in the SystemScope catalog yet.'}
                  </div>
                  {entry.info?.typical && (
                    <div className="mt-1 text-text-2">
                      {formatMs(entry.info.typical.minMs)}–{formatMs(entry.info.typical.maxMs)} per{' '}
                      {entry.info.typical.operation}
                    </div>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {entry.nodes.map((nodeId) => (
                      <button
                        key={nodeId}
                        type="button"
                        onClick={() => select({ kind: 'node', id: nodeId })}
                        className="rounded border border-line px-1.5 text-[11.5px] text-text-2 hover:border-line-strong hover:text-text"
                      >
                        {graph.nodes.get(nodeId)?.label ?? nodeId}
                      </button>
                    ))}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {protocols.length > 0 && (
        <section className="mt-6">
          <h2 className="m-0 mb-2 text-[13px] font-semibold text-text-2">How the parts talk</h2>
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {protocols.map(([protocol, count]) => (
              <li key={protocol} className="rounded-md border border-line px-2.5 py-1">
                <code>{protocol}</code> <span className="text-text-3">{count}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
