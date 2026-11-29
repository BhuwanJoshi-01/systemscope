import {
  type CallStep,
  defaultBudget,
  defaultProbe,
  type Expect,
  evaluateExpect,
  formatMs,
  type Graph,
  type Manifest,
  type RunRecord,
  type RunStatus,
  resolveEndpointRef,
  type StepRecord,
  type StoredLatency,
  summarize,
  toMs,
  toShare,
  verdict,
} from '@systemscope/spec';
import { probeNode } from '../probes/node.ts';
import { ulid } from '../runs/ulid.ts';
import type { CallEngine, CallRequest } from './call-engine.ts';
import { extractAll } from './extract.ts';
import { SchemaChecker, type SchemaContext, SchemaError } from './schema.ts';

type TestSpec = NonNullable<Manifest['tests']>[string];

export interface TestRunOptions {
  env: string;
  /** The person agreed to calls that change data for this whole run. */
  confirmed?: boolean;
  /** A flow run started by itself rather than as a test. */
  kind?: 'test' | 'flow';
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

  /** The manifest's tests that match the filter, in manifest order. */
  select(filter: TestFilter = {}): [string, TestSpec][] {
    return Object.entries(this.#manifest.tests ?? {}).filter(
      ([id, test]) =>
        (!filter.ids || filter.ids.includes(id)) &&
        (!filter.types || filter.types.includes(test.type)) &&
        (!filter.tags || (test.tags ?? []).some((tag) => filter.tags?.includes(tag))),
    );
  }

  /**
   * What "Run smoke" runs: the tests tagged smoke, or, when none are, a health check of every
   * node and a smoke test of every GET that needs no parameters, so it works with no tests set up.
   */
  smokeSuite(): [string, TestSpec][] {
    const tagged = this.select({ tags: ['smoke'] });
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
        return (this.#manifest.flows?.[test.flow]?.steps ?? []).flatMap((step) =>
          'call' in step ? [step.call] : [],
        );
      default:
        return [];
    }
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
    const run: RunRecord = {
      id: ulid(),
      kind: options.kind ?? 'test',
      status: 'running',
      env: options.env,
      label: test?.label ?? id,
      // A flow run by itself is not one of the manifest's tests.
      ...(options.kind === 'flow' ? {} : { test: id }),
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
      default:
        return finish(
          'skipped',
          `${test.type[0]?.toUpperCase()}${test.type.slice(1)} tests are not available yet.`,
        );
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
    const calls = summary.count + errors;
    const rate = calls ? errors / calls : 0;
    if (budget?.errorRate !== undefined) {
      const limit = toShare(budget.errorRate);
      limits.errorRate = limit;
      verdicts.errorRate = rate <= limit ? 'ok' : 'over';
      if (rate > limit) {
        problems.push(
          `${errors} of ${calls} calls failed (${percent(rate)}); the limit is ${percent(limit)}.`,
        );
      }
    } else if (errors > 0) {
      problems.push(`${errors} of ${calls} calls failed: ${firstError}`);
    }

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
      steps: saved,
    };
    const { until } = step;
    const interval = until?.interval ? toMs(until.interval) : 500;
    const deadline = Date.now() + (until?.timeout ? toMs(until.timeout) : 15_000);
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
