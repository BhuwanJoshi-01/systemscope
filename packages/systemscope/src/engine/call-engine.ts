import { createHash } from 'node:crypto';
import {
  type AuthProfile,
  collectPlaceholders,
  environmentPolicy,
  type Graph,
  hasPlaceholders,
  type LoadProgress,
  type LoginStep,
  type Manifest,
} from '@systemscope/spec';
import { HostAllowlist } from '../guards/hosts.ts';
import { ConfirmationStore, decide, UnlockStore } from '../guards/policy.ts';
import { HttpError, type HttpRequest, type SendOptions } from '../http/client.ts';
import { RequestBlockedError, type SentResponse, send } from '../http/send.ts';
import type { EventLog, RunRecord, RunStatus, RunStore, StepRecord } from '../runs/store.ts';
import { bodyPreview, redactRun, redactStep } from '../runs/store.ts';
import { ulid } from '../runs/ulid.ts';
import { loadEnvironmentVariables } from '../secrets/environment-vars.ts';
import type { Redactor } from '../secrets/redact.ts';
import { resolveSecret, type SecretContext, SecretError } from '../secrets/resolve.ts';
import type { TotpLedger } from '../secrets/totp-ledger.ts';
import { type AuthAddition, fixedAuth, isFixedProfile, NO_AUTH, withAuth } from './auth.ts';
import { type LoginProfile, LoginSessions } from './auth-login.ts';
import { AuthError, OAuth2Tokens } from './auth-oauth2.ts';
import {
  assembleRequest,
  CallError,
  type CallParts,
  type CallSpec,
  type PlannedCall,
  planCall,
} from './build-request.ts';
import { type Hole, renderWithHoles } from './holes.ts';
import { RenderError, render } from './render.ts';
import { newSpanId, newTraceId } from './trace.ts';

/** A call someone asked the runner to make. */
export interface CallRequest extends CallSpec {
  env: string;
  /** The id of a "Send it?" question the person answered yes to. */
  confirm?: string;
  timeoutMs?: number;
  /** `${steps.id.name}`: values saved by earlier steps of a flow. */
  steps?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** The run's trace: the call carries it, with a span of its own, where the environment allows. */
  trace?: { traceId: string };
}

export type CallOutcome =
  /** The call was made (or failed on the way); the run says how it went. */
  | { kind: 'done'; run: RunRecord }
  /** The person must confirm first; the runner answers 428 with this id. */
  | { kind: 'confirm'; confirmId: string; reason: string }
  /** The guards refused the call. */
  | { kind: 'blocked'; code: string; reason: string }
  /** The call cannot be made as asked (unknown endpoint, environment, …). */
  | { kind: 'invalid'; reason: string };

export interface CallEngineOptions {
  manifest: Manifest;
  graph: Graph;
  /** The manifest's folder, as a real path: secret and dotenv files are read only inside it. */
  manifestDir: string;
  projectRoot: string;
  trusted: boolean;
  allowFiles: readonly string[];
  redactor: Redactor;
  ledger: TotpLedger;
  processEnv?: NodeJS.ProcessEnv;
  unlocks?: UnlockStore;
  confirmations?: ConfirmationStore;
  oauth?: OAuth2Tokens;
  logins?: LoginSessions;
  store?: RunStore;
  log?: EventLog;
  /** Live events, already redacted, for the event stream. */
  onEvent?: (type: string, data: unknown) => void;
  sendOptions?: SendOptions;
}

type Sender = (request: HttpRequest) => Promise<SentResponse>;

/** Why an untrusted workspace makes no calls, the same for every way of calling. */
export const UNTRUSTED_REASON =
  'This workspace is not trusted yet, so it makes no calls. Trust it first; SystemScope shows which hosts and files it would use.';

/** Runs one call through every guard: trust, policy, secrets, hosts, redirects, redaction. */
export class CallEngine {
  readonly #o: CallEngineOptions;
  readonly unlocks: UnlockStore;
  readonly confirmations: ConfirmationStore;
  readonly #oauth: OAuth2Tokens;
  readonly #logins: LoginSessions;

