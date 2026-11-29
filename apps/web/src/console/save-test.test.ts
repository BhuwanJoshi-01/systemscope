import { describe, expect, it } from 'vitest';
import { EMPTY_DRAFT } from './draft.ts';
import { testFromDraft } from './save-test.ts';

const draft = {
  ...EMPTY_DRAFT,
  endpoint: 'api.orders.get',
  node: 'api',
  params: [
    { key: 'id', value: '42' },
    { key: '', value: 'ignored' },
  ],
  query: [{ key: 'expand', value: 'items' }],
  headers: [
    { key: 'Accept-Language', value: 'en' },
    { key: 'Authorization', value: 'Bearer secret-value' },
    { key: 'X-Api-Key', value: 'k' },
  ],
  body: '',
  auth: 'shopper',
};

describe('saving a Console call as a test', () => {
  it('keeps the endpoint, what was entered, and the environment it went to', () => {
    expect(testFromDraft(draft, 'latency', 'local', new Set())).toEqual({
      id: 'api-orders-get-latency',
      test: {
        type: 'latency',
        target: 'api.orders.get',
        env: ['local'],
        auth: 'shopper',
        params: { id: '42' },
        query: { expand: 'items' },
        headers: { 'Accept-Language': 'en' },
      },
      dropped: ['Authorization', 'X-Api-Key'],
    });
  });

  it('keeps a JSON body as data, and picks a free id', () => {
    const saved = testFromDraft(
      { ...draft, body: '{ "sku": "A-1" }', headers: [] },
      'contract',
      'local',
      new Set(['api-orders-get-contract']),
    );
    expect(saved).toMatchObject({
      id: 'api-orders-get-contract-2',
      test: { body: { sku: 'A-1' } },
    });
  });

  it('needs an endpoint on the map', () => {
    expect(testFromDraft({ ...draft, endpoint: '' }, 'latency', 'local', new Set())).toEqual({
      problem: 'Only a call to an endpoint on the map can become a test.',
    });
  });
});
