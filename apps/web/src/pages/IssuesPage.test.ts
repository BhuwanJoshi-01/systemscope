import type { Issue } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { groupIssues } from './IssuesPage.tsx';

const issues: Record<string, Issue> = {
  a: { title: 'Slow search', severity: 'low', nodes: ['api'] },
  b: { title: 'No backups', severity: 'critical', nodes: ['db'] },
  c: { title: 'Old TLS', severity: 'high', status: 'resolved', nodes: ['api'] },
  d: { title: 'Another low one', severity: 'low', nodes: ['web'] },
};

describe('groupIssues', () => {
  it('groups open issues by severity, worst first, alphabetically inside', () => {
    expect(
      groupIssues(issues, 'open').map((g) => [g.severity, g.issues.map(([id]) => id)]),
    ).toEqual([
      ['critical', ['b']],
      ['low', ['d', 'a']],
    ]);
  });

  it('includes resolved issues when asked', () => {
    expect(groupIssues(issues, 'all').map((g) => g.severity)).toEqual(['critical', 'high', 'low']);
  });
});