  constructor(options: CallEngineOptions) {
    this.#o = options;
    this.unlocks = options.unlocks ?? new UnlockStore();
    this.confirmations = options.confirmations ?? new ConfirmationStore();
    this.#oauth = options.oauth ?? new OAuth2Tokens();
    this.#logins = options.logins ?? new LoginSessions();
  }

  async call(request: CallRequest): Promise<CallOutcome> {
    const { manifest, graph } = this.#o;
    let plan: PlannedCall;
    try {
      plan = planCall(graph, manifest, request.env, request);
    } catch (error) {
      if (error instanceof CallError) return { kind: 'invalid', reason: error.message };
      throw error;
    }
    if (!this.#o.trusted) {
      return {
        kind: 'blocked',
        code: 'untrusted',
        reason: UNTRUSTED_REASON,
      };
    }

    const environment = manifest.environments?.[request.env] ?? {};
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([request.env, plan.method, plan.node, plan.parts, plan.auth ?? null]))
      .digest('hex');
    const confirmed =
      request.confirm !== undefined && this.confirmations.redeem(request.confirm, fingerprint);
    const decision = decide(
      environmentPolicy(environment),
      request.env,
      { kind: 'request', mutating: plan.mutating, label: plan.label },
      { unlocked: this.unlocks.isUnlocked(request.env), confirmed },
    );
    if (decision.action === 'block') {
      return { kind: 'blocked', code: decision.code, reason: decision.reason };
    }
    if (decision.action === 'confirm') {
      return {
        kind: 'confirm',
        confirmId: this.confirmations.ask(fingerprint),
        reason: decision.reason,
      };
    }
    return { kind: 'done', run: await this.#run(request, plan) };
  }

