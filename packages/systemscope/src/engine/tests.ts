import {
  type Budget,
  type CallStep,
  callsPerRun,
  checkLoadProfile,
  defaultBudget,
  defaultProbe,
  type Expect,
  environmentPolicy,
  evaluateExpect,
  formatMs,
  type Graph,
  type LatencySummary,
  type LoadSecondSummary,
  limitWarning,
  loadPermission,
  type Manifest,
  profileConcurrency,
  type RunRecord,
  type RunStatus,
  resolveEndpointRef,
  type StepRecord,
  type StoredLatency,
  type StoredLoad,
  type StoredLoadStep,
  summarize,
  toMs,
  toShare,
  UNTIL_INTERVAL_MS,
  UNTIL_TIMEOUT_MS,
  untilTries,
  verdict,
} from '@systemscope/spec';
import { resolveForLoad } from '../guards/hosts.ts';
import type { LoadFlowStep } from '../load/flow.ts';
import { type LoadRun, startFlowLoad, startLoad } from '../load/run.ts';
import { probeNode } from '../probes/node.ts';
import { ulid } from '../runs/ulid.ts';
import type { CallEngine, CallRequest } from './call-engine.ts';
import { extractAll } from './extract.ts';
import { SchemaChecker, type SchemaContext, SchemaError } from './schema.ts';
import { newTraceId } from './trace.ts';

type TestSpec = NonNullable<Manifest['tests']>[string];

export interface TestRunOptions {
  env: string;
  /** The person agreed to calls that change data for this whole run. */
  confirmed?: boolean;
  /** A flow run started by itself rather than as a test. */
  kind?: 'test' | 'flow';
  /** Set by the run itself: the trace its calls carry. */
  traceId?: string;
}

export interface TestFilter {
  ids?: readonly string[];
  tags?: readonly string[];
  types?: readonly string[];
}

/** The run's status from its steps: any failure fails it; only skips make it skipped. */
export function overallStatus(steps: readonly StepRecord[]): RunStatus {
  if (steps.length === 0) return 'skipped';
  if (steps.some((s) => s.status === 'failed' || s.status === 'error' || s.status === 'blocked')) {
    return steps.some((s) => s.status === 'failed')
      ? 'failed'
      : steps.some((s) => s.status === 'error')
        ? 'error'
        : 'blocked';
  }
  if (steps.some((s) => s.status === 'cancelled')) return 'cancelled';
  return steps.every((s) => s.status === 'skipped') ? 'skipped' : 'passed';
}

/** GET endpoints of the given nodes that need no path parameters: what smoke tests call by default. */
export function smokeCalls(graph: Graph, nodes?: readonly string[]): string[] {
  return [...graph.endpoints.values()]
    .filter(
      (e) =>
        e.endpoint.method === 'GET' &&
        e.endpoint.path !== undefined &&
        !e.endpoint.path.includes('{') &&
        (!nodes || nodes.includes(e.node)),
    )
    .map((e) => e.ref);
}

/** The request parts a test sets for its calls. */
type RequestParts = Pick<CallRequest, 'params' | 'query' | 'headers' | 'body' | 'auth'>;

/** What every call of one run shares. */
interface CallExtra {
  schemas: SchemaChecker;
  timeoutMs?: number;
  parts?: RequestParts;
}

function requestParts(test: RequestParts): RequestParts {
  return {
    ...(test.params ? { params: test.params } : {}),
    ...(test.query ? { query: test.query } : {}),
    ...(test.headers ? { headers: test.headers } : {}),
    ...(test.body !== undefined ? { body: test.body } : {}),
    ...(test.auth ? { auth: test.auth } : {}),
  };
}

/**
 * Runs the manifest's tests: health checks every node that has a probe, smoke calls endpoints
 * and checks what they answer, contract checks answers against the declared response schemas,
 * and latency times one endpoint against its budget. Each test becomes one run whose steps say
 * what passed.
 */
/**
 * How timings measure up: against a test's own thresholds (strict: anything past a limit fails),
 * or else the endpoint's budget (only past its warning band fails). Errors count against an
 * `errorRate` when one is set, and fail the test when none is. `calls` is how many calls the
 * errors are a share of: by default the timed ones and the failed ones, which a latency test
 * keeps apart.
 */
function judge(
  summary: LatencySummary,
  errors: number,
  firstError: string | undefined,
  budget: Budget | undefined,
  strict: boolean,
  calls = summary.count + errors,
  /** What the errors and `calls` count: calls, or whole runs of a flow. */
  noun: 'calls' | 'runs' = 'calls',
): { limits: StoredLatency['limits']; verdicts: StoredLatency['verdicts']; problems: string[] } {
  const limits: StoredLatency['limits'] = {};
  const verdicts: StoredLatency['verdicts'] = {};
  const problems: string[] = [];
  for (const key of ['p50', 'p95', 'p99'] as const) {
    const value = budget?.[key];
    if (value === undefined || summary.count === 0) continue;
    const limit = toMs(value);
    limits[key] = limit;
    const result = verdict(summary[key], limit);
    verdicts[key] = result;
    if (strict ? result !== 'ok' : result === 'over') {
      problems.push(
        strict
          ? `${key} was ${formatMs(summary[key])}; the limit is ${formatMs(limit)}.`
          : `${key} was ${formatMs(summary[key])}, over the ${formatMs(limit)} budget.`,
      );
    }
  }
  const rate = calls ? errors / calls : 0;
  if (budget?.errorRate !== undefined) {
    const limit = toShare(budget.errorRate);
    limits.errorRate = limit;
    verdicts.errorRate = rate <= limit ? 'ok' : 'over';
    if (rate > limit) {
      problems.push(
        `${errors} of ${calls} ${noun} failed (${percent(rate)}); the limit is ${percent(limit)}.`,
      );
    }
  } else if (errors > 0) {
    problems.push(`${errors} of ${calls} ${noun} failed: ${firstError}`);
  }
  return { limits, verdicts, problems };
}

