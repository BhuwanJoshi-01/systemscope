import type { SecretSource } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { type RenderContext, RenderError, render } from '../src/engine/render.ts';

function context(overrides: Partial<RenderContext> = {}) {
  const asked: string[] = [];
  const ctx: RenderContext = {
    vars: { region: 'eu', port: 4401, flags: { beta: true } },
    steps: { order: { id: 'ord-7' } },
    values: { token: 'tok-1' },
    secret: async (source: SecretSource) => {
      const name = source.kind === 'env' ? source.name : source.kind;
      asked.push(name);
      return `secret-of-${name}`;
    },
    now: () => new Date('2026-11-29T10:00:00.000Z'),
    uuid: () => '0b9f3c4a-1111-2222-3333-444455556666',
    ...overrides,
  };
  return { ctx, asked };
}

describe('render', () => {
  it('fills in variables, step values and sign-in values', async () => {
    const { ctx } = context();
    expect(
      await render(
        {
          url: 'https://${vars.region}.api.example.com:${vars.port}/orders/${steps.order.id}',
          headers: { authorization: 'Bearer ${token}' },
        },
        ctx,
      ),
    ).toEqual({
      url: 'https://eu.api.example.com:4401/orders/ord-7',
      headers: { authorization: 'Bearer tok-1' },
    });
  });

  it('keeps the type of a value that is a whole placeholder', async () => {
    const { ctx } = context();
    expect(
      await render({ port: '${vars.port}', flags: '${vars.flags}', label: 'p${vars.port}' }, ctx),
    ).toEqual({ port: 4401, flags: { beta: true }, label: 'p4401' });
  });

  it('resolves each secret once, in order', async () => {
    const { ctx, asked } = context();
    const result = await render(
      { a: '${env:PASSWORD}', b: 'x ${env:CODE} y', c: ['${env:PASSWORD}', '${env:CODE}'] },
      ctx,
    );
    expect(asked).toEqual(['PASSWORD', 'CODE']);
    expect(result).toEqual({
      a: 'secret-of-PASSWORD',
      b: 'x secret-of-CODE y',
      c: ['secret-of-PASSWORD', 'secret-of-CODE'],
    });
  });

  it('runs the built-in functions', async () => {
    const { ctx } = context();
    expect(
      await render(
        { id: '${uuid()}', at: '${now()}', ms: '${timestamp()}', email: '${randomEmail()}' },
        ctx,
      ),
    ).toEqual({
      id: '0b9f3c4a-1111-2222-3333-444455556666',
      at: '2026-11-29T10:00:00.000Z',
      ms: 1_795_946_400_000,
      email: 'ss-0b9f3c4a@example.com',
    });
  });

  it('lists everything that cannot be filled in', async () => {
    const { ctx } = context();
    const error = await render(
      ['${vars.missing}', '${steps.payment.id}', '${steps.order.total}', '${session}'],
      ctx,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).problems).toEqual([
      'There is no variable vars.missing in this environment.',
      'Step payment has not run yet, so ${steps.payment.id} has no value.',
      'Step order did not save total.',
      '${session} has no value yet; it comes from a sign-in step or an extract.',
    ]);
  });

  it('reports malformed placeholders before resolving any secret', async () => {
    const { ctx, asked } = context();
    const error = await render({ a: '${env:OK}', b: '${nope:x}' }, ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RenderError);
    expect(asked).toEqual([]);
  });

  it('never reads a variable from the prototype chain', async () => {
    const { ctx } = context();
    const error = await render('${vars.constructor}', ctx).catch((e: unknown) => e);
    expect((error as RenderError).problems).toEqual([
      'There is no variable vars.constructor in this environment.',
    ]);
  });
});
