import { createHash } from 'node:crypto';
import {
  type AuthProfile,
  environmentPolicy,
  type Graph,
  hasPlaceholders,
  type LoginStep,
  type Manifest,
} from '@systemscope/spec';
import { HostAllowlist } from '../guards/hosts.ts';
import { ConfirmationStore, decide, UnlockStore } from '../guards/policy.ts';
import { HttpError, type HttpRequest, type SendOptions } from '../http/client.ts';
import { RequestBlockedError, type SentResponse, send } from '../http/send.ts';
import type { EventLog, RunRecord, RunStatus, RunStore, StepRecord } from '../runs/store.ts';
import { bodyPreview, redactRun } from '../runs/store.ts';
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
  type CallSpec,
  type PlannedCall,
  planCall,
} from './build-request.ts';
import { RenderError, render } from './render.ts';

/** A call someone asked the runner to make. */
export interface CallRequest extends CallSpec {
  env: string;
  /** The id of a "Send it?" question the person answered yes to. */
  confirm?: string;
  timeoutMs?: number;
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
        reason:
          'This workspace is not trusted yet, so it makes no calls. Trust it first; SystemScope shows which hosts and files it would use.',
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

  async #run(request: CallRequest, plan: PlannedCall): Promise<RunRecord> {
    const o = this.#o;
    const started = Date.now();
    const run: RunRecord = {
      id: ulid(),
      kind: 'request',
      status: 'running',
      env: request.env,
      label: plan.endpoint ? `${plan.label} (${plan.endpoint})` : plan.label,
      startedAt: new Date(started).toISOString(),
      steps: [],
    };
    this.#emit('run.started', run);

    const step: StepRecord = { id: 'call', label: plan.label, status: 'running' };
    run.steps.push(step);
    try {
      const environment = o.manifest.environments?.[request.env] ?? {};
      const variables = await loadEnvironmentVariables({
        dotenv: environment.dotenv ?? [],
        manifestDir: o.manifestDir,
        projectRoot: o.projectRoot,
        allowFiles: o.allowFiles,
        processEnv: o.processEnv ?? process.env,
      });
      const secrets: SecretContext = {
        projectRoot: o.projectRoot,
        env: variables.values,
        allowFiles: o.allowFiles,
        ledger: o.ledger,
        trusted: o.trusted,
        track: (value) => o.redactor.track(value),
      };
      const vars = { ...(o.manifest.vars ?? {}), ...(environment.vars ?? {}) };
      const secret = (source: Parameters<typeof resolveSecret>[0]) =>
        resolveSecret(source, secrets);
      const renderWith = (values: Readonly<Record<string, unknown>> = {}) => ({
        vars,
        values,
        secret,
      });
      const renderString = async (
        template: string,
        values: Readonly<Record<string, unknown>> = {},
      ) => String(await render(template, renderWith(values)));

      const allowlist = await this.#allowlist(request.env, renderString);
      const sender: Sender = (http) =>
        send(
          { ...http, ...(request.timeoutMs ? { timeoutMs: request.timeoutMs } : {}) },
          allowlist,
          o.sendOptions,
        );

      const profile = plan.auth ? this.#profile(request.env, plan.auth) : undefined;
      const signIn = async (): Promise<{ added: AuthAddition; values: Record<string, unknown> }> =>
        profile && plan.auth
          ? this.#signIn(request.env, plan.auth, profile, { renderString, sender, secret, vars })
          : { added: NO_AUTH, values: {} };

      let auth = await signIn();
      const build = async () => {
        const parts = (await render(plan.parts, renderWith(auth.values))) as typeof plan.parts;
        return withAuth(assembleRequest(plan.method, parts), auth.added);
      };
      let http = await build();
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
        http = await build();
        response = await sender(http);
      }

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
    } catch (error) {
      step.status = 'error';
      step.error = explain(error);
    }

    run.status = step.status as RunStatus;
    if (step.error) run.error = step.error;
    const finished = Date.now();
    run.finishedAt = new Date(finished).toISOString();
    run.durationMs = finished - started;
    const safe = redactRun(run, o.redactor);
    await o.store?.save(run);
    this.#emit('run.finished', safe);
    return safe;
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
