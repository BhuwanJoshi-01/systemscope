import { describe, expect, it } from 'vitest';
import { Group } from '../src/schema/group.ts';
import { Issue, severityRank } from '../src/schema/issue.ts';

describe('Group', () => {
  it('accepts a nested, coloured group', () => {
    expect(Group.safeParse({ label: 'Data', parent: 'backend', color: 'cyan' }).success).toBe(true);
  });
  it('needs a label and a known colour', () => {
    expect(Group.safeParse({}).success).toBe(false);
    expect(Group.safeParse({ label: 'Data', color: '#00ffff' }).success).toBe(false);
  });
});

describe('Issue', () => {
  it('accepts an issue pinned to nodes', () => {
    const result = Issue.safeParse({
      title: 'No rate limit on login',
      severity: 'high',
      kind: 'security',
      summary: 'Unlimited password guesses are possible.',
      evidence: 'src/routes/auth.ts:12',
      next: 'Add a per-IP limiter.',
      nodes: ['api'],
      endpoints: ['api.auth.login'],
      verified: '2026-11-28',
    });
    expect(result.success).toBe(true);
  });
  it('must be pinned to at least one node', () => {
    expect(Issue.safeParse({ title: 'x', severity: 'low', nodes: [] }).success).toBe(false);
  });
  it('sorts critical first', () => {
    const sorted = (['low', 'critical', 'medium', 'high'] as const)
      .slice()
      .sort((a, b) => severityRank(a) - severityRank(b));
    expect(sorted).toEqual(['critical', 'high', 'medium', 'low']);
  });
});
