import { z } from 'zod';
import { Expect } from './expect.ts';
import { Budget, Duration, Id, Scalar, Tags } from './primitives.ts';
import { EndpointRef } from './refs.ts';

/** Fields every test accepts. */
const common = {
  label: z.string().optional(),
  description: z.string().optional(),
  env: z.array(Id).optional().meta({
    description: 'Environments this test may run in (default: every unlocked environment).',
  }),
  tags: Tags.optional(),
  timeout: Duration.optional().meta({ description: 'Give up on a single call after this long.' }),
  retries: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .meta({ description: 'Retry a failed check up to this many times.' }),
  skip: z
    .union([z.boolean(), z.string().min(1)])
    .optional()
    .meta({ description: 'Skip this test; a string gives the reason.' }),
};

/** Request parts a test can set or override. */
const request = {
  auth: Id.optional().meta({ description: 'Auth profile, or "none".' }),
  params: z.record(z.string(), Scalar).optional(),
  query: z.record(z.string(), z.union([Scalar, z.array(Scalar)])).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.unknown().optional(),
};

export const HealthTest = z
  .strictObject({
    type: z.literal('health'),
    target: z
      .union([Id, z.array(Id).min(1)])
      .optional()
      .meta({ description: 'Nodes to check (default: every node with a health probe).' }),
    ...common,
  })
  .meta({ id: 'HealthTest', description: 'Checks that nodes are up.' });

export const SmokeTest = z
  .strictObject({
    type: z.literal('smoke'),
    target: z
      .union([Id, z.array(Id).min(1)])
      .optional()
      .meta({ description: 'Nodes whose endpoints to smoke-test (default: all).' }),
    calls: z.array(EndpointRef).optional().meta({
      description:
        'Endpoints to call. Without this, every GET endpoint that needs no parameters is called.',
    }),
    expect: Expect.optional().meta({
      description: 'What every call must return (default: a 2xx status).',
    }),
    ...common,
  })
  .meta({ id: 'SmokeTest', description: 'Calls endpoints once to prove they answer.' });

export const ContractTest = z
  .strictObject({
    type: z.literal('contract'),
    target: z.union([EndpointRef, z.array(EndpointRef).min(1)]),
    ...request,
    ...common,
  })
  .meta({
    id: 'ContractTest',
    description: 'Checks that responses match the declared response schema.',
  });

export const LatencyTest = z
  .strictObject({
    type: z.literal('latency'),
    target: EndpointRef,
    ...request,
    samples: z
      .number()
      .int()
      .min(1)
      .max(10_000)
      .optional()
      .meta({ description: 'Calls to time (default 20).' }),
    warmup: z
      .number()
      .int()
      .min(0)
      .max(1000)
      .optional()
      .meta({ description: 'Untimed calls first (default 2).' }),
    concurrency: z
      .number()
      .int()
      .min(1)
      .max(64)
      .optional()
      .meta({ description: 'Calls in flight at once (default 1).' }),
    thresholds: Budget.optional().meta({
      description: 'Limits to pass; defaults to the endpoint budget.',
    }),
    ...common,
  })
  .meta({
    id: 'LatencyTest',
    description: 'Times an endpoint and compares p50/p95/p99 with its budget.',
  });

export const FlowTest = z
  .strictObject({
    type: z.literal('flow'),
    flow: Id,
    thresholds: Budget.optional(),
    ...common,
  })
  .meta({ id: 'FlowTest', description: 'Runs a flow from start to end and checks every step.' });

export const LoadProfile = z
  .strictObject({
    vus: z
      .number()
      .int()
      .min(1)
      .optional()
      .meta({ description: 'Virtual users looping at once (closed model).' }),
    rps: z
      .number()
      .positive()
      .optional()
      .meta({ description: 'Requests started per second (open model).' }),
    duration: Duration,
    rampUp: Duration.optional().meta({ description: 'Time to grow from zero to full load.' }),
    maxVus: z
      .number()
      .int()
      .min(1)
      .optional()
      .meta({ description: 'For rps: the most calls allowed in flight at once.' }),
  })
  .refine((p) => (p.vus === undefined) !== (p.rps === undefined), {
    message: 'Set either "vus" (virtual users) or "rps" (requests per second), not both.',
  })
  .meta({ id: 'LoadProfile', description: 'How much load to apply, and for how long.' });

export const LoadTest = z
  .strictObject({
    type: z.literal('load'),
    target: EndpointRef.optional(),
    flow: Id.optional(),
    ...request,
    profile: LoadProfile,
    thresholds: Budget.optional(),
    ...common,
  })
  .refine((t) => (t.target === undefined) !== (t.flow === undefined), {
    message: 'A load test needs either "target" (an endpoint) or "flow", not both.',
  })
  .meta({
    id: 'LoadTest',
    description: 'Applies load to an endpoint or a flow and checks the results.',
  });

export const Test = z
  .discriminatedUnion('type', [
    HealthTest,
    SmokeTest,
    ContractTest,
    LatencyTest,
    FlowTest,
    LoadTest,
  ])
  .meta({
    id: 'Test',
    description: 'A check SystemScope can run: health, smoke, contract, latency, flow or load.',
  });

export type Test = z.infer<typeof Test>;
export type TestType = Test['type'];
export type LoadProfile = z.infer<typeof LoadProfile>;
