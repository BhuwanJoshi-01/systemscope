import type { StepRecord } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { describeChecks, type HealthBoard, healthOf, recordStep } from './health.ts';

const step = (
  id: string,
  status: StepRecord['status'],
  extra: Partial<StepRecord> = {},
): StepRecord => ({
  id,
  label: id,
  status,
  node: 'api',
  ...extra,
});

describe('healthOf', () => {
  it('fails on any failure, then blocks, then passes; skips say nothing', () => {
    const check = (status: StepRecord['status']) => ({ status, label: 'x', test: 't' });
    expect(healthOf({ a: check('passed'), b: check('failed') })).toBe('failing');
    expect(healthOf({ a: check('passed'), b: check('error') })).toBe('failing');
    expect(healthOf({ a: check('passed'), b: check('blocked') })).toBe('blocked');
    expect(healthOf({ a: check('passed'), b: check('skipped') })).toBe('ok');
    expect(healthOf({ a: check('skipped') })).toBeUndefined();
    expect(healthOf(undefined)).toBeUndefined();
  });
});

describe('recordStep', () => {
  it('keeps the latest result of each check, per environment and node', () => {
    let board: HealthBoard = {};
    board = recordStep(board, 'local', 'up', step('health:api', 'failed', { error: '503' }));
    board = recordStep(board, 'local', 'smoke', step('api.products', 'passed'));
    board = recordStep(board, 'staging', 'up', step('health:api', 'passed'));
    expect(healthOf(board.local?.api)).toBe('failing');
    expect(healthOf(board.staging?.api)).toBe('ok');
    board = recordStep(
      board,
      'local',
      'up',
      step('health:api', 'passed', {
        probe: { kind: 'http', target: 'api:80', ms: 2, timings: {}, detail: '200 OK' },
      }),
    );
    expect(healthOf(board.local?.api)).toBe('ok');
    expect(board.local?.api?.['up:health:api']).toEqual({
      status: 'passed',
      label: 'health:api',
      test: 'up',
      detail: '200 OK',
    });
  });

  it('ignores steps that are not about a node, or not finished', () => {
    const board: HealthBoard = {};
    expect(recordStep(board, 'local', 'up', step('x', 'passed', { node: undefined }))).toBe(board);
    expect(recordStep(board, 'local', 'up', step('x', 'running'))).toBe(board);
  });

  it('leaves load tests out: holding up under load is not the same as being healthy', () => {
    const board: HealthBoard = {};
    const load = {
      target: 'api.products',
      durationMs: 1000,
      sent: 10,
      done: 10,
      errors: 10,
      dropped: 0,
      throughput: 10,
      saturatedSeconds: 0,
      strict: false,
      seconds: [],
    };
    expect(recordStep(board, 'local', 'busy', step('load', 'failed', { load }))).toBe(board);
  });
});

describe('describeChecks', () => {
  it('lists problems first and leaves skips out', () => {
    expect(
      describeChecks({
        a: { status: 'passed', label: 'api is up', test: 'up', detail: '200 OK' },
        b: {
          status: 'failed',
          label: 'GET /broken',
          test: 'smoke',
          detail: 'expected 2xx, got 500',
        },
        c: { status: 'skipped', label: 'GET /later', test: 'smoke' },
      }),
    ).toBe('GET /broken: expected 2xx, got 500\napi is up: 200 OK');
  });
});
