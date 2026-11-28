import { z } from 'zod';
import { Evidence, Id } from './primitives.ts';

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

export const Severity = z.enum(SEVERITIES).meta({ id: 'Severity' });

export const IssueStatus = z.enum(['open', 'mitigated', 'resolved']).meta({ id: 'IssueStatus' });

export const Issue = z
  .strictObject({
    title: z.string().min(1).meta({ description: 'One line naming the risk or problem.' }),
    severity: Severity,
    status: IssueStatus.optional().meta({ description: 'Defaults to open.' }),
    kind: z.string().optional().meta({
      description: 'A category such as security, performance, reliability or cost.',
    }),
    summary: z.string().optional().meta({ description: 'What is wrong and why it matters.' }),
    evidence: Evidence.optional(),
    next: z.string().optional().meta({ description: 'The next step to fix or reduce it.' }),
    nodes: z.array(Id).min(1).meta({ description: 'Nodes this issue is pinned to on the map.' }),
    endpoints: z
      .array(z.string().min(1))
      .optional()
      .meta({ description: 'Endpoints it affects, as endpoint references (api.orders.get).' }),
    verified: z.string().optional().meta({ description: 'When it was last checked, as a date.' }),
  })
  .meta({
    id: 'Issue',
    description: 'A known risk or problem, pinned to the nodes it affects so it shows on the map.',
  });

export type Severity = z.infer<typeof Severity>;
export type Issue = z.infer<typeof Issue>;

/** Sort helper: critical first. */
export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}
