import { environmentPolicy } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import {
  type CallFacts,
  CONFIRM_MS,
  ConfirmationStore,
  decide,
  UNLOCK_MS,
  UnlockStore,
} from '../src/guards/policy.ts';

const local = environmentPolicy({ kind: 'local' });
const staging = environmentPolicy({ kind: 'staging', readOnly: true });
const shared = environmentPolicy({ kind: 'staging' });
const production = environmentPolicy({ kind: 'production' });
const paranoid = environmentPolicy({ kind: 'staging', confirm: 'all' });

const get: CallFacts = { kind: 'request', mutating: false, label: 'GET /orders' };
const post: CallFacts = { kind: 'request', mutating: true, label: 'POST /orders' };
const fresh = { unlocked: false, confirmed: false };

describe('decide', () => {
  it('lets anything through on a local environment', () => {
    expect(decide(local, 'local', post, fresh)).toEqual({ action: 'allow' });
  });

  it('blocks calls that change data on a read-only environment', () => {
    expect(decide(staging, 'staging', get, fresh)).toEqual({ action: 'allow' });
    expect(decide(staging, 'staging', post, { unlocked: true, confirmed: true })).toMatchObject({
      action: 'block',
      code: 'read-only',
      reason: expect.stringContaining('POST /orders can change data'),
    });
  });

  it('asks before calls that change data elsewhere, until confirmed', () => {
    expect(decide(shared, 'staging', get, fresh)).toEqual({ action: 'allow' });
    expect(decide(shared, 'staging', post, fresh)).toEqual({
      action: 'confirm',
      reason: 'POST /orders can change data in staging. Send it?',
    });
    expect(decide(shared, 'staging', post, { unlocked: false, confirmed: true })).toEqual({
      action: 'allow',
    });
  });

  it('asks before every call when confirm is all', () => {
    expect(decide(paranoid, 'staging', get, fresh)).toEqual({
      action: 'confirm',
      reason: 'staging asks before every call. Send GET /orders?',
    });
  });

  it('keeps production locked, then read-only once unlocked', () => {
    expect(decide(production, 'production', get, fresh)).toMatchObject({
      action: 'block',
      code: 'locked',
      reason: expect.stringContaining('--allow-env production'),
    });
    expect(decide(production, 'production', get, { unlocked: true, confirmed: false })).toEqual({
      action: 'allow',
    });
    expect(
      decide(production, 'production', post, { unlocked: true, confirmed: true }),
    ).toMatchObject({ action: 'block', code: 'read-only' });
  });

  it('allows load tests only where the rules say so', () => {
    const load = (allLocal: boolean): CallFacts => ({
      kind: 'load',
      mutating: false,
      label: 'GET /products',
      allLocal,
    });
    expect(decide(local, 'local', load(true), fresh)).toEqual({ action: 'allow' });
    expect(decide(local, 'local', load(false), fresh)).toMatchObject({
      code: 'load-not-allowed',
      reason: expect.stringContaining('private network'),
    });
    const allowed = environmentPolicy({ kind: 'staging', allowLoad: true, confirm: 'none' });
    expect(decide(allowed, 'staging', load(false), fresh)).toEqual({ action: 'allow' });
    expect(
      decide(production, 'production', load(true), { unlocked: true, confirmed: true }),
    ).toMatchObject({ code: 'load-not-allowed', reason: expect.stringContaining('k6') });
  });
});

describe('UnlockStore', () => {
  it('unlocks only when the exact name is typed, for 15 minutes', () => {
    let now = 0;
    const unlocks = new UnlockStore(() => now);
    expect(unlocks.unlock('production', 'Production')).toBe(false);
    expect(unlocks.unlock('production', ' production ')).toBe(true);
    expect(unlocks.isUnlocked('production')).toBe(true);
    now = UNLOCK_MS - 1;
    expect(unlocks.isUnlocked('production')).toBe(true);
    now = UNLOCK_MS;
    expect(unlocks.isUnlocked('production')).toBe(false);
  });

  it('can lock again at once', () => {
    const unlocks = new UnlockStore(() => 0);
    unlocks.unlock('staging', 'staging');
    unlocks.lock('staging');
    expect(unlocks.isUnlocked('staging')).toBe(false);
  });
});

describe('ConfirmationStore', () => {
  it('confirms once, only the call it was asked about', () => {
    const confirmations = new ConfirmationStore(() => 0);
    const id = confirmations.ask('POST /orders #1');
    expect(confirmations.redeem(id, 'DELETE /orders/1')).toBe(false);
    // A wrong attempt uses the question up.
    expect(confirmations.redeem(id, 'POST /orders #1')).toBe(false);
    const again = confirmations.ask('POST /orders #1');
    expect(confirmations.redeem(again, 'POST /orders #1')).toBe(true);
    expect(confirmations.redeem(again, 'POST /orders #1')).toBe(false);
  });

  it('expires unanswered questions', () => {
    let now = 0;
    const confirmations = new ConfirmationStore(() => now);
    const id = confirmations.ask('call');
    now = CONFIRM_MS;
    expect(confirmations.redeem(id, 'call')).toBe(false);
    expect(confirmations.redeem('made-up-id', 'call')).toBe(false);
  });

  it('gives every question a different id', () => {
    const confirmations = new ConfirmationStore();
    expect(confirmations.ask('a')).not.toBe(confirmations.ask('a'));
  });
});