  /** Everything a call in one environment needs: variables, secrets, rendering and hosts. */
  async #tools(env: string, timeoutMs?: number) {
    const o = this.#o;
    const environment = o.manifest.environments?.[env] ?? {};
    const variables = await loadEnvironmentVariables({
      dotenv: environment.dotenv ?? [],
      manifestDir: o.manifestDir,
      fileRoot: o.manifestDir,
      allowFiles: o.allowFiles,
      processEnv: o.processEnv ?? process.env,
    });
    const secrets: SecretContext = {
      fileRoot: o.manifestDir,
      env: variables.values,
      allowFiles: o.allowFiles,
      ledger: o.ledger,
      trusted: o.trusted,
      track: (value) => o.redactor.track(value),
    };
    const vars = { ...(o.manifest.vars ?? {}), ...(environment.vars ?? {}) };
    const secret = (source: Parameters<typeof resolveSecret>[0]) => resolveSecret(source, secrets);
    const renderWith = (values: Readonly<Record<string, unknown>> = {}) => ({
      vars,
      values,
      secret,
    });
    const renderString = async (template: string, values: Readonly<Record<string, unknown>> = {}) =>
      String(await render(template, renderWith(values)));
    const allowlist = await this.#allowlist(env, renderString);
    const sender: Sender = (http) =>
      send({ ...http, ...(timeoutMs ? { timeoutMs } : {}) }, allowlist, o.sendOptions);
    return { vars, secret, renderWith, renderString, allowlist, sender };
  }

  /** The hosts an environment may reach and a way to fill in its placeholders, for probes. */
  async probeTools(
    env: string,
  ): Promise<{ allowlist: HostAllowlist; resolve: (template: string) => Promise<string> }> {
    const tools = await this.#tools(env);
    return { allowlist: tools.allowlist, resolve: (template) => tools.renderString(template) };
  }

  /**
   * Makes one planned call and fills in the step: request, answer and status (passed below 400,
   * failed from 400, error without an answer). Returns the raw answer for checks; the step is
   * redacted only when its run is stored or streamed.
   */
  async #execute(
    request: CallRequest,
    plan: PlannedCall,
    step: StepRecord,
  ): Promise<SentResponse | undefined> {
    try {
      const tools = await this.#tools(request.env, request.timeoutMs);
      const { renderWith, renderString, sender, secret, vars } = tools;
      const profile = plan.auth ? this.#profile(request.env, plan.auth) : undefined;
      const signIn = async (): Promise<{ added: AuthAddition; values: Record<string, unknown> }> =>
        profile && plan.auth
          ? this.#signIn(request.env, plan.auth, profile, { renderString, sender, secret, vars })
          : { added: NO_AUTH, values: {} };

      let auth = await signIn();
      const build = async () => {
        const parts = (await render(plan.parts, {
          ...renderWith(auth.values),
          ...(request.steps ? { steps: request.steps } : {}),
        })) as typeof plan.parts;
        return withAuth(assembleRequest(plan.method, parts), auth.added);
      };
      // The run's trace and a span for this call, as a W3C traceparent header, unless the
      // manifest sends one of its own: then the call is the service's to link.
      const policy = environmentPolicy(this.#o.manifest.environments?.[request.env] ?? {});
      const spanId = request.trace && policy.propagateTrace ? newSpanId() : undefined;
      const traced = async () => {
        const built = await build();
        if (!request.trace || !spanId) return built;
        const headers = built.headers ?? {};
        if (Object.keys(headers).some((name) => name.toLowerCase() === 'traceparent')) return built;
        step.trace = { traceId: request.trace.traceId, spanId };
        return {
          ...built,
          headers: { ...headers, traceparent: `00-${request.trace.traceId}-${spanId}-01` },
        };
      };
      let http = await traced();
      let response = await sender(http);

      // Sign in again once when the profile says so (refreshOn), or when a token was refused.
      const refresh =
        profile &&
        plan.auth &&
        ((profile.type === 'login' && LoginSessions.shouldRefresh(profile, response.status)) ||
          (profile.type === 'oauth2' && response.status === 401));
      if (refresh && plan.auth) {
        this.#forget(request.env, plan.auth, profile);
        auth = await signIn();
        http = await traced();
        response = await sender(http);
      }

      step.node ??= plan.node;
      if (plan.endpoint) step.endpoint = plan.endpoint;
      const requestBody = http.body === undefined ? undefined : String(http.body);
      step.request = {
        method: http.method,
        url: http.url,
        headers: http.headers ?? {},
        ...(requestBody !== undefined ? { body: requestBody } : {}),
      };
      const preview = bodyPreview(response.body);
      step.response = {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        body: preview.text,
        size: response.body.length,
        bodyTruncated: preview.truncated || response.truncated,
        timings: { ...response.timings },
        redirects: response.redirects.map((hop) => ({ status: hop.status, url: hop.url })),
      };
      step.status = response.status < 400 ? 'passed' : 'failed';
      return response;
    } catch (error) {
      step.status = 'error';
      step.error = explain(error);
      return undefined;
    }
  }

  /**
   * One call as a step of a larger run, such as a test. The same guards apply, but nothing is
   * asked: a call that needs confirmation is blocked unless the whole run was confirmed.
   */
  async step(
    request: CallRequest,
    options: { id: string; label?: string; confirmed?: boolean },
  ): Promise<{ step: StepRecord; response?: SentResponse }> {
    const step: StepRecord = {
      id: options.id,
      label: options.label ?? options.id,
      status: 'running',
    };
    let plan: PlannedCall;
    try {
      plan = planCall(this.#o.graph, this.#o.manifest, request.env, request);
    } catch (error) {
      if (!(error instanceof CallError)) throw error;
      return { step: { ...step, status: 'error', error: error.message } };
    }
    step.label = options.label ?? plan.label;
    if (!this.#o.trusted) {
      return { step: { ...step, status: 'blocked', error: 'This workspace is not trusted yet.' } };
    }
    const decision = decide(
      environmentPolicy(this.#o.manifest.environments?.[request.env] ?? {}),
      request.env,
      { kind: 'test', mutating: plan.mutating, label: plan.label },
      { unlocked: this.unlocks.isUnlocked(request.env), confirmed: options.confirmed === true },
    );
    if (decision.action !== 'allow') {
      return { step: { ...step, status: 'blocked', error: decision.reason } };
    }
    const response = await this.#execute(request, plan, step);
    return response ? { step, response } : { step };
  }

  /**
   * The host a call would go to, with the environment's placeholders filled in, and nothing
   * sent: no sign-in, no call. Undefined when the call cannot be planned.
   */
  async targetHost(request: CallRequest): Promise<string | undefined> {
    try {
      const plan = planCall(this.#o.graph, this.#o.manifest, request.env, request);
      const tools = await this.#tools(request.env);
      return new URL(await tools.renderString(plan.parts.base)).hostname;
    } catch {
      return undefined;
    }
  }

  /** Announces one second of a load test as it ends, for its live chart. */
  progress(data: LoadProgress): void {
    this.#o.onEvent?.('run.progress', data);
  }

  /**
   * Prepares a call once without sending it, for a load test to repeat: planned, its
   * placeholders filled in, signed in, and checked against the same guards as every call (trust,
   * the environment's rules, its hosts). Says why not when something refuses it.
   */
  async prepare(
    request: CallRequest,
    options: { confirmed?: boolean } = {},
  ): Promise<
    | { ok: true; http: HttpRequest; plan: PlannedCall }
    | { ok: false; status: 'error' | 'blocked'; reason: string }
  > {
    let plan: PlannedCall;
    try {
      plan = planCall(this.#o.graph, this.#o.manifest, request.env, request);
    } catch (error) {
      if (!(error instanceof CallError)) throw error;
      return { ok: false, status: 'error', reason: error.message };
    }
    if (!this.#o.trusted) {
      return { ok: false, status: 'blocked', reason: 'This workspace is not trusted yet.' };
    }
    const decision = decide(
      environmentPolicy(this.#o.manifest.environments?.[request.env] ?? {}),
      request.env,
      { kind: 'test', mutating: plan.mutating, label: plan.label },
      { unlocked: this.unlocks.isUnlocked(request.env), confirmed: options.confirmed === true },
    );
    if (decision.action !== 'allow')
      return { ok: false, status: 'blocked', reason: decision.reason };
    try {
      const tools = await this.#tools(request.env, request.timeoutMs);
      const { renderWith, renderString, sender, secret, vars } = tools;
      const profile = plan.auth ? this.#profile(request.env, plan.auth) : undefined;
      const auth =
        profile && plan.auth
          ? await this.#signIn(request.env, plan.auth, profile, {
              renderString,
              sender,
              secret,
              vars,
            })
          : { added: NO_AUTH, values: {} };
      const parts = (await render(plan.parts, {
        ...renderWith(auth.values),
        ...(request.steps ? { steps: request.steps } : {}),
      })) as typeof plan.parts;
      const http = withAuth(assembleRequest(plan.method, parts), auth.added);
      const verdict = tools.allowlist.check(http.url);
      if (!verdict.ok) return { ok: false, status: 'blocked', reason: verdict.message };
      return { ok: true, http, plan };
    } catch (error) {
      return { ok: false, status: 'error', reason: explain(error) };
    }
  }

  /**
   * Prepares a flow step's call for a load: planned, guarded and signed in once, as `prepare`
   * does, but rendered with holes for what changes in each run (values earlier steps save, and
   * functions such as `${uuid()}`), which the load fills in itself. Its address must not depend
   * on an earlier step, so the host checked here is the host the load reaches; and a one-time
   * code is refused, since a load would send the same one again and again.
   */
  async prepareWithHoles(
    request: CallRequest,
    options: { confirmed?: boolean } = {},
  ): Promise<
    | {
        ok: true;
        plan: PlannedCall;
        parts: CallParts;
        holes: Hole[];
        auth: AuthAddition;
        host: string;
      }
    | { ok: false; status: 'error' | 'blocked'; reason: string }
  > {
    let plan: PlannedCall;
    try {
      plan = planCall(this.#o.graph, this.#o.manifest, request.env, request);
    } catch (error) {
      if (!(error instanceof CallError)) throw error;
      return { ok: false, status: 'error', reason: error.message };
    }
    if (!this.#o.trusted) {
      return { ok: false, status: 'blocked', reason: 'This workspace is not trusted yet.' };
    }
    const decision = decide(
      environmentPolicy(this.#o.manifest.environments?.[request.env] ?? {}),
      request.env,
      { kind: 'test', mutating: plan.mutating, label: plan.label },
      { unlocked: this.unlocks.isUnlocked(request.env), confirmed: options.confirmed === true },
    );
    if (decision.action !== 'allow')
      return { ok: false, status: 'blocked', reason: decision.reason };
    const oneTime = collectPlaceholders(plan.parts).find(
      ({ placeholder }) => placeholder.type === 'secret' && placeholder.source.kind === 'totp',
    );
    if (oneTime) {
      return {
        ok: false,
        status: 'blocked',
        reason: `${plan.label} sends a one-time code (${oneTime.placeholder.raw}), which a load would send again and again.`,
      };
    }
    try {
      const tools = await this.#tools(request.env, request.timeoutMs);
      const { renderWith, renderString, sender, secret, vars } = tools;
      const profile = plan.auth ? this.#profile(request.env, plan.auth) : undefined;
      const auth =
        profile && plan.auth
          ? await this.#signIn(request.env, plan.auth, profile, {
              renderString,
              sender,
              secret,
              vars,
            })
          : { added: NO_AUTH, values: {} };
      const rendered = await renderWithHoles(plan.parts, renderWith(auth.values));
      if (rendered.holes.some((hole) => hole.path[0] === 'base')) {
        return {
          ok: false,
          status: 'blocked',
          reason: `The address of ${plan.label} depends on an earlier step, so a load cannot check where it goes.`,
        };
      }
      const parts = rendered.value as CallParts;
      const verdict = tools.allowlist.check(parts.base);
      if (!verdict.ok) return { ok: false, status: 'blocked', reason: verdict.message };
      return {
        ok: true,
        plan,
        parts,
        holes: rendered.holes,
        auth: auth.added,
        host: new URL(parts.base).host,
      };
    } catch (error) {
      return { ok: false, status: 'error', reason: explain(error) };
    }
  }

  /** Announces a run that is starting (redacted), for runs made of several steps. */
  startRun(run: RunRecord): void {
    this.#emit('run.started', run);
  }

  /** Announces a finished step of a run made of several steps, redacted. */
  stepFinished(runId: string, step: StepRecord): void {
    if (!this.#o.onEvent && !this.#o.log) return;
    const data = { runId, step: redactStep(step, this.#o.redactor) };
    this.#o.onEvent?.('step.finished', data);
    void this.#o.log?.append({ type: 'step.finished', at: new Date().toISOString(), data });
  }

  /** Stores and announces a finished run; returns the redacted copy. */
  async finishRun(run: RunRecord): Promise<RunRecord> {
    const safe = redactRun(run, this.#o.redactor);
    // A run that could not be stored still happened: say why, and carry on.
    await this.#o.store?.save(run).catch((error: unknown) => {
      console.warn(`SystemScope could not store run ${run.id}: ${(error as Error).message}`);
    });
    this.#emit('run.finished', safe);
    return safe;
  }

  async #run(request: CallRequest, plan: PlannedCall): Promise<RunRecord> {
    const started = Date.now();
    const traceId = newTraceId();
    const run: RunRecord = {
      id: ulid(),
      kind: 'request',
      status: 'running',
      env: request.env,
      label: plan.endpoint ? `${plan.label} (${plan.endpoint})` : plan.label,
      startedAt: new Date(started).toISOString(),
      steps: [],
    };
    this.startRun(run);
    const step: StepRecord = { id: 'call', label: plan.label, status: 'running' };
    run.steps.push(step);
    await this.#execute({ ...request, trace: { traceId } }, plan, step);
    if (step.trace) run.traceId = traceId;
    run.status = step.status as RunStatus;
    if (step.error) run.error = step.error;
    const finished = Date.now();
    run.finishedAt = new Date(finished).toISOString();
    run.durationMs = finished - started;
    return this.finishRun(run);
  }

  #profile(env: string, id: string): AuthProfile {
    const profile = this.#o.manifest.environments?.[env]?.auth?.[id] ?? this.#o.manifest.auth?.[id];
    if (!profile) throw new AuthError(`There is no auth profile ${id}.`);
    return profile;
  }

  async #signIn(
    env: string,
    id: string,
    profile: AuthProfile,
    tools: {
      renderString: (
        template: string,
        values?: Readonly<Record<string, unknown>>,
      ) => Promise<string>;
      sender: Sender;
      secret: (source: Parameters<typeof resolveSecret>[0]) => Promise<string>;
      vars: Readonly<Record<string, unknown>>;
    },
  ): Promise<{ added: AuthAddition; values: Record<string, unknown> }> {
    const { renderString, sender } = tools;
    const track = (value: string) => this.#o.redactor.track(value);
    const key = `${env}/${id}`;
    if (isFixedProfile(profile))
      return { added: await fixedAuth(profile, renderString), values: {} };
    if (profile.type === 'oauth2') {
      const token = await this.#oauth.token(key, profile, {
        render: renderString,
        send: sender,
        track,
      });
      return {
        added: { headers: { authorization: `Bearer ${token}` }, query: {}, cookies: {} },
        values: {},
      };
    }
    const session = await this.#logins.session(key, profile as LoginProfile, {
      call: async (step: LoginStep, values) => {
        const plan = planCall(this.#o.graph, this.#o.manifest, env, {
          endpoint: step.call,
          examples: false,
          ...(step.params ? { params: step.params } : {}),
          ...(step.query ? { query: step.query } : {}),
          ...(step.headers ? { headers: step.headers } : {}),
          ...(step.body !== undefined ? { body: step.body } : {}),
        });
        const rendered = (await render(plan.parts, {
          vars: tools.vars,
          values,
          secret: tools.secret,
        })) as typeof plan.parts;
        return sender(assembleRequest(plan.method, rendered));
      },
      render: renderString,
      track,
    });
    return { added: session.added, values: session.values };
  }

  #forget(env: string, id: string, profile: AuthProfile): void {
    if (profile.type === 'login') this.#logins.forget(`${env}/${id}`);
    if (profile.type === 'oauth2') this.#oauth.forget(`${env}/${id}`);
  }

  /** The hosts this environment may call: its URLs, plain connections, hosts and token URLs. */
  async #allowlist(
    env: string,
    renderString: (t: string) => Promise<string>,
  ): Promise<HostAllowlist> {
    const { manifest } = this.#o;
    const environment = manifest.environments?.[env] ?? {};
    const entries: string[] = [];
    for (const url of Object.values(environment.urls ?? {})) entries.push(await renderString(url));
    for (const url of Object.values(environment.connections ?? {})) {
      // Connections that hide their address in a secret are only needed by probes.
      if (!hasPlaceholders(url)) entries.push(url);
    }
    entries.push(...(environment.hosts ?? []));
    for (const node of Object.values(manifest.nodes ?? {})) entries.push(...(node.hosts ?? []));
    const profiles = [
      ...Object.values(manifest.auth ?? {}),
      ...Object.values(environment.auth ?? {}),
    ];
    for (const profile of profiles) {
      if (profile.type === 'oauth2') entries.push(await renderString(profile.tokenUrl));
    }
    return new HostAllowlist(entries);
  }

  #emit(type: string, run: RunRecord): void {
    if (!this.#o.onEvent && !this.#o.log) return;
    const safe = redactRun(run, this.#o.redactor);
    this.#o.onEvent?.(type, safe);
    void this.#o.log?.append({ type, at: new Date().toISOString(), data: safe });
  }
}

/** A plain message for anything that stopped a call. */
function explain(error: unknown): string {
  if (
    error instanceof HttpError ||
    error instanceof RequestBlockedError ||
    error instanceof SecretError ||
    error instanceof AuthError ||
    error instanceof RenderError ||
    error instanceof CallError
  ) {
    return error.message;
  }
  return `Unexpected error: ${error instanceof Error ? error.message : String(error)}`;
}
