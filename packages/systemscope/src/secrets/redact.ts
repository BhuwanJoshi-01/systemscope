/** What a hidden value is replaced with, everywhere. */
export const REDACTED = '[redacted]';

/**
 * Values shorter than this are not tracked: hiding "1" or "ab" everywhere would garble every
 * log. Secrets that short are rare, and the field and header rules below still hide them.
 */
export const MIN_TRACKED_LENGTH = 4;

/** Headers that always carry credentials. */
const SECRET_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-csrf-token',
  'x-xsrf-token',
]);

/** A field holds a secret when its name, without case, `-`, `_` or `.`, contains one of these… */
const SECRET_WORDS = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'accesskey',
  'privatekey',
  'credential',
  'authorization',
  'cookie',
  'sessionid',
];

/** …or is exactly one of these. Short words only match whole names: "footprint" is not "otp". */
const SECRET_NAMES = new Set([
  'otp',
  'totp',
  'pin',
  'cvv',
  'cvc',
  'ssn',
  'session',
  'sid',
  'auth',
  'key',
]);

const normalize = (name: string) => name.toLowerCase().replace(/[-_.\s]/g, '');
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type HeaderValue = string | readonly string[] | undefined;

/**
 * Hides secrets wherever they could escape: strings, headers, URLs and request or response
 * bodies. Every result, event, log line and error goes through it before it leaves the runner.
 */
export class Redactor {
  readonly #values = new Set<string>();
  #extraKeys: Set<string>;
  #pattern: RegExp | undefined;

  /** `extraKeys`: the manifest's `redact.keys`, more header or field names to hide. */
  constructor(extraKeys: readonly string[] = []) {
    this.#extraKeys = new Set(extraKeys.map(normalize));
  }

  /**
   * Replaces the manifest's extra field names (`redact.keys`) when the manifest changes.
   * Tracked values are kept: a token resolved earlier must stay hidden.
   */
  setExtraKeys(keys: readonly string[]): void {
    this.#extraKeys = new Set(keys.map(normalize));
  }

  /**
   * Remembers a secret value to hide it everywhere, in each form it can take on the way out: as
   * it is, URL-encoded, form-encoded (query strings and form bodies write a space as `+` and
   * encode `!'()~`, unlike encodeURIComponent) and JSON-escaped.
   */
  track(value: string): void {
    if (value.length < MIN_TRACKED_LENGTH) return;
    const forms = [
      value,
      encodeURIComponent(value),
      new URLSearchParams({ v: value }).toString().slice(2),
      JSON.stringify(value).slice(1, -1),
    ];
    for (const form of forms) {
      this.#values.add(form);
    }
    this.#pattern = undefined;
  }

  /** True when a header or field name holds a secret. */
  isSecretKey(name: string): boolean {
    const key = normalize(name);
    return (
      this.#extraKeys.has(key) ||
      SECRET_NAMES.has(key) ||
      SECRET_WORDS.some((word) => key.includes(word))
    );
  }

  /** The text with every tracked value replaced, longest first. */
  string(text: string): string {
    if (this.#values.size === 0) return text;
    this.#pattern ??= new RegExp(
      [...this.#values]
        .sort((a, b) => b.length - a.length)
        .map(escapeRegExp)
        .join('|'),
      'g',
    );
    return text.replace(this.#pattern, REDACTED);
  }

  /** One header's value. The auth scheme stays visible ("Bearer [redacted]"): it helps debugging. */
  header(name: string, value: string): string {
    const lower = name.toLowerCase();
    if (lower === 'authorization' || lower === 'proxy-authorization') {
      const scheme = /^(\S+)\s+\S/.exec(value);
      return scheme ? `${scheme[1]} ${REDACTED}` : REDACTED;
    }
    if (lower === 'cookie') return value.replace(/=([^;]*)/g, `=${REDACTED}`);
    if (lower === 'set-cookie') return value.replace(/^([^=;]+=)[^;]*/, `$1${REDACTED}`);
    if (SECRET_HEADERS.has(lower) || this.isSecretKey(name)) return REDACTED;
    return this.string(value);
  }

  /** All headers, with lists (such as several Set-Cookie headers) handled one by one. */
  headers(headers: Readonly<Record<string, HeaderValue>>): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined) continue;
      out[name] =
        typeof value === 'string'
          ? this.header(name, value)
          : value.map((item) => this.header(name, item));
    }
    return out;
  }

  /** A URL with its password, secret query parameters and tracked values hidden. */
  url(url: string): string {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return this.string(url);
    }
    if (parsed.password) parsed.password = REDACTED;
    for (const key of new Set(parsed.searchParams.keys())) {
      if (this.isSecretKey(key)) parsed.searchParams.set(key, REDACTED);
    }
    return this.string(parsed.toString().replaceAll(encodeURIComponent(REDACTED), REDACTED));
  }

  /**
   * A deep copy of a body or any other data: fields with secret names are hidden, and tracked
   * values are replaced inside every string. The input is not changed.
   */
  value<T>(input: T): T {
    const seen = new WeakSet<object>();
    const walk = (value: unknown, key?: string): unknown => {
      if (
        key !== undefined &&
        this.isSecretKey(key) &&
        value !== null &&
        typeof value !== 'object'
      ) {
        return REDACTED;
      }
      if (typeof value === 'string') return this.string(value);
      if (value === null || typeof value !== 'object') return value;
      if (seen.has(value)) return '[circular]';
      seen.add(value);
      if (Array.isArray(value)) return value.map((item) => walk(item));
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = walk(v, k);
      return out;
    };
    return walk(input) as T;
  }
}
