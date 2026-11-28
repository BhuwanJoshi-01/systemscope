import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RunRecord, RunSummary, TrustPayload } from '@systemscope/spec';
import { LoginSessions } from '../engine/auth-login.ts';
import { OAuth2Tokens } from '../engine/auth-oauth2.ts';
import { CallEngine, type CallOutcome, type CallRequest } from '../engine/call-engine.ts';
import { ConfirmationStore, UnlockStore } from '../guards/policy.ts';
import type { SendOptions } from '../http/client.ts';
import type { LoadedManifest } from '../manifest/load.ts';
import { EventLog, ensureDataDir, RunStore } from '../runs/store.ts';
import { Redactor } from '../secrets/redact.ts';
import { TotpLedger } from '../secrets/totp-ledger.ts';
import { reachOf } from '../trust/reach.ts';
import type { TrustStore } from '../trust/store.ts';
import type { EventHub } from './events.ts';

export interface CallServiceOptions {
  /** Where the manifest comes from: calls always use the last version that loaded. */
  workspace: { readonly lastGood: LoadedManifest | undefined };
  trust: TrustStore;
  /** Real paths outside projects the user allowed `${file:}` to read. */
  allowFiles: readonly string[];
  /** Live events for the UI. */
  hub?: EventHub;
  /** The runner's data folder for stored runs; nothing is stored without one. */
  dataDir?: string;
  processEnv?: NodeJS.ProcessEnv;
  sendOptions?: SendOptions;
}

/** No manifest has loaded yet, so there is nothing to call. */
export class NoManifestError extends Error {
  constructor() {
    super('No manifest has loaded yet. Fix the problems in systemscope.yaml first.');
    this.name = 'NoManifestError';
  }
}

/**
 * Trust, calls, unlocks and stored runs for the workspace the runner serves. State that must
 * outlive manifest edits (tracked secrets, the TOTP ledger, unlocks, open confirmations, login
 * sessions and OAuth tokens) lives here; a fresh engine is built for each call.
 */
export class CallService {
  readonly redactor = new Redactor();
  readonly #o: CallServiceOptions;
  readonly #ledger = new TotpLedger();
  readonly #unlocks = new UnlockStore();
  readonly #confirmations = new ConfirmationStore();
  readonly #oauth = new OAuth2Tokens();
  readonly #logins = new LoginSessions();
  readonly #store: RunStore | undefined;
  readonly #log: EventLog | undefined;
  #ready: Promise<void> | undefined;

  constructor(options: CallServiceOptions) {
    this.#o = options;
    this.#store = options.dataDir ? new RunStore(options.dataDir, this.redactor) : undefined;
    this.#log = options.dataDir ? new EventLog(options.dataDir, this.redactor) : undefined;
  }

