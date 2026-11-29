import { describe, expect, it } from 'vitest';
import { FillError, fillHoles, renderWithHoles } from '../src/engine/holes.ts';
import { type RenderContext, RenderError, render } from '../src/engine/render.ts';

const fixed = { now: () => new Date('2026-11-29T10:00:00Z'), uuid: () => 'aaaaaaaa-1111' };
const ctx = (extra: Partial<RenderContext> = {}): RenderContext => ({
  vars: { region: 'eu', port: 8080 },
  secret: async (source) => (source.kind === 'env' ? `secret-of-${source.name}` : 'file'),
  ...fixed,
  ...extra,
});

const parts = {
  base: 'http://api.internal:${vars.port}',
  path: '/orders/{id}',
  params: { id: '${steps.order.id}' },
  query: { region: '${vars.region}', trace: 'run-${uuid()}' },
  headers: { authorization: 'Bearer ${env:SHOP_TOKEN}', 'x-order': 'order ${steps.order.id}' },
  body: {
    items: [{ sku: '${steps.cart.sku}', note: 'at ${now()}' }],
    count: '${steps.cart.count}',
  },
};

describe('renderWithHoles', () => {
  it('fills in secrets and variables now, and leaves what changes as holes', async () => {
    const { value, holes } = await renderWithHoles(parts, ctx());
    expect(value).toMatchObject({
      base: 'http://api.internal:8080',
      query: { region: 'eu', trace: '' },
      headers: { authorization: 'Bearer secret-of-SHOP_TOKEN', 'x-order': '' },
    });
    expect(holes).toEqual([
      { path: ['params', 'id'], pieces: [{ step: 'order', name: 'id' }], whole: true },
      { path: ['query', 'trace'], pieces: [{ text: 'run-' }, { fn: 'uuid' }], whole: false },
      {
        path: ['headers', 'x-order'],
        pieces: [{ text: 'order ' }, { step: 'order', name: 'id' }],
        whole: false,
      },
      { path: ['body', 'items', 0, 'sku'], pieces: [{ step: 'cart', name: 'sku' }], whole: true },
      {
        path: ['body', 'items', 0, 'note'],
        pieces: [{ text: 'at ' }, { fn: 'now' }],
        whole: false,
      },
      { path: ['body', 'count'], pieces: [{ step: 'cart', name: 'count' }], whole: true },
    ]);
  });

  it('fills to what rendering everything at once gives', async () => {
    const steps = { order: { id: 42 }, cart: { sku: 'DEMO-1', count: 3 } };
    const { value, holes } = await renderWithHoles(parts, ctx());
    expect(fillHoles(value, holes, { steps, ...fixed })).toEqual(
      await render(parts, ctx({ steps })),
    );
  });

  it('keeps a secret that holds "${" as plain text', async () => {
    const tricky = ctx({ secret: async () => 'pa${steps.order.id}ss' });
    const { value, holes } = await renderWithHoles({ password: '${env:PASSWORD}' }, tricky);
    expect(holes).toEqual([]);
    expect(fillHoles(value, holes, { steps: { order: { id: 1 } } })).toEqual({
      password: 'pa${steps.order.id}ss',
    });
  });

  it('reports what cannot be filled in now, as render does', async () => {
    await expect(renderWithHoles({ a: '${vars.missing}' }, ctx())).rejects.toBeInstanceOf(
      RenderError,
    );
    await expect(renderWithHoles({ a: '${steps.' }, ctx())).rejects.toBeInstanceOf(RenderError);
  });
});

describe('fillHoles', () => {
  it('fills a copy, fresh each time, and leaves the value alone', async () => {
    const { value, holes } = await renderWithHoles(
      { id: '${uuid()}', n: 1 },
      ctx({ uuid: undefined }),
    );
    const first = fillHoles(value, holes, { steps: {} }) as { id: string };
    const second = fillHoles(value, holes, { steps: {} }) as { id: string };
    expect(first.id).not.toBe(second.id);
    expect(value).toEqual({ id: '', n: 1 });
  });

  it('fills a value that is one hole itself', async () => {
    const { value, holes } = await renderWithHoles('${steps.order.id}', ctx());
    expect(fillHoles(value, holes, { steps: { order: { id: 7 } } })).toBe(7);
  });

  it('says which step did not save what a hole needs', async () => {
    const { value, holes } = await renderWithHoles({ id: '${steps.order.id}' }, ctx());
    expect(() => fillHoles(value, holes, { steps: {} })).toThrow(
      new FillError('Step order has not run yet, so ${steps.order.id} has no value.'),
    );
    expect(() => fillHoles(value, holes, { steps: { order: {} } })).toThrow(
      'Step order did not save id.',
    );
  });
});
