import {
  defaultProbe,
  type Expect,
  evaluateExpect,
  type Graph,
  type Manifest,
  type RunRecord,
  type RunStatus,
  type StepRecord,
  toMs,
} from '@systemscope/spec';
import { probeNode } from '../probes/node.ts';
import { ulid } from '../runs/ulid.ts';
import type { CallEngine } from './call-engine.ts';

type TestSpec = NonNullable<Manifest['tests']>[string];

export interface TestRunOptions {
  env: string;
  /** The person agreed to calls that change data for this whole run. */
  confirmed?: boolean;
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

/**
 * Runs the manifest's tests: health checks every node that has a probe, smoke calls endpoints
 * and checks what they answer. Each test becomes one run whose steps say what passed.
 */
export class TestRunner {
  readonly #engine: CallEngine;
  readonly #manifest: Manifest;
  readonly #graph: Graph;

  constructor(engine: CallEngine, manifest: Manifest, graph: Graph) {
    this.#engine = engine;
    this.#manifest = manifest;
    this.#graph = graph;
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

  async run(id: string, options: TestRunOptions): Promise<RunRecord> {
    const test = this.#manifest.tests?.[id];
    const started = Date.now();
    const run: RunRecord = {
      id: ulid(),
      kind: 'test',
      status: 'running',
      env: options.env,
      label: test?.label ?? id,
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
    if (test.skip)
      return finish('skipped', typeof test.skip === 'string' ? test.skip : 'Marked skip.');
    if (test.env && !test.env.includes(options.env)) {
      return finish('skipped', `Runs only in ${test.env.join(', ')}.`);
    }
    this.#engine.startRun(run);
    const timeoutMs = test.timeout ? toMs(test.timeout) : undefined;
    const retries = test.retries ?? 0;

    switch (test.type) {
      case 'health':
        for (const step of await this.#health(test.target, options.env, timeoutMs))
          run.steps.push(step);
        break;
      case 'smoke': {
        const nodes = test.target === undefined ? undefined : [test.target].flat();
        const calls = test.calls ?? smokeCalls(this.#graph, nodes);
        for (const ref of calls) {
          run.steps.push(
            await this.#retry(retries, () =>
              this.#call(ref, options, test.expect ?? { status: '2xx' }, timeoutMs),
            ),
          );
        }
        break;
      }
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

  async #retry(retries: number, attempt: () => Promise<StepRecord>): Promise<StepRecord> {
    let step = await attempt();
    for (let i = 0; i < retries && step.status !== 'passed' && step.status !== 'blocked'; i++) {
      step = await attempt();
    }
    return step;
  }

  async #call(
    ref: string,
    options: TestRunOptions,
    expect: Expect,
    timeoutMs?: number,
  ): Promise<StepRecord> {
    const { step, response } = await this.#engine.step(
      { env: options.env, endpoint: ref, ...(timeoutMs ? { timeoutMs } : {}) },
      { id: ref, ...(options.confirmed ? { confirmed: true } : {}) },
    );
    const node = this.#graph.endpoints.get(ref)?.node;
    if (node) step.node = node;
    if (!response) return step;
    const checks = evaluateExpect(expect, {
      status: response.status,
      headers: response.headers,
      text: Buffer.from(response.body).toString('utf8'),
      durationMs: response.timings.total,
    });
    step.checks = checks;
    const failed = checks.filter((c) => !c.ok);
    step.status = failed.length === 0 ? 'passed' : 'failed';
    if (failed.length > 0)
      step.error = failed.map((c) => `${c.what}: ${c.problems.join('; ')}`).join('. ');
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
