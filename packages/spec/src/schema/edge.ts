import { z } from 'zod';
import { Budget, Confidence, EndpointId, Evidence, Id } from './primitives.ts';

export const PROTOCOLS = [
  'http',
  'graphql',
  'grpc',
  'websocket',
  'sse',
  'sql',
  'redis',
  'mongodb',
  'amqp',
  'kafka',
  'nats',
  'sqs',
  's3',
  'smtp',
  'event',
  'file',
  'tcp',
] as const;

export const Protocol = z.enum(PROTOCOLS).meta({
  id: 'Protocol',
  description:
    'How the two nodes talk: http, graphql, grpc, websocket, sse, sql, redis, mongodb, amqp, kafka, nats, sqs, s3, smtp, event, file or tcp.',
});

/** Protocol names as people write them, for labels and for screen readers. */
const PROTOCOL_NAMES: Record<Protocol, string> = {
  http: 'HTTP',
  graphql: 'GraphQL',
  grpc: 'gRPC',
  websocket: 'WebSocket',
  sse: 'SSE',
  sql: 'SQL',
  redis: 'Redis',
  mongodb: 'MongoDB',
  amqp: 'AMQP',
  kafka: 'Kafka',
  nats: 'NATS',
  sqs: 'SQS',
  s3: 'S3',
  smtp: 'SMTP',
  event: 'event',
  file: 'file',
  tcp: 'TCP',
};

/** How people write a protocol's name: HTTP, gRPC, WebSocket, Redis. */
export function protocolName(protocol: Protocol): string {
  return PROTOCOL_NAMES[protocol];
}

export const EDGE_MODES = ['call', 'publish', 'subscribe', 'read', 'write', 'readwrite'] as const;

export const EdgeMode = z.enum(EDGE_MODES).meta({
  id: 'EdgeMode',
  description:
    'What the source does with the target: call it (request/response), publish to it, subscribe to it, read, write, or both. A subscribe edge is drawn from the queue to the consumer, so data reads left to right.',
});

export const Edge = z
  .strictObject({
    to: Id.meta({ description: 'The node this one uses.' }),
    protocol: Protocol,
    mode: EdgeMode.optional().meta({
      description:
        'Defaults to a sensible mode for the protocol (http: call, sql: readwrite, amqp: publish…).',
    }),
    name: Id.optional().meta({
      description:
        'Needed only when this node has two edges to the same target, to tell them apart.',
    }),
    label: z.string().optional().meta({ description: 'Short text shown on the arrow.' }),
    description: z.string().optional(),
    topic: z.string().optional().meta({ description: 'Queue, topic, bucket or table name.' }),
    calls: z.array(EndpointId).optional().meta({
      description:
        "Endpoint ids on the target node that this node calls (for example the frontend's API calls).",
    }),
    budget: Budget.optional(),
    evidence: Evidence.optional(),
    confidence: Confidence.optional(),
  })
  .meta({ id: 'Edge', description: 'An arrow on the map: this node uses another node.' });

export type Protocol = z.infer<typeof Protocol>;
export type EdgeMode = z.infer<typeof EdgeMode>;
export type Edge = z.infer<typeof Edge>;

const DEFAULT_MODE: Record<Protocol, EdgeMode> = {
  http: 'call',
  graphql: 'call',
  grpc: 'call',
  websocket: 'call',
  sse: 'subscribe',
  sql: 'readwrite',
  redis: 'readwrite',
  mongodb: 'readwrite',
  amqp: 'publish',
  kafka: 'publish',
  nats: 'publish',
  sqs: 'publish',
  s3: 'readwrite',
  smtp: 'write',
  event: 'publish',
  file: 'readwrite',
  tcp: 'call',
};

/** The mode an edge has when the manifest does not say. */
export function defaultMode(protocol: Protocol): EdgeMode {
  return DEFAULT_MODE[protocol];
}

/** True when the protocol is fire-and-forget rather than request/response. */
export function isAsync(edge: Pick<Edge, 'protocol' | 'mode'>): boolean {
  const mode = edge.mode ?? defaultMode(edge.protocol);
  return mode === 'publish' || mode === 'subscribe';
}
