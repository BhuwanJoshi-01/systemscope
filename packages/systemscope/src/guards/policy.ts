import { randomBytes } from 'node:crypto';
import type { EnvironmentPolicy } from '@systemscope/spec';

/** What kind of work a call is part of. */
export type CallKind = 'request' | 'probe' | 'test' | 'flow' | 'load';

export interface CallFacts {
  kind: CallKind;
  /** True when the call can change data (see `isMutating` in the spec). */
  mutating: boolean;
  /** How the call is shown in messages, for example "POST /orders". */
  label: string;
  /** For load tests: true when every host is on this machine or a private network. */
  allLocal?: boolean;
}

export type Decision =
  | { action: 'allow' }
  /** Ask the person first: the runner answers 428 with a confirmation id. */
  | { action: 'confirm'; reason: string }
  | { action: 'block'; code: 'locked' | 'read-only' | 'load-not-allowed'; reason: string };

/**
 * The safety rules of an environment applied to one call. Guards live in the runner, so the
 * UI, the CLI and agents all get the same answer.
 */
export function decide(
  policy: EnvironmentPolicy,
  envId: string,
  facts: CallFacts,
  state: { unlocked: boolean; confirmed: boolean },
): Decision {
  if (policy.locked && !state.unlocked) {
    return {
      action: 'block',
      code: 'locked',
      reason: `${envId} is locked. Unlock it by typing its name (it stays unlocked for 15 minutes), or pass --allow-env ${envId} on the command line.`,
    };
  }
  if (policy.readOnly && facts.mutating) {
    return {
      action: 'block',
      code: 'read-only',
      reason: `${envId} is read-only, and ${facts.label} can change data. Only calls that cannot change data are allowed there.`,
    };
  }
  if (facts.kind === 'load') {
    const allowed = policy.allowLoad === 'auto' ? facts.allLocal === true : policy.allowLoad;
    if (!allowed) {
      return {
        action: 'block',
        code: 'load-not-allowed',
        reason:
          policy.allowLoad === false
            ? `Load tests are not allowed in ${envId}. Export the test for k6 to run it with your own tooling.`
            : `Load tests in ${envId} need every address to be on this machine or a private network, or allowLoad: true in the manifest.`,
      };
    }
  }
  if (
    !state.confirmed &&
    (policy.confirm === 'all' || (policy.confirm === 'mutating' && facts.mutating))
  ) {
    return {
      action: 'confirm',
      reason: facts.mutating
        ? `${facts.label} can change data in ${envId}. Send it?`
        : `${envId} asks before every call. Send ${facts.label}?`,
    };
  }
  return { action: 'allow' };
}

/** How long an unlocked environment stays unlocked. */
export const UNLOCK_MS = 15 * 60 * 1000;

/** Environments the person unlocked by typing their name. Kept in memory only. */
export class UnlockStore {
  readonly #until = new Map<string, number>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Unlocks `envId` when `typed` is exactly its name. Returns whether it worked. */
  unlock(envId: string, typed: string): boolean {
    if (typed.trim() !== envId) return false;
    this.#until.set(envId, this.#now() + UNLOCK_MS);
    return true;
  }

  isUnlocked(envId: string): boolean {
    const until = this.#until.get(envId);
    if (until === undefined) return false;
    if (this.#now() >= until) {
      this.#until.delete(envId);
      return false;
    }
    return true;
  }

  lock(envId: string): void {
    this.#until.delete(envId);
  }
}

/** How long a confirmation question stays open. */
export const CONFIRM_MS = 2 * 60 * 1000;

/**
 * Open "Send it?" questions. Each answer works once, only for the exact call it was asked
 * about (its fingerprint), and only for a short time, so confirming one call can never send
 * another.
 */
export class ConfirmationStore {
  readonly #open = new Map<string, { fingerprint: string; expires: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Opens a question about the call with this fingerprint; returns its id. */
  ask(fingerprint: string): string {
    this.#sweep();
    const id = randomBytes(12).toString('base64url');
    this.#open.set(id, { fingerprint, expires: this.#now() + CONFIRM_MS });
    return id;
  }

  /** True, once, when `id` was asked about this very call and has not expired. */
  redeem(id: string, fingerprint: string): boolean {
    const open = this.#open.get(id);
    if (!open) return false;
    this.#open.delete(id);
    return open.fingerprint === fingerprint && this.#now() < open.expires;
  }

  #sweep(): void {
    const now = this.#now();
    for (const [id, open] of this.#open) if (now >= open.expires) this.#open.delete(id);
  }
}
