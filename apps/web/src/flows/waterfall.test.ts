import type { StepRecord } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { waterfall } from './waterfall.ts';

const step = (
  id: string,
  offsetMs: number,
  durationMs: number,
  extra: Partial<StepRecord> = {},
): StepRecord => ({
  id,
  label: id,
  status: 'passed',
  offsetMs,
  durationMs,
  ...extra,
});

describe('a flow run in time', () => {
  it('places each step by when it started and how long it took', () => {
    const { totalMs, rows } = waterfall([
      step('order', 0, 100),
      step('hop', 100, 0, { hop: 'api -> jobs', status: 'skipped' }),
      step('paid', 100, 300),
    ]);
    expect(totalMs).toBe(400);
    expect(rows.map((r) => [r.step.id, r.start, r.width, r.mark])).toEqual([
      ['order', 0, 0.25, false],
      ['hop', 0.25, 0, true],
      ['paid', 0.25, 0.75, false],
    ]);
  });

  it('copes with a run that took no time, or steps without timings', () => {
    const { totalMs, rows } = waterfall([{ id: 'x', label: 'x', status: 'error' }]);
    expect(totalMs).toBe(1);
    expect(rows[0]).toMatchObject({ start: 0, width: 0 });
  });
});
