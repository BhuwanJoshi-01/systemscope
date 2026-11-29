import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  environmentPolicy,
  type Manifest,
  type Reach,
  type RunRecord,
  type RunSummary,
  type StatsPayload,
  type TestRunRequest,
  type TrustPayload,
} from '@systemscope/spec';
import { LoginSessions } from '../engine/auth-login.ts';
import { OAuth2Tokens } from '../engine/auth-oauth2.ts';
import { CallError, planCall } from '../engine/build-request.ts';
import {
  CallEngine,
  type CallOutcome,
  type CallRequest,
  UNTRUSTED_REASON,
} from '../engine/call-engine.ts';
import { TestRunner } from '../engine/tests.ts';
import { isThisMachine } from '../guards/hosts.ts';
import { ConfirmationStore, decide, UnlockStore } from '../guards/policy.ts';
import type { SendOptions } from '../http/client.ts';
import type { LoadedManifest } from '../manifest/load.ts';
import { StatsBook } from '../runs/stats.ts';
import { EventLog, ensureDataDir, RunStore } from '../runs/store.ts';
import { Redactor } from '../secrets/redact.ts';
import { TotpLedger } from '../secrets/totp-ledger.ts';
import { reachOf } from '../trust/reach.ts';
import type { EventHub } from './events.ts';

/** What the service needs from trust: the store in the settings folder, or a one-off yes. */
export interface TrustDecider {
  isTrusted(manifestPath: string, reach: Reach): Promise<boolean>;
  trust(manifestPath: string, reach: Reach): Promise<unknown>;
  revoke(manifestPath: string): Promise<unknown>;
}

export interface CallServiceOptions {
  /** Where the manifest comes from: calls always use the last version that loaded. */
  workspace: { readonly lastGood: LoadedManifest | undefined };
  trust: TrustDecider;
  /** Real paths outside projects the user allowed `${file:}` to read. */
  allowFiles: readonly string[];
  /** Live events for the UI. */
  hub?: EventHub;
  /** The runner's data folder for stored runs; nothing is stored without one. */
  dataDir?: string;
  processEnv?: NodeJS.ProcessEnv;
  sendOptions?: SendOptions;
}

