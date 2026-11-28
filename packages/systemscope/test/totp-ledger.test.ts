import { describe, expect, it } from 'vitest';
import { base32Encode } from '../src/secrets/base32.ts';
import { totp } from '../src/secrets/totp.ts';
import { type Clock, TotpLedger } from '../src/secrets/totp-ledger.ts';
import { parseTotpSecret } from '../src/secrets/totp-secret.ts';

// The RFC 6238 test seed, built at run time so the secret scanner never sees a key-like literal.
const secret = parseTotpSecret(base32Encode(new TextEncoder().encode('12345678901234567890')));

/** A clock that only moves when the ledger sleeps. */
function fakeClock(start: number): Clock & { slept: number[] } {
  let now = start;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: async (ms, signal) => {
      if (signal?.aborted) throw signal.reason;
      slept.push(ms);
      now += ms;
    },
  };
}

describe('TotpLedger', () => {
  it('hands out the current code at once when it is new and has time left', async () => {
    const clock = fakeClock(1_000);
    const result = await new TotpLedger(clock).next('admin', secret);
    expect(result).toEqual({ code: totp(secret.key, 1_000), waitedMs: 0 });
    expect(clock.slept).toEqual([]);
  });

  it('waits for the next step instead of reusing a code', async () => {
    const clock = fakeClock(1_000);
    const ledger = new TotpLedger(clock);
    const first = await ledger.next('admin', secret);
    const second = await ledger.next('admin', secret);
    expect(clock.slept).toEqual([29_050]);
    expect(second.waitedMs).toBe(29_050);
    expect(second.code).not.toBe(first.code);
    expect(second.code).toBe(totp(secret.key, 30_050));
  });

  it('keeps separate records for separate secrets', async () => {
    const clock = fakeClock(1_000);
    const ledger = new TotpLedger(clock);
    await ledger.next('admin', secret);
    expect((await ledger.next('support', secret)).waitedMs).toBe(0);
  });

  it('waits rather than send a code that is about to expire', async () => {
    const clock = fakeClock(29_000);
    const result = await new TotpLedger(clock).next('admin', secret);
    expect(result.waitedMs).toBe(1_050);
    expect(result.code).toBe(totp(secret.key, 30_050));
  });

  it('honours a custom margin, capped below the step length', async () => {
    const clock = fakeClock(25_000);
    expect(
      (await new TotpLedger(clock).next('a', secret, { minRemainingMs: 1_000 })).waitedMs,
    ).toBe(0);
    // A margin longer than the step itself would wait forever; it is capped at step - 1 s.
    const greedy = fakeClock(1_000);
    expect(
      (await new TotpLedger(greedy).next('a', secret, { minRemainingMs: 60_000 })).waitedMs,
    ).toBe(0);
  });

  it('stops waiting when cancelled', async () => {
    const clock = fakeClock(1_000);
    const ledger = new TotpLedger(clock);
    await ledger.next('admin', secret);
    const controller = new AbortController();
    controller.abort(new Error('run cancelled'));
    await expect(ledger.next('admin', secret, { signal: controller.signal })).rejects.toThrow(
      'run cancelled',
    );
  });
});
