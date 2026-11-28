import { describe, expect, it } from 'vitest';
import { Flow, FlowStep, isRunnable, stepKind } from '../src/schema/flow.ts';

const checkout = {
  label: 'Customer places an order',
  actor: 'web',
  budget: { total: '5s' },
  steps: [
    {
      id: 'order',
      call: 'api.orders.create',
      auth: 'shopper',
      body: { sku: 'DEMO-1', qty: 1 },
      extract: { orderId: '$.id' },
      expect: { status: 201 },
    },
    { hop: 'api -> queue', note: 'enqueue fulfilment' },
    { hop: 'queue -> worker' },
    { wait: '200ms' },
    {
      call: 'api:GET /orders/{id}',
      auth: 'shopper',
      params: { id: '${steps.order.orderId}' },
      until: { body: { '$.status': 'paid' }, timeout: '15s' },
      expect: { status: 200, body: { '$.total': { gt: 0 } } },
    },
  ],
};

describe('Flow', () => {
  it('accepts calls, hops and waits', () => {
    expect(Flow.safeParse(checkout).success).toBe(true);
  });

  it('needs at least one step', () => {
    expect(Flow.safeParse({ steps: [] }).success).toBe(false);
  });

  it.each([
    [{ hop: 'api => queue' }, 'a malformed hop'],
    [{ wait: 'later' }, 'a bad wait'],
    [{ call: 'api.orders.create', hop: 'api -> queue' }, 'a call and a hop at once'],
    [{ call: 'not a ref' }, 'a malformed endpoint reference'],
    [{ note: 'only a note' }, 'no step type'],
  ])('rejects %j (%s)', (step, _reason) => {
    expect(FlowStep.safeParse(step).success).toBe(false);
  });
});

describe('stepKind and isRunnable', () => {
  it('identifies step kinds', () => {
    const parsed = Flow.parse(checkout);
    expect(parsed.steps.map(stepKind)).toEqual(['call', 'hop', 'hop', 'wait', 'call']);
  });
  it('knows whether a flow can run', () => {
    expect(isRunnable(Flow.parse(checkout))).toBe(true);
    expect(isRunnable(Flow.parse({ steps: [{ hop: 'web -> api' }] }))).toBe(false);
  });
});
