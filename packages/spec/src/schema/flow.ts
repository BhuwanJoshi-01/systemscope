import { z } from 'zod';
import { Expect, Extract, Until } from './expect.ts';
import { Budget, Duration, Id, Scalar, Tags } from './primitives.ts';
import { EdgeRef, EndpointRef } from './refs.ts';

export const CallStep = z
  .strictObject({
    id: Id.optional().meta({
      description: 'Name the step so later steps can use its values as ${steps.<id>.<name>}.',
    }),
    call: EndpointRef,
    label: z.string().optional(),
    note: z.string().optional(),
    from: Id.optional().meta({
      description: 'The node making the call (defaults to the flow actor).',
    }),
    auth: Id.optional().meta({ description: 'Auth profile for this call, or "none".' }),
    params: z.record(z.string(), Scalar).optional(),
    query: z.record(z.string(), z.union([Scalar, z.array(Scalar)])).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
    extract: Extract.optional(),
    expect: Expect.optional(),
    until: Until.optional(),
  })
  .meta({ id: 'CallStep', description: 'A step SystemScope runs: one call to an endpoint.' });

export const HopStep = z
  .strictObject({
    hop: EdgeRef.meta({
      description:
        'A step that happens inside the system, such as "api -> queue". Shown on the map; confirmed by live mode.',
    }),
    label: z.string().optional(),
    note: z.string().optional(),
  })
  .meta({ id: 'HopStep', description: 'A descriptive step along a declared edge.' });

export const WaitStep = z
  .strictObject({
    wait: Duration.meta({ description: 'How long to pause before the next step.' }),
    note: z.string().optional(),
  })
  .meta({ id: 'WaitStep', description: 'A pause between steps.' });

export const FlowStep = z.union([CallStep, HopStep, WaitStep]).meta({
  id: 'FlowStep',
  description: 'One step of a flow: a call, a hop or a wait.',
});

export const Flow = z
  .strictObject({
    label: z.string().optional(),
    description: z.string().optional(),
    actor: Id.optional().meta({
      description: 'The node where the journey starts, for example the web app.',
    }),
    budget: Budget.optional().meta({ description: 'Use "total" for the whole flow.' }),
    tags: Tags.optional(),
    steps: z.array(FlowStep).min(1),
  })
  .meta({
    id: 'Flow',
    description:
      'A journey through the system, step by step, for example "a customer places an order". Flows with at least one call can be run.',
  });

export type CallStep = z.infer<typeof CallStep>;
export type HopStep = z.infer<typeof HopStep>;
export type WaitStep = z.infer<typeof WaitStep>;
export type FlowStep = z.infer<typeof FlowStep>;
export type Flow = z.infer<typeof Flow>;

export type StepKind = 'call' | 'hop' | 'wait';

export function stepKind(step: FlowStep): StepKind {
  if ('call' in step) return 'call';
  if ('hop' in step) return 'hop';
  return 'wait';
}

/** True when the flow has something to execute, not only descriptive hops. */
export function isRunnable(flow: Flow): boolean {
  return flow.steps.some((step) => stepKind(step) === 'call');
}
