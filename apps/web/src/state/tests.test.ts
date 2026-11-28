import type { RunRecord, StepRecord } from '@systemscope/spec';
import { describe, expect, it, vi } from 'vitest';
import type { JsonAnswer } from '../api/client.ts';
import { createTestsStore, suiteProgress } from './tests.ts';

type Answer = JsonAnswer;
const answer = (status: number, body: unknown): Answer => ({ status, body }) as Answer;

function testRun(
  test: string,
  status: RunRecord['status'],
  steps: StepRecord[] = [],
  env = 'local',
): RunRecord {
  return {
    id: `run-${test}-${status}`,
    kind: 'test',
    status,
    env,
    label: test,
    test,
    startedAt: new Date().toISOString(),
    steps,
  };
}

describe('the tests store', () => {
  it('starts a suite and follows its runs to the end', async () => {
    const send = vi.fn(async () => answer(202, { tests: ['up', 'smoke'] }));
    const store = createTestsStore(send as never);
    await store.getState().start({ env: 'local', preset: 'smoke' });
    expect(send).toHaveBeenCalledWith('POST', '/api/tests/run', { env: 'local', preset: 'smoke' });
    expect(suiteProgress(store.getState().suite)).toEqual({
      done: 0,
      total: 2,
      failed: 0,
      blocked: 0,
    });

    const up = testRun('up', 'running');
    store.getState().runStarted(up);
    store.getState().stepFinished({
      runId: up.id,
      step: { id: 'health:api', label: 'api is up', status: 'passed', node: 'api' },
    });
    expect(store.getState().board.local?.api?.['up:health:api']?.status).toBe('passed');

    store.getState().runFinished({ ...up, status: 'passed' });
    store.getState().runFinished(testRun('smoke', 'failed'));
    expect(suiteProgress(store.getState().suite)).toEqual({
      done: 2,
      total: 2,
      failed: 1,
      blocked: 0,
    });
    expect(store.getState().running).toEqual({});
    expect(store.getState().latest.local?.smoke?.status).toBe('failed');
  });

  it('counts tests that finished before the runner answered', async () => {
    const store = createTestsStore((async () => {
      store.getState().runFinished(testRun('up', 'passed'));
      return answer(202, { tests: ['up'] });
    }) as never);
    await store.getState().start({ env: 'local', ids: ['up'] });
    expect(suiteProgress(store.getState().suite)?.done).toBe(1);
  });

  it('asks before calls that change data, then runs with the answer', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(answer(428, { confirmId: 'c1', reason: 'These tests make calls…' }))
      .mockResolvedValueOnce(answer(202, { tests: ['order'] }));
    const store = createTestsStore(send as never);
    await store.getState().start({ env: 'shared', ids: ['order'] });
    expect(store.getState().pending).toMatchObject({
      kind: 'confirm',
      reason: 'These tests make calls…',
    });
    await store.getState().confirm();
    expect(send).toHaveBeenLastCalledWith('POST', '/api/tests/run', {
      env: 'shared',
      ids: ['order'],
      confirm: 'c1',
    });
    expect(store.getState().pending).toBeUndefined();
  });

  it('asks for the name of a locked environment, and runs once it is unlocked', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(answer(403, { code: 'locked', error: 'prod is locked.' }))
      .mockResolvedValueOnce(answer(400, { error: 'Type prod to unlock it.' }))
      .mockResolvedValueOnce(answer(200, { ok: true }))
      .mockResolvedValueOnce(answer(202, { tests: ['up'] }));
    const store = createTestsStore(send as never);
    await store.getState().start({ env: 'prod', preset: 'smoke' });
    expect(store.getState().pending).toEqual({
      kind: 'unlock',
      env: 'prod',
      request: { env: 'prod', preset: 'smoke' },
    });
    expect(await store.getState().unlock('prdo')).toBe('Type prod to unlock it.');
    expect(await store.getState().unlock('prod')).toBeUndefined();
    expect(send).toHaveBeenCalledWith('POST', '/api/unlock', { env: 'prod', name: 'prod' });
    expect(store.getState().suite?.tests).toEqual(['up']);
  });

  it('explains refusals in plain words', async () => {
    const store = createTestsStore((async () =>
      answer(403, { code: 'untrusted', error: 'not trusted' })) as never);
    await store.getState().start({ env: 'local', preset: 'smoke' });
    expect(store.getState().problem).toBe(
      'Trust this workspace first: the banner above shows what it may reach.',
    );
    store.getState().dismiss();
    expect(store.getState().problem).toBeUndefined();
  });

  it('ignores runs that are not tests, and steps of runs it never saw start', () => {
    const store = createTestsStore((async () => answer(202, { tests: [] })) as never);
    store.getState().runFinished({ ...testRun('x', 'passed'), kind: 'request', test: undefined });
    store.getState().stepFinished({
      runId: 'unknown',
      step: { id: 's', label: 's', status: 'passed', node: 'api' },
    });
    expect(store.getState().latest).toEqual({});
    expect(store.getState().board).toEqual({});
  });
});
