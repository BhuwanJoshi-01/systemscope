import { z } from 'zod';
import { Edge } from './edge.ts';
import { Endpoint } from './endpoint.ts';
import { Budget, Confidence, EndpointId, Evidence, Id, Limits, Tags } from './primitives.ts';

export const NODE_KINDS = [
  'frontend',
  'mobile',
  'service',
  'worker',
  'job',
  'gateway',
  'function',
  'database',
  'cache',
  'queue',
  'stream',
  'storage',
  'search',
  'email',
  'external',
  'other',
] as const;

export const NodeKind = z.enum(NODE_KINDS).meta({
  id: 'NodeKind',
  description:
    'What the box is: frontend, mobile, service, worker, job, gateway, function, database, cache, queue, stream, storage, search, email, external or other.',
});

export const PROBE_KINDS = [
  'http',
  'tcp',
  'redis',
  'postgres',
  'mysql',
  'mongodb',
  'websocket',
  'grpc',
] as const;

export const ProbeKind = z.enum(PROBE_KINDS).meta({
  id: 'ProbeKind',
  description: 'How to check that a node is alive.',
});

export const HealthCheck = z
  .strictObject({
    path: z
      .string()
      .regex(/^\/\S*$/)
      .optional()
      .meta({ description: 'For HTTP nodes: the path to GET, for example /health.' }),
    probe: ProbeKind.optional().meta({
      description: 'Override the probe picked from the node kind and tech.',
    }),
    expectStatus: z
      .union([
        z.number().int().min(100).max(599),
        z.array(z.number().int().min(100).max(599)).min(1),
      ])
      .optional()
      .meta({ description: 'Status codes that count as healthy (default: any 2xx).' }),
    budget: Budget.optional(),
    skip: z.boolean().optional().meta({
      description: 'Do not health-check this node (for example an external API you do not own).',
    }),
  })
  .meta({ id: 'HealthCheck', description: 'How SystemScope checks that the node is up.' });

export const Node = z
  .strictObject({
    kind: NodeKind,
    label: z.string().optional().meta({ description: 'Display name (defaults to the id).' }),
    description: z.string().optional(),
    group: Id.optional().meta({ description: 'The group (frame) this node is drawn inside.' }),
    tech: z
      .array(z.string().min(1))
      .optional()
      .meta({
        description:
          'Technologies, most specific first: languages, frameworks, engines. Versions are read from lockfiles and probes, not written here.',
        examples: [['typescript', 'express'], ['postgresql'], ['python', 'fastapi']],
      }),
    code: z.string().optional().meta({
      description: "Folder of this node's code, relative to project.root.",
    }),
    owner: z.string().optional().meta({ description: 'Team or person responsible.' }),
    docs: z.string().optional().meta({ description: 'A link to documentation.' }),
    hosts: z
      .array(z.string().min(1))
      .optional()
      .meta({ description: 'Host names of an external service, for example api.stripe.com.' }),
    otel: z
      .strictObject({ serviceName: z.string().min(1) })
      .optional()
      .meta({
        description: 'The OpenTelemetry service.name of this node, if it differs from the id.',
      }),
    health: HealthCheck.optional(),
    limits: Limits.optional(),
    budget: Budget.optional(),
    openapi: z.string().optional().meta({
      description:
        'Path or URL of an OpenAPI spec to import endpoints from. Endpoints written here win.',
    }),
    endpoints: z
      .record(EndpointId, Endpoint)
      .optional()
      .meta({ description: 'What this node answers, by id.' }),
    topics: z.array(z.string().min(1)).optional().meta({ description: 'Queue or stream topics.' }),
    uses: z
      .array(Edge)
      .optional()
      .meta({ description: 'Arrows from this node to the nodes it uses.' }),
    envs: z.array(Id).optional().meta({
      description:
        'Environments where this node exists. In others it is shown as "not in this environment" and never called.',
    }),
    tags: Tags.optional(),
    evidence: Evidence.optional(),
    confidence: Confidence.optional(),
  })
  .meta({
    id: 'Node',
    description: 'A box on the map: an app, a service, a datastore or an outside system.',
  });

export type NodeKind = z.infer<typeof NodeKind>;
export type ProbeKind = z.infer<typeof ProbeKind>;
export type HealthCheck = z.infer<typeof HealthCheck>;
export type Node = z.infer<typeof Node>;

/** Broad layer of a node kind, used to place clients left and datastores right on the map. */
export type NodeLayer = 'client' | 'edge' | 'compute' | 'data' | 'external';

const LAYER: Record<NodeKind, NodeLayer> = {
  frontend: 'client',
  mobile: 'client',
  gateway: 'edge',
  service: 'compute',
  worker: 'compute',
  job: 'compute',
  function: 'compute',
  other: 'compute',
  database: 'data',
  cache: 'data',
  queue: 'data',
  stream: 'data',
  storage: 'data',
  search: 'data',
  email: 'external',
  external: 'external',
};

export function nodeLayer(kind: NodeKind): NodeLayer {
  return LAYER[kind];
}

const TECH_PROBES: [RegExp, ProbeKind][] = [
  [/^(postgres(ql)?|timescaledb|cockroachdb|supabase)$/, 'postgres'],
  [/^(mysql|mariadb|planetscale|tidb)$/, 'mysql'],
  [/^(mongodb|mongo|documentdb)$/, 'mongodb'],
  [/^(redis|valkey|keydb|dragonfly|bullmq|sidekiq)$/, 'redis'],
  // A gRPC server is asked with the standard health service, unless it gives an HTTP path.
  [/^grpc$/, 'grpc'],
];

/**
 * The probe used when a node does not choose one: datastores by their tech,
 * HTTP-speaking nodes over HTTP, everything else with a plain TCP connect.
 * Returns undefined when the node should not be probed (externals, email).
 */
export function defaultProbe(node: {
  kind: NodeKind;
  tech?: readonly string[] | undefined;
  health?: HealthCheck | undefined;
}): ProbeKind | undefined {
  if (node.health?.skip) return undefined;
  if (node.health?.probe) return node.health.probe;
  if (node.health?.path) return 'http';
  for (const tech of node.tech ?? []) {
    for (const [pattern, probe] of TECH_PROBES) if (pattern.test(tech.toLowerCase())) return probe;
  }
  switch (node.kind) {
    case 'frontend':
    case 'service':
    case 'gateway':
    case 'function':
      return 'http';
    case 'external':
    case 'email':
    case 'mobile':
      return undefined;
    default:
      return 'tcp';
  }
}
