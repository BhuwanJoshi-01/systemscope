import { msUntilNextCode, totp, totpCounter } from './totp.ts';
import type { TotpSecret } from './totp-secret.ts';

/** Time, as the ledger sees it. Tests swap in a fake one. */
export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

export interface FreshCodeOptions {
  /**
   * Wait for the next code rather than send one with less time left than this, so it does not
   * expire on the way. Default 2 s.
   */
  minRemainingMs?: number;
  signal?: AbortSignal;
}

export interface FreshCode {
  code: string;
  /** How long the ledger waited for a fresh code; shown in the run timeline. */
  waitedMs: number;
}

/** Waiting stops a little after the step boundary, so clocks that differ slightly still agree. */
const PAST_BOUNDARY_MS = 50;

/**
 * Hands out TOTP codes that are never reused. Servers reject a code they have already
 * accepted, and several rejections in a row can lock an account. When the current code was
 * already handed out for a secret, or is about to expire, the ledger waits for the next one.
 */
export class TotpLedger {
  readonly #used = new Map<string, bigint>();
  readonly #clock: Clock;

  constructor(clock: Clock = systemClock) {
    this.#clock = clock;
  }

  /** A code for the secret named `id` (a name, never the secret itself) not handed out before. */
  async next(id: string, secret: TotpSecret, options: FreshCodeOptions = {}): Promise<FreshCode> {
    const { period } = secret.options;
    const minRemaining = Math.min(options.minRemainingMs ?? 2_000, period * 1000 - 1_000);
    const last = this.#used.get(id);
    let waitedMs = 0;
    let now = this.#clock.now();
    // At most a few rounds: one is enough unless the system clock moves backwards.
    for (let round = 0; round < 3; round++) {
      const used = last !== undefined && totpCounter(now, period) <= last;
      const expiring = msUntilNextCode(now, period) < minRemaining;
      if (!used && !expiring) break;
      const wait = msUntilNextCode(now, period) + PAST_BOUNDARY_MS;
      await this.#clock.sleep(wait, options.signal);
      waitedMs += wait;
      now = this.#clock.now();
    }
    this.#used.set(id, totpCounter(now, period));
    return { code: totp(secret.key, now, secret.options), waitedMs };
  }
}