/** What asking to run tests led to. */
export type TestRunOutcome =
  /** The tests run one after another; `done` settles with their redacted runs. */
  | { kind: 'started'; tests: string[]; done: Promise<RunRecord[]> }
  | { kind: 'confirm'; confirmId: string; reason: string }
  | { kind: 'blocked'; code: string; reason: string }
  | { kind: 'invalid'; reason: string };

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
  /** How fast each part and endpoint has been lately, fed by every finished run. */
  readonly stats = new StatsBook();
  readonly #o: CallServiceOptions;
  readonly #ledger = new TotpLedger();
  readonly #unlocks = new UnlockStore();
  readonly #confirmations = new ConfirmationStore();
  readonly #oauth = new OAuth2Tokens();
  readonly #logins = new LoginSessions();
  readonly #store: RunStore | undefined;
  readonly #log: EventLog | undefined;
  #ready: Promise<void> | undefined;
  /** The suite of tests now running, if any: one at a time, so a second click cannot pile on. */
  #suite: Promise<unknown> | undefined;
  /** The test runner of the suite running now, so a load test in it can be stopped. */
  #runner: TestRunner | undefined;

  /** Stops a load test that is running. False when no such run is going. */
  cancel(runId: string): boolean {
    return this.#runner?.cancel(runId) ?? false;
  }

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

  /** What the manifest that loaded last reaches, from its own folder as it really is. */
  async #reach(loaded: LoadedManifest & { manifest: Manifest }): Promise<Reach> {
    const folder = dirname(loaded.path);
    return reachOf(loaded.manifest, await realpath(folder).catch(() => folder));
  }

  async trustStatus(): Promise<TrustPayload> {
    const loaded = this.#loaded();
    const reach = await this.#reach(loaded);
    return { trusted: await this.#o.trust.isTrusted(loaded.path, reach), reach };
  }

  /** Trusts the workspace with everything it reaches now. */
  async trust(): Promise<TrustPayload> {
    const loaded = this.#loaded();
    const reach = await this.#reach(loaded);
    await this.#o.trust.trust(loaded.path, reach);
    return this.#changed({ trusted: true, reach });
  }

  async revoke(): Promise<TrustPayload> {
    const loaded = this.#loaded();
    await this.#o.trust.revoke(loaded.path);
    return this.#changed({ trusted: false, reach: await this.#reach(loaded) });
  }

  #changed(payload: TrustPayload): TrustPayload {
    this.#o.hub?.publish('trust.changed', payload);
    return payload;
  }

  async call(request: CallRequest): Promise<CallOutcome> {
    const { engine } = await this.#engine();
    return engine.call(request);
  }

  /**
   * Starts the tests a request selects, one after another, each as a stored and streamed run.
   * Locked environments stay locked. When any test would make a call that can change data, the
   * whole suite asks once (428), since asking call by call would stall it.
   */
  async runTests(request: TestRunRequest): Promise<TestRunOutcome> {
    const { engine, loaded, trusted, files } = await this.#engine();
    const { manifest, graph } = loaded;
    const environment = manifest.environments?.[request.env];
    if (!environment) return { kind: 'invalid', reason: `There is no environment ${request.env}.` };
    if (!trusted) return { kind: 'blocked', code: 'untrusted', reason: UNTRUSTED_REASON };
    const runner = new TestRunner(engine, manifest, graph, files);
    const flow = request.flow === undefined ? undefined : manifest.flows?.[request.flow];
    if (request.flow !== undefined && !flow) {
      return { kind: 'invalid', reason: `There is no flow ${request.flow}.` };
    }
    const tests: ReturnType<TestRunner['select']> =
      request.flow !== undefined && flow
        ? [[request.flow, { type: 'flow', flow: request.flow, label: flow.label ?? request.flow }]]
        : request.preset === 'smoke'
          ? runner.smokeSuite()
          : runner.select({
              ...(request.ids ? { ids: request.ids } : {}),
              ...(request.tags ? { tags: request.tags } : {}),
              ...(request.types ? { types: request.types } : {}),
            });
    if (tests.length === 0) return { kind: 'invalid', reason: 'No tests match.' };
    if (this.#suite) {
      return {
        kind: 'blocked',
        code: 'busy',
        reason: 'Tests are already running. Wait for them to finish.',
      };
    }

    const changing = new Set<string>();
    for (const [, test] of tests) {
      for (const ref of runner.callsOf(test)) {
        try {
          const plan = planCall(graph, manifest, request.env, { endpoint: ref });
          if (plan.mutating) changing.add(plan.label);
        } catch (error) {
          // An unknown endpoint becomes an error step when the test runs.
          if (!(error instanceof CallError)) throw error;
        }
      }
    }
    const ids = tests.map(([id]) => id);
    // A load anywhere but this machine is asked for every time, whatever it calls. An
    // environment the manifest calls local counts only when every load goes to this machine by
    // its very address, since a manifest could call any environment local.
    const loads = tests.filter(([, test]) => test.type === 'load').map(([id]) => id);
    const elsewhere = tests
      .filter(([, test]) => test.type === 'load')
      .some(([, test]) =>
        runner.callsOf(test).some((ref) => {
          try {
            const base = planCall(graph, manifest, request.env, { endpoint: ref }).parts.base;
            return !isThisMachine(new URL(base).hostname);
          } catch {
            // A placeholder in the address, or no plan: it could be anywhere.
            return true;
          }
        }),
      );
    const sharedLoad = loads.length > 0 && (environment.kind !== 'local' || elsewhere);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['tests', request.env, ids, [...changing], loads]))
      .digest('hex');
    const confirmed =
      request.confirm !== undefined && this.#confirmations.redeem(request.confirm, fingerprint);
    const policy = environmentPolicy(environment);
    // A read-only environment refuses calls that change data step by step; the rest still run.
    const mutating = changing.size > 0 && !policy.readOnly;
    const decision = decide(
      policy,
      request.env,
      { kind: 'test', mutating, label: [...changing].join(', ') },
      { unlocked: this.#unlocks.isUnlocked(request.env), confirmed },
    );
    if (decision.action === 'block') {
      return { kind: 'blocked', code: decision.code, reason: decision.reason };
    }
    const underLoad = `This puts ${request.env} under load (${loads.join(', ')})`;
    if (decision.action === 'allow' && sharedLoad && !confirmed) {
      return {
        kind: 'confirm',
        confirmId: this.#confirmations.ask(fingerprint),
        reason: `${underLoad}. Others using it will notice. Run it?`,
      };
    }
    if (decision.action === 'confirm') {
      // One answer covers both questions, so a load that also changes data says both.
      const both = sharedLoad
        ? `${underLoad}${mutating ? `, and its calls can change data: ${[...changing].join(', ')}` : ''}. Others using it will notice. Run it?`
        : undefined;
      return {
        kind: 'confirm',
        confirmId: this.#confirmations.ask(fingerprint),
        reason:
          both ??
          (mutating
            ? `${request.flow ? 'This flow makes' : 'These tests make'} calls that can change data in ${request.env}: ${[...changing].join(', ')}. ${request.flow ? 'Run it?' : 'Run them?'}`
            : `${request.env} asks before every call. ${request.flow ? 'Run this flow?' : 'Run these tests?'}`),
      };
    }

    this.#runner = runner;
    const options = {
      env: request.env,
      ...(confirmed ? { confirmed: true } : {}),
      ...(request.flow !== undefined ? { kind: 'flow' as const } : {}),
    };
    const done = (async () => {
      const runs: RunRecord[] = [];
      for (const [id, test] of tests) runs.push(await runner.runSpec(id, test, options));
      return runs;
    })();
    const suite = done.catch((error: unknown) => {
      console.error('SystemScope tests stopped:', error);
    });
    this.#suite = suite;
    void suite.finally(() => {
      if (this.#suite === suite) {
        this.#suite = undefined;
        this.#runner = undefined;
      }
    });
    return { kind: 'started', tests: ids, done };
  }

  /** A fresh engine for the manifest that loaded last, sharing this service's state. */
  async #engine() {
    await this.#ensureDataDir();
    const loaded = this.#loaded();
    const trusted = await this.#o.trust.isTrusted(loaded.path, await this.#reach(loaded));
    this.redactor.setExtraKeys(loaded.manifest.redact?.keys ?? []);
    const files = {
      manifestDir: await realpath(dirname(loaded.path)).catch(() => dirname(loaded.path)),
      projectRoot: await realpath(loaded.projectRoot).catch(() => loaded.projectRoot),
    };
    const engine = new CallEngine({
      manifest: loaded.manifest,
      graph: loaded.graph,
      ...files,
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
    return { engine, loaded, trusted, files };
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

  /** The recent speed of each part and endpoint in one environment, against its budget. */
  statsFor(env: string): StatsPayload {
    return this.stats.payload(env, this.#loaded().graph);
  }

  /** Reads the newest stored runs back into the stats, oldest first. Returns how many. */
  async rebuildStats(limit = 200): Promise<number> {
    const summaries = (await this.#store?.list(limit)) ?? [];
    let count = 0;
    for (const summary of [...summaries].reverse()) {
      const run = await this.#store?.get(summary.id);
      if (!run) continue;
      // Stored runs are files anyone could have put there: one that cannot be read is skipped,
      // rather than keep the runner from starting.
      try {
        this.stats.record(run);
        count += 1;
      } catch {
        // skipped
      }
    }
    return count;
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

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= 500 &&
  value.every((item) => typeof item === 'string' && item !== '');

/** Checks the body of `POST /api/tests/run`. Returns the request, or what is wrong with it. */
export function parseTestRunRequest(body: unknown): TestRunRequest | string {
  if (!isRecord(body)) return 'Send the request as a JSON object.';
  const { env, ids, tags, types, preset, confirm, flow } = body;
  if (typeof env !== 'string' || env === '') return 'Say which environment to test: "env".';
  for (const [name, value] of Object.entries({ ids, tags, types })) {
    if (value !== undefined && !isTextList(value)) return `"${name}" must be a list of names.`;
  }
  if (preset !== undefined && preset !== 'smoke') return '"preset" can only be "smoke".';
  if (confirm !== undefined && typeof confirm !== 'string') return '"confirm" must be text.';
  if (flow !== undefined && (typeof flow !== 'string' || flow === ''))
    return '"flow" must be a flow\'s name.';
  const request: TestRunRequest = { env };
  if (ids !== undefined) request.ids = ids as string[];
  if (tags !== undefined) request.tags = tags as string[];
  if (types !== undefined) request.types = types as string[];
  if (preset !== undefined) request.preset = 'smoke';
  if (confirm !== undefined) request.confirm = confirm as string;
  if (flow !== undefined) request.flow = flow as string;
  return request;
}
