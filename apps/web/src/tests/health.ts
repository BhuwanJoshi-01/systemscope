import type { StepRecord } from '@systemscope/spec';

/** How a part of the system did in the latest tests that checked it. */
export type Health = 'ok' | 'failing' | 'blocked';

/** The latest result of one check that touched a node. */
export interface NodeCheck {
  status: StepRecord['status'];
  /** What was checked: "api is up", "GET /products". */
  label: string;
  /** The test it belongs to. */
  test: string;
  /** Why it did not pass, or what it answered. */
  detail?: string;
}

/** The latest checks, per environment, then node, then check (test and step). */
export type HealthBoard = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, NodeCheck>>>>>
>;

const FAILED = new Set<StepRecord['status']>(['failed', 'error']);

/** A part's health from its checks: a failure beats a block beats a pass; skips say nothing. */
export function healthOf(
  checks: Readonly<Record<string, NodeCheck>> | undefined,
): Health | undefined {
  const all = Object.values(checks ?? {});
  if (all.some((c) => FAILED.has(c.status))) return 'failing';
  if (all.some((c) => c.status === 'blocked')) return 'blocked';
  if (all.some((c) => c.status === 'passed')) return 'ok';
  return undefined;
}

/** What a step says about how it went, in a few words. */
function detailOf(step: StepRecord): string | undefined {
  if (step.status !== 'passed') return step.error;
  if (step.probe?.detail) return step.probe.detail;
  if (step.response) return `${step.response.status}`;
  return undefined;
}

/**
 * The board with one finished step added, when the step is about a node. A load test is not:
 * how a part holds up under heavy load is a different question from whether it is healthy, and a
 * load that failed its limits must not paint a part red, nor one that passed paint it green.
 */
export function recordStep(
  board: HealthBoard,
  env: string,
  test: string,
  step: StepRecord,
): HealthBoard {
  if (!step.node || step.load || step.status === 'running' || step.status === 'queued') {
    return board;
  }
  const detail = detailOf(step);
  const check: NodeCheck = {
    status: step.status,
    label: step.label,
    test,
    ...(detail ? { detail } : {}),
  };
  const nodes = board[env] ?? {};
  return {
    ...board,
    [env]: { ...nodes, [step.node]: { ...nodes[step.node], [`${test}:${step.id}`]: check } },
  };
}

const ORDER: Record<string, number> = { failed: 0, error: 0, blocked: 1, passed: 2, skipped: 3 };

/** One line per check for a tooltip, problems first: "GET /broken: status: expected 2xx, got 500". */
export function describeChecks(checks: Readonly<Record<string, NodeCheck>> | undefined): string {
  return Object.values(checks ?? {})
    .filter((c) => c.status !== 'skipped')
    .sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9))
    .map((c) => (c.detail ? `${c.label}: ${c.detail}` : c.label))
    .join('\n');
}

export const HEALTH_LABEL: Record<Health, string> = {
  ok: 'Healthy',
  failing: 'Failing',
  blocked: 'Blocked',
};
