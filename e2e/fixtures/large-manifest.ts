/**
 * A large synthetic system for performance tests: hundreds of services, stores and queues in
 * domain groups, wired the way real systems are (clients call services, services call each
 * other and their stores, workers consume queues). Deterministic for a given seed.
 */

export interface LargeOptions {
  nodes: number;
  edges: number;
  groups: number;
  seed: number;
}

type Kind = 'frontend' | 'service' | 'worker' | 'database' | 'cache' | 'queue' | 'external';

/** Share of each kind, the tech it uses, and a word for its name. */
const MIX: [Kind, number, string[], string][] = [
  ['frontend', 0.06, ['typescript', 'react', 'vite'], 'app'],
  ['service', 0.46, ['typescript', 'node', 'express'], 'api'],
  ['worker', 0.1, ['python', 'celery'], 'worker'],
  ['database', 0.16, ['postgresql'], 'db'],
  ['cache', 0.08, ['redis'], 'cache'],
  ['queue', 0.06, ['rabbitmq'], 'jobs'],
  ['external', 0.08, [], 'partner'],
];

const DOMAINS = [
  'accounts',
  'billing',
  'catalog',
  'checkout',
  'delivery',
  'identity',
  'inventory',
  'messaging',
  'orders',
  'payments',
  'pricing',
  'reviews',
  'search',
  'support',
];

/** A small, fast, seeded random number generator (mulberry32). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Use {
  to: string;
  protocol: string;
  mode?: string;
}

export function largeManifest({ nodes, edges, groups, seed }: LargeOptions) {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

  const byKind = new Map<Kind, string[]>();
  const kindOf = new Map<string, Kind>();
  const manifestNodes: Record<string, Record<string, unknown>> = {};
  const groupIds = Array.from(
    { length: groups },
    (_, i) => DOMAINS[i % DOMAINS.length] + (i >= DOMAINS.length ? `-${i}` : ''),
  );

  let index = 0;
  for (const [kind, share, tech, word] of MIX) {
    const count = Math.max(1, Math.round(nodes * share));
    for (let i = 0; i < count && index < nodes; i++, index++) {
      const group = groupIds[index % groupIds.length] as string;
      const id = `${group}-${word}-${i}`;
      kindOf.set(id, kind);
      byKind.set(kind, [...(byKind.get(kind) ?? []), id]);
      manifestNodes[id] = {
        kind,
        label: `${group[0]?.toUpperCase()}${group.slice(1)} ${word} ${i}`,
        group,
        ...(tech.length > 0 ? { tech } : {}),
        ...(kind === 'external' ? { hosts: [`${id}.example.com`] } : {}),
      };
    }
  }

  // Who may use whom, and how.
  const targets: Record<Kind, [Kind, string, string?][]> = {
    frontend: [['service', 'http']],
    service: [
      ['service', 'http'],
      ['database', 'sql', 'readwrite'],
      ['cache', 'redis', 'readwrite'],
      ['queue', 'amqp', 'publish'],
      ['external', 'http'],
    ],
    worker: [
      ['queue', 'amqp', 'subscribe'],
      ['database', 'sql', 'readwrite'],
      ['service', 'http'],
    ],
    database: [],
    cache: [],
    queue: [],
    external: [],
  };
  const sources = [...kindOf.keys()].filter((id) => targets[kindOf.get(id) as Kind].length > 0);
  const seen = new Set<string>();
  const uses = new Map<string, Use[]>();
  let made = 0;
  for (let attempts = 0; made < edges && attempts < edges * 20; attempts++) {
    const from = pick(sources);
    const [kind, protocol, mode] = pick(targets[kindOf.get(from) as Kind]);
    const to = pick(byKind.get(kind) ?? []);
    if (!to || to === from || seen.has(`${from}->${to}`)) continue;
    seen.add(`${from}->${to}`);
    uses.set(from, [...(uses.get(from) ?? []), { to, protocol, ...(mode ? { mode } : {}) }]);
    made += 1;
  }
  for (const [id, list] of uses) {
    const node = manifestNodes[id];
    if (node) node.uses = list;
  }

  return {
    version: 1,
    name: `Large system (${nodes} nodes)`,
    description: 'A synthetic system for performance tests.',
    groups: Object.fromEntries(
      groupIds.map((id) => [id, { label: `${id[0]?.toUpperCase() ?? ''}${id.slice(1)}` }]),
    ),
    nodes: manifestNodes,
  };
}