export class TestRunner {
  readonly #engine: CallEngine;
  readonly #manifest: Manifest;
  readonly #graph: Graph;
  readonly #files: SchemaContext;

  /** `files` says where schema files may be read from: inside the project only. */
  constructor(engine: CallEngine, manifest: Manifest, graph: Graph, files: SchemaContext) {
    this.#engine = engine;
    this.#manifest = manifest;
    this.#graph = graph;
    this.#files = files;
  }

  /**
   * The manifest's tests that match the filter, in manifest order. A load test is heavy, so
   * "every test" leaves it out: it runs only when picked by id, by type or by tag.
   */
  select(filter: TestFilter = {}): [string, TestSpec][] {
    const picked =
      filter.ids !== undefined || filter.types !== undefined || filter.tags !== undefined;
    return Object.entries(this.#manifest.tests ?? {}).filter(
      ([id, test]) =>
        (picked || test.type !== 'load') &&
        (!filter.ids || filter.ids.includes(id)) &&
        (!filter.types || filter.types.includes(test.type)) &&
        (!filter.tags || (test.tags ?? []).some((tag) => filter.tags?.includes(tag))),
    );
  }

  /**
   * What "Run smoke" runs: the tests tagged smoke, or, when none are, a health check of every
   * node and a smoke test of every GET that needs no parameters, so it works with no tests set up.
   * A quick check never puts anything under load, whatever its tags.
   */
  smokeSuite(): [string, TestSpec][] {
    const tagged = this.select({ tags: ['smoke'] }).filter(([, test]) => test.type !== 'load');
    if (tagged.length > 0) return tagged;
    return [
      ['health', { type: 'health', label: 'Every part answers' }],
      ['smoke', { type: 'smoke', label: 'Every plain GET answers' }],
    ];
  }

  /** The endpoints a test calls, to know before it runs whether any call can change data. */
  callsOf(test: TestSpec): string[] {
    switch (test.type) {
      case 'smoke':
        return (
          test.calls ??
          smokeCalls(this.#graph, test.target === undefined ? undefined : [test.target].flat())
        );
      case 'contract':
        return [test.target].flat();
      case 'latency':
        return [test.target];
      case 'flow':
        return this.#flowCalls(test.flow);
      case 'load':
        // A load of a whole flow makes every call the flow makes.
        return test.target ? [test.target] : test.flow ? this.#flowCalls(test.flow) : [];
      default:
        return [];
    }
  }

  #flowCalls(name: string): string[] {
    return (this.#manifest.flows?.[name]?.steps ?? []).flatMap((step) =>
      'call' in step ? [step.call] : [],
    );
  }

