import { type AuthProfile, toMs } from '@systemscope/spec';
import type { HttpRequest } from '../http/client.ts';
import type { SentResponse } from '../http/send.ts';

export type OAuth2Profile = Extract<AuthProfile, { type: 'oauth2' }>;

/** Signing in failed; the message says what the server or the profile got wrong. */
export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

/** Tokens are refreshed this long before they expire, so none runs out on the way. */
const EARLY_MS = 30_000;
/** How long to keep a token whose answer gives no expiry, unless `cacheFor` says otherwise. */
const DEFAULT_KEEP_MS = 5 * 60_000;

export interface OAuth2Deps {
  /** Fills in one template string (resolving secrets through the runner). */
  render: (template: string) => Promise<string>;
  /** Sends a request through the guards. */
  send: (request: HttpRequest) => Promise<SentResponse>;
  /** Hides a value from logs and results. */
  track?: (value: string) => void;
}

/**
 * OAuth 2 client credentials: posts the client id and secret to the token URL (form-encoded,
 * the client_secret_post method most providers accept), then sends the access token as a
 * bearer token. Tokens are kept until shortly before they expire, or for `cacheFor`.
 */
export class OAuth2Tokens {
  readonly #cache = new Map<string, { token: string; expiresAt: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** A valid access token for the profile cached under `key` (environment and profile id). */
  async token(key: string, profile: OAuth2Profile, deps: OAuth2Deps): Promise<string> {
    const cached = this.#cache.get(key);
    if (cached && this.#now() < cached.expiresAt) return cached.token;

    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: await deps.render(profile.clientId),
      client_secret: await deps.render(profile.clientSecret),
    });
    if (profile.scope) form.set('scope', await deps.render(profile.scope));
    if (profile.audience) form.set('audience', await deps.render(profile.audience));

    const tokenUrl = await deps.render(profile.tokenUrl);
    const response = await deps.send({
      method: 'POST',
      url: tokenUrl,
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
    });
    let answer: Record<string, unknown> = {};
    try {
      answer = JSON.parse(Buffer.from(response.body).toString('utf8')) as Record<string, unknown>;
    } catch {
      // Handled below: no token in a body that is not JSON.
    }
    if (response.status < 200 || response.status > 299) {
      const reason = [answer.error, answer.error_description].filter((v) => typeof v === 'string');
      throw new AuthError(
        `The token URL answered ${response.status}${reason.length ? `: ${reason.join(': ')}` : ''}.`,
      );
    }
    const token = answer.access_token;
    if (typeof token !== 'string' || token === '') {
      throw new AuthError('The token URL answered without an access_token.');
    }
    deps.track?.(token);

    const expiresIn = typeof answer.expires_in === 'number' ? answer.expires_in * 1000 : undefined;
    const keep = profile.cacheFor
      ? toMs(profile.cacheFor)
      : expiresIn !== undefined
        ? Math.max(0, expiresIn - EARLY_MS)
        : DEFAULT_KEEP_MS;
    this.#cache.set(key, { token, expiresAt: this.#now() + keep });
    return token;
  }

  /** Drops a cached token, for example after the API answered 401 with it. */
  forget(key: string): void {
    this.#cache.delete(key);
  }
}