  /** Makes the data folder the first time something is stored, not when the runner starts. */
  #ensureDataDir(): Promise<void> {
    this.#ready ??= this.#o.dataDir ? ensureDataDir(this.#o.dataDir) : Promise.resolve();
    return this.#ready;
  }

  #loaded(): LoadedManifest & Required<Pick<LoadedManifest, 'manifest' | 'graph'>> {
    const loaded = this.#o.workspace.lastGood;
    if (!loaded?.manifest || !loaded.graph) throw new NoManifestError();
    return loaded as LoadedManifest & Required<Pick<LoadedManifest, 'manifest' | 'graph'>>;
  }

  async trustStatus(): Promise<TrustPayload> {
    const loaded = this.#loaded();
    const reach = reachOf(loaded.manifest);
    return { trusted: await this.#o.trust.isTrusted(loaded.path, reach), reach };
  }

  /** Trusts the workspace with everything it reaches now. */
  async trust(): Promise<TrustPayload> {
    const loaded = this.#loaded();
    const reach = reachOf(loaded.manifest);
    await this.#o.trust.trust(loaded.path, reach);
    return this.#changed({ trusted: true, reach });
  }

  async revoke(): Promise<TrustPayload> {
    const loaded = this.#loaded();
    await this.#o.trust.revoke(loaded.path);
    return this.#changed({ trusted: false, reach: reachOf(loaded.manifest) });
  }

  #changed(payload: TrustPayload): TrustPayload {
    this.#o.hub?.publish('trust.changed', payload);
    return payload;
  }

  async call(request: CallRequest): Promise<CallOutcome> {
    await this.#ensureDataDir();
    const loaded = this.#loaded();
    const trusted = await this.#o.trust.isTrusted(loaded.path, reachOf(loaded.manifest));
    this.redactor.setExtraKeys(loaded.manifest.redact?.keys ?? []);
    const engine = new CallEngine({
      manifest: loaded.manifest,
      graph: loaded.graph,
      manifestDir: dirname(loaded.path),
      projectRoot: await realpath(loaded.projectRoot).catch(() => loaded.projectRoot),
      trusted,
      allowFiles: this.#o.allowFiles,
      redactor: this.redactor,
      ledger: this.#ledger,
      unlocks: this.#unlocks,
      confirmations: this.#confirmations,
      oauth: this.#oauth,
      logins: this.#logins,
      ...(this.#o.processEnv ? { processEnv: this.#o.processEnv } : {}),
      ...(this.#store ? { store: this.#store } : {}),
      ...(this.#log ? { log: this.#log } : {}),
      ...(this.#o.sendOptions ? { sendOptions: this.#o.sendOptions } : {}),
      onEvent: (type, data) => this.#o.hub?.publish(type, data),
    });
    return engine.call(request);
  }

  /** Unlocks an environment when `typed` is exactly its name. */
  unlock(env: string, typed: string): boolean {
    return this.#unlocks.unlock(env, typed);
  }

  lock(env: string): void {
    this.#unlocks.lock(env);
  }

  isUnlocked(env: string): boolean {
    return this.#unlocks.isUnlocked(env);
  }

  async runs(limit = 50): Promise<RunSummary[]> {
    return (await this.#store?.list(limit)) ?? [];
  }

  async run(id: string): Promise<RunRecord | undefined> {
    return this.#store?.get(id);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Checks the body of `POST /api/requests`. Returns the call, or what is wrong with it. */
export function parseCallRequest(body: unknown): CallRequest | string {
  if (!isRecord(body)) return 'Send the call as a JSON object.';
  const {
    env,
    endpoint,
    node,
    method,
    path,
    params,
    query,
    headers,
    auth,
    confirm,
    examples,
    timeoutMs,
  } = body;
  if (typeof env !== 'string' || env === '') return 'Say which environment to call: "env".';
  for (const [name, value] of Object.entries({ endpoint, node, method, path, auth, confirm })) {
    if (value !== undefined && typeof value !== 'string') return `"${name}" must be text.`;
  }
  for (const [name, value] of Object.entries({ params, query, headers })) {
    if (value !== undefined && !isRecord(value)) return `"${name}" must be an object.`;
  }
  if (
    headers !== undefined &&
    Object.values(headers as object).some((v) => typeof v !== 'string')
  ) {
    return 'Every header value must be text.';
  }
  if (examples !== undefined && typeof examples !== 'boolean')
    return '"examples" must be true or false.';
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 120_000)
  ) {
    return '"timeoutMs" must be a whole number of milliseconds from 1 to 120000.';
  }
  const request: CallRequest = { env };
  if (endpoint !== undefined) request.endpoint = endpoint as string;
  if (node !== undefined) request.node = node as string;
  if (method !== undefined) request.method = method as string;
  if (path !== undefined) request.path = path as string;
  if (params !== undefined) request.params = params as Record<string, unknown>;
  if (query !== undefined) request.query = query as Record<string, unknown>;
  if (headers !== undefined) request.headers = headers as Record<string, string>;
  if ('body' in body) request.body = body.body;
  if (auth !== undefined) request.auth = auth as string;
  if (confirm !== undefined) request.confirm = confirm as string;
  if (examples !== undefined) request.examples = examples as boolean;
  if (timeoutMs !== undefined) request.timeoutMs = timeoutMs as number;
  return request;
}
