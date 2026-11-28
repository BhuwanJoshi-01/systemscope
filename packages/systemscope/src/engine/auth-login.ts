import { type AuthProfile, type LoginStep, statusMatches, toMs } from '@systemscope/spec';
import type { SentResponse } from '../http/send.ts';
import type { AuthAddition } from './auth.ts';
import { AuthError } from './auth-oauth2.ts';
import { cookiesOf, extractAll } from './extract.ts';

export type LoginProfile = Extract<AuthProfile, { type: 'login' }>;

/** A signed-in session: what to add to requests, and the values the sign-in saved. */
export interface Session {
  added: AuthAddition;
  /** Values extracted by the sign-in steps, usable as `${name}` in requests. */
  values: Record<string, unknown>;
  expiresAt: number;
  /** Each step's status and time, for the run timeline. Bodies are not kept. */
  steps: { call: string; status: number; ms: number }[];
}

export interface LoginDeps {
  /** Runs one step as a call: plans, renders with the values saved so far, and sends. */
  call: (step: LoginStep, values: Readonly<Record<string, unknown>>) => Promise<SentResponse>;
  /** Fills in a template, such as "Bearer ${token}", with the saved values. */
  render: (template: string, values: Readonly<Record<string, unknown>>) => Promise<string>;
  /** Hides a value from logs and results. */
  track?: (value: string) => void;
}

/** How long a session is reused when the profile does not say (`cacheFor`). */
export const DEFAULT_SESSION_MS = 30 * 60_000;

/**
 * Signs in by calling the project's own endpoints, then reuses the session. Steps run in order;
 * values one step extracts can be used by later steps (sign in, then send a TOTP code).
 */
export class LoginSessions {
  readonly #cache = new Map<string, Session>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** The session cached under `key` (environment and profile id), signing in if needed. */
  async session(key: string, profile: LoginProfile, deps: LoginDeps): Promise<Session> {
    const cached = this.#cache.get(key);
    if (cached && this.#now() < cached.expiresAt) return cached;
    const session = await this.#signIn(profile, deps);
    this.#cache.set(key, session);
    return session;
  }

  /** Drops a session, so the next call signs in again. */
  forget(key: string): void {
    this.#cache.delete(key);
  }

  /** True when the profile asks to sign in again after a call answered with this status. */
  static shouldRefresh(profile: LoginProfile, status: number): boolean {
    return profile.refreshOn?.includes(status) ?? false;
  }

  async #signIn(profile: LoginProfile, deps: LoginDeps): Promise<Session> {
    const values: Record<string, unknown> = {};
    const jar = new Map<string, string>();
    const steps: Session['steps'] = [];

    for (const [index, step] of profile.steps.entries()) {
      const response = await deps.call(step, values);
      steps.push({ call: step.call, status: response.status, ms: response.timings.total });
      const expected = step.expect?.status ?? '2xx';
      if (!statusMatches(expected, response.status)) {
        // Bodies are left out: a failed sign-in may echo what was sent.
        throw new AuthError(
          `Sign-in step ${index + 1} (${step.call}) answered ${response.status}${response.statusText ? ` ${response.statusText}` : ''}.`,
        );
      }
      if (step.extract) {
        const { values: found, problems } = extractAll(step.extract, response);
        if (problems.length > 0) {
          throw new AuthError(`Sign-in step ${index + 1} (${step.call}): ${problems.join(' ')}`);
        }
        for (const [name, value] of Object.entries(found)) {
          values[name] = value;
          if (typeof value === 'string') deps.track?.(value);
        }
      }
      for (const [name, value] of cookiesOf(response.headers)) {
        jar.set(name, value);
        deps.track?.(value);
      }
    }

    const added: AuthAddition = { headers: {}, query: {}, cookies: {} };
    if ('header' in profile.apply) {
      const value = await deps.render(profile.apply.value, values);
      deps.track?.(value);
      added.headers[profile.apply.header.toLowerCase()] = value;
    } else {
      if (jar.size === 0) {
        throw new AuthError('The sign-in set no cookies, so there is no session to send.');
      }
      added.cookies = Object.fromEntries(jar);
    }
    const keep = profile.cacheFor ? toMs(profile.cacheFor) : DEFAULT_SESSION_MS;
    return { added, values, steps, expiresAt: this.#now() + keep };
  }
}
