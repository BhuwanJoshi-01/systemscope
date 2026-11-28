import { describe, expect, it } from 'vitest';
import { defaultBudget, TECH_CATALOG, techInfo, techName } from '../src/catalog.ts';

describe('TECH_CATALOG', () => {
  it('has a name, category and description for every entry', () => {
    for (const [id, info] of Object.entries(TECH_CATALOG)) {
      expect(id).toMatch(/^[a-z0-9-]+$/);
      expect(info.name.length, id).toBeGreaterThan(0);
      expect(info.description.endsWith('.'), id).toBe(true);
    }
  });

  it('gives datastores, queues and external services a latency ballpark', () => {
    for (const [id, info] of Object.entries(TECH_CATALOG)) {
      if (['database', 'cache', 'search', 'storage', 'email'].includes(info.category)) {
        expect(info.typical, id).toBeDefined();
      }
      if (info.typical) expect(info.typical.minMs, id).toBeLessThan(info.typical.maxMs);
    }
  });

  it('covers the tech used by the demo manifest', () => {
    for (const id of [
      'typescript',
      'react',
      'vite',
      'node',
      'express',
      'bullmq',
      'postgresql',
      'redis',
      'meilisearch',
      's3',
      'stripe',
      'smtp',
    ]) {
      expect(techInfo(id), id).toBeDefined();
    }
  });
});

describe('lookups', () => {
  it('is case-insensitive and falls back to the id', () => {
    expect(techName('PostgreSQL')).toBe('PostgreSQL');
    expect(techName('in-house-thing')).toBe('in-house-thing');
  });

  it('uses the node budget, else a default for its kind', () => {
    expect(defaultBudget('cache')).toEqual({ p95: '5ms' });
    expect(defaultBudget('cache', { p95: '2ms' })).toEqual({ p95: '2ms' });
    expect(defaultBudget('other')).toBeUndefined();
  });
});