  async run(id: string, options: TestRunOptions): Promise<RunRecord> {
    return this.runSpec(id, this.#manifest.tests?.[id], options);
  }

  /** Runs a test given in full, such as one the smoke preset made up. */
  async runSpec(
    id: string,
    test: TestSpec | undefined,
    options: TestRunOptions,
  ): Promise<RunRecord> {
    const started = Date.now();
    // Calls carry the run's trace where the environment allows: live mode links real spans to it.
    const environment = this.#manifest.environments?.[options.env];
    const traceId =
      environment && environmentPolicy(environment).propagateTrace ? newTraceId() : undefined;
    if (traceId) options = { ...options, traceId };
    const run: RunRecord = {
      id: ulid(),
      kind: options.kind ?? 'test',
      status: 'running',
      env: options.env,
      label: test?.label ?? id,
      // A flow run by itself is not one of the manifest's tests.
      ...(options.kind === 'flow' ? {} : { test: id }),
      ...(traceId ? { traceId } : {}),
      startedAt: new Date(started).toISOString(),
      steps: [],
    };
    const finish = async (status?: RunStatus, error?: string) => {
      run.status = status ?? overallStatus(run.steps);
      if (error) run.error = error;
      const finished = Date.now();
      run.finishedAt = new Date(finished).toISOString();
      run.durationMs = finished - started;
      return this.#engine.finishRun(run);
    };

    if (!test) return finish('error', `There is no test ${id}.`);
    if (test.type === 'flow') run.flow = test.flow;
    if (test.skip)
      return finish('skipped', typeof test.skip === 'string' ? test.skip : 'Marked skip.');
    if (test.env && !test.env.includes(options.env)) {
      return finish('skipped', `Runs only in ${test.env.join(', ')}.`);
    }
    this.#engine.startRun(run);
    const record = (step: StepRecord) => {
      run.steps.push(step);
      this.#engine.stepFinished(run.id, step);
    };
    const timeoutMs = test.timeout ? toMs(test.timeout) : undefined;
    const retries = test.retries ?? 0;
    // Read afresh for every run, so an edited OpenAPI file is never checked from a stale copy.
    const schemas = new SchemaChecker(this.#files);
    const extra = { schemas, ...(timeoutMs ? { timeoutMs } : {}) };

    switch (test.type) {
      case 'health':
        for (const step of await this.#health(test.target, options.env, timeoutMs)) record(step);
        break;
      case 'smoke': {
        const nodes = test.target === undefined ? undefined : [test.target].flat();
        const calls = test.calls ?? smokeCalls(this.#graph, nodes);
        for (const ref of calls) {
          record(
            await this.#retry(retries, () =>
              this.#call(ref, options, test.expect ?? { status: '2xx' }, extra),
            ),
          );
        }
        break;
      }
      case 'contract': {
        const parts = requestParts(test);
        for (const ref of [test.target].flat()) {
          record(
            await this.#retry(retries, () => this.#contract(ref, options, { ...extra, parts })),
          );
        }
        break;
      }
      case 'latency':
        record(await this.#latency(test, options, timeoutMs));
        break;
      case 'flow':
        await this.#flow(test.flow, options, record, extra);
        break;
      case 'load':
        record(await this.#load(test, options, run.id));
        break;
      default:
        return finish('skipped', 'This kind of test is not available yet.');
    }
    return finish();
  }

  /** Runs every selected test in turn. */
  async runAll(filter: TestFilter, options: TestRunOptions): Promise<RunRecord[]> {
    const runs: RunRecord[] = [];
    for (const [id] of this.select(filter)) runs.push(await this.run(id, options));
    return runs;
  }

  /**
   * Times an endpoint: untimed warm-up calls first, then the samples, `concurrency` at a time.
   * Explicit thresholds are hard limits; without them the budget applies (the endpoint's, its
   * node's, or the default for the node's kind), where up to 25% over is a warning that still
   * passes. Failed calls count against `errorRate`, or fail the test when it sets none: timings
   * of failing calls mean little.
   */
  async #latency(
    test: Extract<TestSpec, { type: 'latency' }>,
    options: TestRunOptions,
    timeoutMs?: number,
  ): Promise<StepRecord> {
    const entry = resolveEndpointRef(this.#graph, test.target);
    const request: CallRequest = {
      env: options.env,
      endpoint: test.target,
      ...requestParts(test),
      ...(timeoutMs ? { timeoutMs } : {}),
    };
    const id = `latency:${test.target}`;
    const samples = test.samples ?? 20;
    const warmup = test.warmup ?? 2;
    const concurrency = Math.min(test.concurrency ?? 1, samples);
    const route = entry ? `${entry.endpoint.method} ${entry.endpoint.path}` : test.target;
    const label = `${route} × ${samples}`;
    const node = entry ? { node: entry.node } : {};
    const call = () =>
      this.#engine.step(request, { id, ...(options.confirmed ? { confirmed: true } : {}) });

    // A call that cannot be made at all says so once, rather than as a pile of failed samples.
    const first = await call();
    if (first.step.status === 'blocked' || (first.step.status === 'error' && !first.step.request)) {
      return { ...first.step, id, label, ...node };
    }
    for (let i = 1; i < warmup; i++) await call();

    const times: number[] = [];
    let errors = 0;
    let firstError: string | undefined;
    const tally = ({ step, response }: Awaited<ReturnType<typeof call>>) => {
      if (response && response.status < 400) times.push(response.timings.total);
      else {
        errors += 1;
        firstError ??= step.error ?? `one answered ${response?.status}`;
      }
    };
    // Without a warm-up, the first call was already the first sample.
    let started = 0;
    if (warmup === 0) {
      tally(first);
      started = 1;
    }
    const worker = async () => {
      while (started < samples) {
        started += 1;
        tally(await call());
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));

    const summary = summarize(times, errors);
    const graphNode = entry ? this.#graph.nodes.get(entry.node) : undefined;
    const strict = test.thresholds !== undefined;
    const budget =
      test.thresholds ??
      entry?.endpoint.budget ??
      (graphNode ? defaultBudget(graphNode.kind, graphNode.node.budget) : undefined);
    const { limits, verdicts, problems } = judge(summary, errors, firstError, budget, strict);

    return {
      id,
      label,
      ...node,
      status: problems.length === 0 ? 'passed' : 'failed',
      ...(entry ? { endpoint: entry.ref } : {}),
      latency: { ...summary, limits, verdicts, strict },
      ...(problems.length > 0 ? { error: problems.join(' ') } : {}),
    };
  }

  /** Load tests running now, by run id, so they can be stopped. */
  readonly #loads = new Map<string, LoadRun>();

  /** Stops a load test that is running. True when there was one to stop. */
  cancel(runId: string): boolean {
    const run = this.#loads.get(runId);
    run?.cancel();
    return run !== undefined;
  }

  /**
   * Puts an endpoint under load in a thread of its own, within what its environment allows, and
   * judges the timings like a latency test. Each second goes out as `run.progress`, for a live
   * chart. Nothing is called when the environment refuses: not even a sign-in.
   */
  async #load(
    test: Extract<TestSpec, { type: 'load' }>,
    options: TestRunOptions,
    runId: string,
  ): Promise<StepRecord> {
    const id = 'load';
    const target = test.target;
    if (!target) {
      return test.flow
        ? this.#flowLoad(test, test.flow, options, runId)
        : { id, label: 'Load', status: 'error', error: 'A load test needs a target or a flow.' };
    }
    const label = `Load on ${target}`;
    const environment = this.#manifest.environments?.[options.env];
    if (!environment) {
      return { id, label, status: 'error', error: `There is no environment ${options.env}.` };
    }
    const request: CallRequest = { env: options.env, endpoint: target, ...requestParts(test) };
    const host = await this.#engine.targetHost(request);
    // Looked up once: the load connects only to these addresses.
    const found = host === undefined ? undefined : await resolveForLoad(host);
    const permission = loadPermission(environment, options.env, found?.private === true);
    if (!permission.allowed) return { id, label, status: 'blocked', error: permission.reason };
    const profile = test.profile;
    const problems = checkLoadProfile(profile, permission.caps);
    if (problems.length > 0) return { id, label, status: 'blocked', error: problems.join(' ') };
    const prepared = await this.#engine.prepare(request, {
      ...(options.confirmed ? { confirmed: true } : {}),
    });
    if (!prepared.ok) return { id, label, status: prepared.status, error: prepared.reason };

    const entry = resolveEndpointRef(this.#graph, target);
    const warnings: string[] = [];
    const tooMany = limitWarning(profile, entry?.endpoint.limits, prepared.plan.label);
    if (tooMany) warnings.push(tooMany);
    const seconds: LoadSecondSummary[] = [];
    const latencies: number[] = [];
    const totals = { sent: 0, done: 0, errors: 0, dropped: 0, saturated: 0 };
    let firstError: string | undefined;
    const run = startLoad(
      {
        url: prepared.http.url,
        method: prepared.http.method,
        headers: prepared.http.headers ?? {},
        ...(prepared.http.body !== undefined ? { body: String(prepared.http.body) } : {}),
        // Pinned only when the URL names the host that was looked up.
        ...(found && host === new URL(prepared.http.url).hostname
          ? { addresses: found.addresses }
          : {}),
      },
      {
        model:
          profile.rps !== undefined
            ? { rps: profile.rps, maxVus: profileConcurrency(profile, permission.caps) }
            : { vus: profile.vus ?? 1 },
        durationMs: toMs(profile.duration),
        ...(profile.rampUp ? { rampUpMs: toMs(profile.rampUp) } : {}),
        ...(test.timeout ? { timeoutMs: toMs(test.timeout) } : {}),
      },
      (second) => {
        const timed = summarize(second.latencies);
        const shown: LoadSecondSummary = {
          second: second.second,
          sent: second.sent,
          done: second.done,
          errors: second.errors,
          dropped: second.dropped,
          ...(timed.count > 0 ? { p50: timed.p50, p95: timed.p95, max: timed.max } : {}),
          saturated: second.saturated,
        };
        seconds.push(shown);
        for (const ms of second.latencies) latencies.push(ms);
        totals.sent += second.sent;
        totals.done += second.done;
        totals.errors += second.errors;
        totals.dropped += second.dropped;
        if (second.saturated) totals.saturated++;
        firstError ??= Object.keys(second.statuses)
          .filter((status) => status !== 'cancelled' && !/^[23]/.test(status))
          .map((status) =>
            /^\d+$/.test(status) ? `one answered ${status}` : `one got ${status}`,
          )[0];
        this.#engine.progress({ runId, ...shown });
      },
    );
    this.#loads.set(runId, run);
    const outcome = await run.done;
    this.#loads.delete(runId);
    if (!outcome.ok) return { id, label, status: 'error', error: outcome.error };

    const summary = summarize(latencies, totals.errors);
    const graphNode = entry ? this.#graph.nodes.get(entry.node) : undefined;
    const strict = test.thresholds !== undefined;
    const budget =
      test.thresholds ??
      entry?.endpoint.budget ??
      (graphNode ? defaultBudget(graphNode.kind, graphNode.node.budget) : undefined);
    // Every call that finished is timed, failed ones too (as k6 does), so the calls that finished
    // are what the failures are a share of: counting them again would halve the share.
    const judged = judge(summary, totals.errors, firstError, budget, strict, totals.done);
    if (totals.saturated > 0) {
      warnings.push(
        `The generator fell behind in ${totals.saturated} of ${seconds.length} seconds: for this much load, export the test to k6.`,
      );
    }
    const load: StoredLoad = {
      target,
      ...(profile.rps !== undefined ? { rps: profile.rps } : { vus: profile.vus ?? 1 }),
      durationMs: Math.round(outcome.durationMs),
      sent: totals.sent,
      done: totals.done,
      errors: totals.errors,
      dropped: totals.dropped,
      throughput: totals.done / Math.max(0.001, outcome.durationMs / 1000),
      ...(summary.count > 0
        ? { p50: summary.p50, p95: summary.p95, p99: summary.p99, max: summary.max }
        : {}),
      saturatedSeconds: totals.saturated,
      limits: judged.limits,
      verdicts: judged.verdicts,
      strict,
      ...(warnings.length > 0 ? { warnings } : {}),
      seconds,
    };
    const status = outcome.cancelled
      ? 'cancelled'
      : judged.problems.length === 0
        ? 'passed'
        : 'failed';
    return {
      id,
      label,
      ...(entry ? { node: entry.node, endpoint: entry.ref } : {}),
      status,
      load,
      ...(outcome.cancelled
        ? { error: 'Stopped before the end.' }
        : judged.problems.length > 0
          ? { error: judged.problems.join(' ') }
          : {}),
    };
  }

  /**
   * A load of a whole flow: each run goes through every step in order, as a flow run does, with
   * values that steps save passed on and fresh ones made for each run. Its hosts and caps are
   * checked before anyone signs in; then each step is prepared once, and the load fills in what
   * changes. Runs are judged against the test's thresholds or the flow's budget, and each step's
   * own calls against its endpoint's budget, as warnings.
   */
  async #flowLoad(
    test: Extract<TestSpec, { type: 'load' }>,
    name: string,
    options: TestRunOptions,
    runId: string,
  ): Promise<StepRecord> {
    const id = 'load';
    const label = `Load on the ${name} flow`;
    const flow = this.#manifest.flows?.[name];
    if (!flow) return { id, label, status: 'error', error: `There is no flow ${name}.` };
    const environment = this.#manifest.environments?.[options.env];
    if (!environment) {
      return { id, label, status: 'error', error: `There is no environment ${options.env}.` };
    }
    const callSteps = flow.steps.flatMap((step, index) =>
      'call' in step ? [{ step, index, id: step.id ?? `step-${index + 1}` }] : [],
    );
    if (callSteps.length === 0) {
      return { id, label, status: 'error', error: `The ${name} flow has no call to load.` };
    }
    // Each host looked up once, before anything is sent: the load connects only to these.
    const names = await Promise.all(
      callSteps.map(({ step }) =>
        this.#engine.targetHost({ env: options.env, endpoint: step.call }),
      ),
    );
    const hosts = [...new Set(names.filter((host): host is string => host !== undefined))];
    const found = new Map(
      await Promise.all(hosts.map(async (host) => [host, await resolveForLoad(host)] as const)),
    );
    const everyPrivate =
      names.every((host) => host !== undefined) && [...found.values()].every((f) => f.private);
    const permission = loadPermission(environment, options.env, everyPrivate);
    if (!permission.allowed) return { id, label, status: 'blocked', error: permission.reason };
    const profile = test.profile;
    const problems = checkLoadProfile(profile, permission.caps, callsPerRun(flow));
    if (problems.length > 0) return { id, label, status: 'blocked', error: problems.join(' ') };

    const steps: LoadFlowStep[] = [];
    const shown: Omit<StoredLoadStep, 'calls' | 'errors'>[] = [];
    const warnings: string[] = [];
    for (const [index, step] of flow.steps.entries()) {
      const stepId = ('id' in step && step.id) || `step-${index + 1}`;
      if ('hop' in step) continue;
      if ('wait' in step) {
        steps.push({ kind: 'wait', id: stepId, ms: toMs(step.wait) });
        continue;
      }
      const ready = await this.#engine.prepareWithHoles(
        {
          env: options.env,
          endpoint: step.call,
          ...(step.params ? { params: step.params } : {}),
          ...(step.query ? { query: step.query } : {}),
          ...(step.headers ? { headers: step.headers } : {}),
          ...(step.body !== undefined ? { body: step.body } : {}),
          ...(step.auth ? { auth: step.auth } : {}),
        },
        options.confirmed ? { confirmed: true } : {},
      );
      if (!ready.ok) {
        return {
          id,
          label,
          status: ready.status,
          error: `Step ${index + 1} (${step.call}): ${ready.reason}`,
        };
      }
      const { schema, ...checks } = step.expect ?? {};
      if (schema !== undefined) {
        warnings.push(`Under load, step ${stepId}'s answers are not checked against its schema.`);
      }
      const until = step.until;
      steps.push({
        kind: 'call',
        id: stepId,
        label: ready.plan.label,
        method: ready.plan.method,
        parts: ready.parts,
        holes: ready.holes,
        auth: ready.auth,
        host: ready.host,
        ...(step.expect ? { expect: checks } : {}),
        ...(until
          ? {
              until: {
                expect: {
                  ...(until.status !== undefined ? { status: until.status } : {}),
                  ...(until.body ? { body: until.body } : {}),
                },
                intervalMs: until.interval ? toMs(until.interval) : UNTIL_INTERVAL_MS,
                timeoutMs: until.timeout ? toMs(until.timeout) : UNTIL_TIMEOUT_MS,
              },
            }
          : {}),
        ...(step.extract ? { extract: step.extract } : {}),
      });
      const entry = resolveEndpointRef(this.#graph, step.call);
      const graphNode = entry ? this.#graph.nodes.get(entry.node) : undefined;
      const budget =
        entry?.endpoint.budget ??
        (graphNode ? defaultBudget(graphNode.kind, graphNode.node.budget) : undefined);
      shown.push({
        id: stepId,
        label: ready.plan.label,
        ...(entry ? { endpoint: entry.ref, node: entry.node } : {}),
        ...(budget?.p95 !== undefined ? { budget: toMs(budget.p95) } : {}),
      });
      // A service's own rate limit, against every call this step makes at the rate asked.
      if (entry?.endpoint.limits) {
        const tries = step.until ? untilTries(step.until) : 1;
        const asked =
          profile.rps === undefined ? profile : { ...profile, rps: profile.rps * tries };
        const tooMany = limitWarning(asked, entry.endpoint.limits, ready.plan.label);
        if (tooMany) warnings.push(tooMany);
      }
    }

    const seconds: LoadSecondSummary[] = [];
    const runTimes: number[] = [];
    const totals = { sent: 0, done: 0, errors: 0, dropped: 0, saturated: 0, calls: 0 };
    const stepTimes = new Map<string, number[]>();
    const stepCounts = new Map<string, { calls: number; errors: number }>();
    const reasons = new Map<string, number>();
    const addresses = Object.fromEntries(
      [...found].filter(([, f]) => f.addresses.length > 0).map(([host, f]) => [host, f.addresses]),
    );
    const run = startFlowLoad(
      { steps, ...(Object.keys(addresses).length > 0 ? { addresses } : {}) },
      {
        model:
          profile.rps !== undefined
            ? { rps: profile.rps, maxVus: profileConcurrency(profile, permission.caps) }
            : { vus: profile.vus ?? 1 },
        durationMs: toMs(profile.duration),
        ...(profile.rampUp ? { rampUpMs: toMs(profile.rampUp) } : {}),
        ...(test.timeout ? { timeoutMs: toMs(test.timeout) } : {}),
      },
      (second) => {
        let calls = 0;
        for (const [stepId, stats] of Object.entries(second.steps ?? {})) {
          calls += stats.done;
          const times = stepTimes.get(stepId) ?? [];
          for (const ms of stats.latencies) times.push(ms);
          stepTimes.set(stepId, times);
          const counted = stepCounts.get(stepId) ?? { calls: 0, errors: 0 };
          counted.calls += stats.done;
          counted.errors += stats.errors;
          stepCounts.set(stepId, counted);
        }
        for (const [reason, count] of Object.entries(second.failures ?? {})) {
          reasons.set(reason, (reasons.get(reason) ?? 0) + count);
        }
        const timed = summarize(second.latencies);
        const summary: LoadSecondSummary = {
          second: second.second,
          sent: second.sent,
          done: second.done,
          errors: second.errors,
          dropped: second.dropped,
          ...(timed.count > 0 ? { p50: timed.p50, p95: timed.p95, max: timed.max } : {}),
          calls,
          saturated: second.saturated,
        };
        seconds.push(summary);
        for (const ms of second.latencies) runTimes.push(ms);
        totals.sent += second.sent;
        totals.done += second.done;
        totals.errors += second.errors;
        totals.dropped += second.dropped;
        totals.calls += calls;
        if (second.saturated) totals.saturated++;
        this.#engine.progress({ runId, ...summary });
      },
    );
    this.#loads.set(runId, run);
    const outcome = await run.done;
    this.#loads.delete(runId);
    if (!outcome.ok) return { id, label, status: 'error', error: outcome.error };

    const failures = [...reasons]
      .sort((a, b) => b[1] - a[1])
      .map(([reason, count]) => ({ reason, count }));
    const summary = summarize(runTimes, totals.errors);
    const strict = test.thresholds !== undefined;
    const declared = test.thresholds ?? flow.budget;
    // A flow's budget gives its whole time as `total`: that is what each run is held to.
    const budget: Budget | undefined = declared
      ? {
          ...(declared.p50 !== undefined ? { p50: declared.p50 } : {}),
          ...((declared.p95 ?? declared.total) !== undefined
            ? { p95: declared.p95 ?? declared.total }
            : {}),
          ...(declared.p99 !== undefined ? { p99: declared.p99 } : {}),
          ...(declared.errorRate !== undefined ? { errorRate: declared.errorRate } : {}),
        }
      : undefined;
    const judged = judge(
      summary,
      totals.errors,
      failures[0]?.reason,
      budget,
      strict,
      totals.done,
      'runs',
    );
    const stepResults: StoredLoadStep[] = shown.map((step) => {
      const counted = stepCounts.get(step.id) ?? { calls: 0, errors: 0 };
      const timed = summarize(stepTimes.get(step.id) ?? [], counted.errors);
      const result: StoredLoadStep = {
        ...step,
        calls: counted.calls,
        errors: counted.errors,
        ...(timed.count > 0
          ? { p50: timed.p50, p95: timed.p95, p99: timed.p99, max: timed.max }
          : {}),
      };
      if (step.budget !== undefined && timed.count > 0) {
        result.verdict = verdict(timed.p95, step.budget);
        if (result.verdict === 'over') {
          warnings.push(
            `Step ${step.id} (${step.label}) had a p95 of ${formatMs(timed.p95)}, over the ${formatMs(step.budget)} its endpoint expects.`,
          );
        }
      }
      return result;
    });
    if (totals.saturated > 0) {
      warnings.push(
        `The generator fell behind in ${totals.saturated} of ${seconds.length} seconds: for this much load, export the test to k6.`,
      );
    }
    const load: StoredLoad = {
      flow: name,
      ...(profile.rps !== undefined ? { rps: profile.rps } : { vus: profile.vus ?? 1 }),
      durationMs: Math.round(outcome.durationMs),
      sent: totals.sent,
      done: totals.done,
      errors: totals.errors,
      dropped: totals.dropped,
      throughput: totals.done / Math.max(0.001, outcome.durationMs / 1000),
      ...(summary.count > 0
        ? { p50: summary.p50, p95: summary.p95, p99: summary.p99, max: summary.max }
        : {}),
      saturatedSeconds: totals.saturated,
      limits: judged.limits,
      verdicts: judged.verdicts,
      strict,
      ...(warnings.length > 0 ? { warnings } : {}),
      seconds,
      steps: stepResults,
      calls: totals.calls,
      ...(failures.length > 0 ? { failures: failures.slice(0, 10) } : {}),
    };
    const status = outcome.cancelled
      ? 'cancelled'
      : judged.problems.length === 0
        ? 'passed'
        : 'failed';
    return {
      id,
      label,
      status,
      load,
      ...(outcome.cancelled
        ? { error: 'Stopped before the end.' }
        : judged.problems.length > 0
          ? { error: judged.problems.join(' ') }
          : {}),
    };
  }

  /** Tries again after a failure or an error; a blocked or skipped step would only repeat. */
  async #retry(retries: number, attempt: () => Promise<StepRecord>): Promise<StepRecord> {
    let step = await attempt();
    for (let i = 0; i < retries && (step.status === 'failed' || step.status === 'error'); i++) {
      step = await attempt();
    }
    return step;
  }

  /**
   * Calls an endpoint and checks the answer against what it declares: its response schema, its
   * usual status (any 2xx when not given) and its content type when given.
   */
  #contract(ref: string, options: TestRunOptions, extra: CallExtra): Promise<StepRecord> {
    const entry = resolveEndpointRef(this.#graph, ref);
    const response = entry?.endpoint.response;
    if (entry && response?.schema === undefined) {
      const { method, path } = entry.endpoint;
      return Promise.resolve({
        id: ref,
        label: method && path ? `${method} ${path}` : ref,
        node: entry.node,
        status: 'skipped',
        error: 'It declares no response schema to check against.',
      });
    }
    const expect: Expect = {
      status: response?.status ?? '2xx',
      ...(response?.contentType
        ? { headers: { 'content-type': { contains: response.contentType } } }
        : {}),
      schema: 'endpoint',
    };
    return this.#call(ref, options, expect, extra);
  }

  /**
   * Runs a flow's steps in order. A call can use what earlier steps saved (`${steps.order.id}`)
   * and wait for a result that comes later (`until`). A hop is described, not called: live mode
   * will see it happen. Once a step does not pass, the rest are skipped, and say why.
   */
  async #flow(
    name: string,
    options: TestRunOptions,
    record: (step: StepRecord) => void,
    extra: CallExtra,
  ): Promise<void> {
    const flow = this.#manifest.flows?.[name];
    if (!flow) {
      record({ id: name, label: name, status: 'error', error: `There is no flow ${name}.` });
      return;
    }
    const saved: Record<string, Record<string, unknown>> = {};
    let stopped: string | undefined;
    const started = Date.now();
    const timed = (step: StepRecord, from: number): StepRecord => ({
      ...step,
      offsetMs: from - started,
      durationMs: Date.now() - from,
    });
    for (const [index, step] of flow.steps.entries()) {
      const from = Date.now();
      const id = ('id' in step && step.id) || `step-${index + 1}`;
      const label = 'call' in step ? step.call : 'hop' in step ? step.hop : `wait ${step.wait}`;
      const hop = 'hop' in step ? { hop: step.hop } : {};
      if (stopped) {
        record(timed({ id, label, status: 'skipped', error: stopped, ...hop }, from));
      } else if ('hop' in step) {
        record(timed({ id, label, status: 'skipped', ...hop }, from));
      } else if ('wait' in step) {
        await new Promise((resolve) => setTimeout(resolve, toMs(step.wait)));
        record(timed({ id, label, status: 'passed' }, from));
      } else {
        const done = timed(await this.#flowCall(step, id, options, saved, extra), from);
        record(done);
        if (step.id && done.extracted) saved[step.id] = done.extracted;
        if (done.status !== 'passed') {
          stopped = `Step ${index + 1} (${done.label}) did not pass, so this step did not run.`;
        }
      }
    }
  }

  /** One call of a flow: rendered with saved values, repeated until it matches, then checked. */
  async #flowCall(
    step: CallStep,
    id: string,
    options: TestRunOptions,
    saved: Readonly<Record<string, Record<string, unknown>>>,
    extra: CallExtra,
  ): Promise<StepRecord> {
    const request: CallRequest = {
      env: options.env,
      endpoint: step.call,
      ...(step.params ? { params: step.params } : {}),
      ...(step.query ? { query: step.query } : {}),
      ...(step.headers ? { headers: step.headers } : {}),
      ...(step.body !== undefined ? { body: step.body } : {}),
      ...(step.auth ? { auth: step.auth } : {}),
      ...(extra.timeoutMs ? { timeoutMs: extra.timeoutMs } : {}),
      ...(options.traceId ? { trace: { traceId: options.traceId } } : {}),
      steps: saved,
    };
    const { until } = step;
    const interval = until?.interval ? toMs(until.interval) : UNTIL_INTERVAL_MS;
    const deadline = Date.now() + (until?.timeout ? toMs(until.timeout) : UNTIL_TIMEOUT_MS);
    for (let attempt = 1; ; attempt++) {
      const { step: done, response } = await this.#engine.step(request, {
        id,
        ...(options.confirmed ? { confirmed: true } : {}),
      });
      const entry = resolveEndpointRef(this.#graph, step.call);
      if (entry) done.node = entry.node;
      if (!response) return done;
      const answer = {
        status: response.status,
        headers: response.headers,
        text: Buffer.from(response.body).toString('utf8'),
        durationMs: response.timings.total,
      };
      if (until) {
        done.attempts = attempt;
        const wanted = {
          ...(until.status !== undefined ? { status: until.status } : {}),
          ...(until.body ? { body: until.body } : {}),
        };
        if (!evaluateExpect(wanted, answer).every((check) => check.ok)) {
          if (Date.now() + interval > deadline) {
            done.status = 'failed';
            done.error = `It did not answer as expected within ${until.timeout ?? '15s'}, after ${attempt} ${attempt === 1 ? 'try' : 'tries'}.`;
            return done;
          }
          await new Promise((resolve) => setTimeout(resolve, interval));
          continue;
        }
      }
      if (!step.expect && done.status === 'failed' && !done.error) {
        done.error = `It answered ${response.status}.`;
      }
      if (step.expect) {
        const checks = evaluateExpect(step.expect, answer);
        done.checks = checks;
        const failed = checks.filter((check) => !check.ok);
        done.status = failed.length === 0 ? 'passed' : 'failed';
        if (failed.length > 0) {
          done.error = failed.map((c) => `${c.what}: ${c.problems.join('; ')}`).join('. ');
        }
      }
      if (step.extract && done.status === 'passed') {
        const { values, problems } = extractAll(step.extract, response);
        done.extracted = values;
        if (problems.length > 0) {
          done.status = 'failed';
          done.error = problems.join(' ');
        }
      }
      return done;
    }
  }

  /**
   * Calls an endpoint and checks the answer against `expect`. A schema is loaded only after the
   * call was allowed, so an untrusted workspace never has its files read; a schema that cannot
   * be loaded makes the step an error, since the test could not do its job.
   */
  async #call(
    ref: string,
    options: TestRunOptions,
    expect: Expect,
    extra: CallExtra,
  ): Promise<StepRecord> {
    const { step, response } = await this.#engine.step(
      {
        env: options.env,
        endpoint: ref,
        ...extra.parts,
        ...(extra.timeoutMs ? { timeoutMs: extra.timeoutMs } : {}),
        ...(options.traceId ? { trace: { traceId: options.traceId } } : {}),
      },
      { id: ref, ...(options.confirmed ? { confirmed: true } : {}) },
    );
    const entry = resolveEndpointRef(this.#graph, ref);
    if (entry) step.node = entry.node;
    if (!response) return step;

    let unusable: string | undefined;
    let schemaCheck: ((body: unknown) => string[]) | undefined;
    if (expect.schema !== undefined) {
      try {
        schemaCheck = await extra.schemas.compile(expect.schema, entry?.endpoint.response?.schema);
      } catch (error) {
        if (!(error instanceof SchemaError)) throw error;
        unusable = error.message;
        schemaCheck = () => [error.message];
      }
    }
    const checks = evaluateExpect(
      expect,
      {
        status: response.status,
        headers: response.headers,
        text: Buffer.from(response.body).toString('utf8'),
        durationMs: response.timings.total,
      },
      schemaCheck ? (_schema, body) => schemaCheck(body) : undefined,
    );
    step.checks = checks;
    const failed = checks.filter((c) => !c.ok);
    step.status = unusable ? 'error' : failed.length === 0 ? 'passed' : 'failed';
    if (failed.length > 0) {
      step.error = failed.map((c) => `${c.what}: ${c.problems.join('; ')}`).join('. ');
    }
    return step;
  }

  async #health(
    target: string | string[] | undefined,
    env: string,
    timeoutMs?: number,
  ): Promise<StepRecord[]> {
    const environment = this.#manifest.environments?.[env] ?? {};
    const ids =
      target === undefined
        ? [...this.#graph.nodes.values()]
            .filter(
              (n) =>
                defaultProbe({ kind: n.kind, tech: n.node.tech, health: n.node.health }) !==
                undefined,
            )
            .map((n) => n.id)
        : [target].flat();
    const tools = await this.#engine.probeTools(env);
    const steps: StepRecord[] = [];
    for (const id of ids) {
      const node = this.#graph.nodes.get(id);
      const label = `${node?.label ?? id} is up`;
      if (!node) {
        steps.push({
          id: `health:${id}`,
          label,
          node: id,
          status: 'error',
          error: `There is no node ${id}.`,
        });
        continue;
      }
      const probe = await probeNode(node, environment, {
        allowlist: tools.allowlist,
        resolve: tools.resolve,
        ...(timeoutMs ? { options: { timeoutMs } } : {}),
      });
      if ('skipped' in probe) {
        steps.push({
          id: `health:${id}`,
          label,
          node: id,
          status: 'skipped',
          error: probe.skipped,
        });
        continue;
      }
      const { result } = probe;
      steps.push({
        id: `health:${id}`,
        label,
        node: id,
        status: result.ok ? 'passed' : 'failed',
        probe: {
          kind: probe.kind,
          target: result.target,
          ms: result.ms,
          timings: result.timings,
          ...(result.version ? { version: result.version } : {}),
          ...(result.detail ? { detail: result.detail } : {}),
          ...(probe.note ? { note: probe.note } : {}),
        },
        ...(result.error ? { error: result.error } : {}),
      });
    }
    return steps;
  }
}

/** A share as a percentage, with a decimal only when it matters: 2%, 0.5%. */
function percent(share: number): string {
  return `${Number((share * 100).toFixed(share < 0.1 ? 1 : 0))}%`;
}
