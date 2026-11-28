import { z } from 'zod';

/** Pattern for ids of nodes, groups, environments, flows, tests and more. */
export const ID_PATTERN = /^[a-z][a-z0-9_-]{0,62}$/;

/** Endpoint ids may also contain dots, so related endpoints can share a prefix (auth.login). */
export const ENDPOINT_ID_PATTERN = /^[a-z][a-z0-9_.-]{0,126}$/;

/** A duration such as 250ms, 1.5s, 2m or 1h. */
export const DURATION_PATTERN = /^\d+(?:\.\d+)?(?:ms|s|m|h)$/;

/** A percentage such as 1% or 0.5%. */
export const PERCENT_PATTERN = /^\d+(?:\.\d+)?%$/;

export const Id = z
  .string()
  .regex(ID_PATTERN)
  .meta({
    id: 'Id',
    description:
      'A short id: lowercase letters, digits, "-" and "_", starting with a letter (at most 63 characters).',
    examples: ['api', 'orders-db', 'payment_worker'],
  });

export const EndpointId = z
  .string()
  .regex(ENDPOINT_ID_PATTERN)
  .meta({
    id: 'EndpointId',
    description:
      'An endpoint id. Like other ids, but dots are allowed so related endpoints can share a prefix.',
    examples: ['auth.login', 'orders.get', 'health'],
  });

export const Duration = z
  .union([z.number().nonnegative(), z.string().regex(DURATION_PATTERN)])
  .meta({
    id: 'Duration',
    description:
      'A duration: a number of milliseconds, or a string with a unit (ms, s, m or h) such as "250ms" or "2s".',
    examples: ['250ms', '2s', 1500],
  });

export const Percent = z.union([z.number().min(0).max(1), z.string().regex(PERCENT_PATTERN)]).meta({
  id: 'Percent',
  description: 'A share between 0 and 1, or a percentage string such as "1%".',
  examples: ['1%', 0.01],
});

export const Confidence = z.enum(['confirmed', 'inferred']).meta({
  id: 'Confidence',
  description:
    '"confirmed" when the fact was read from code, config or a spec; "inferred" when it is a reasoned guess that a person should check.',
});

export const Evidence = z
  .string()
  .min(1)
  .meta({
    id: 'Evidence',
    description:
      'Where a fact comes from: a file path with an optional line or line range (src/app.ts:42-50), a URL, or scan:<detector>.',
    examples: ['api/src/routes/auth.ts:42', 'docker-compose.yml:12-20', 'scan:express'],
  });

export const Budget = z
  .strictObject({
    p50: Duration.optional().meta({ description: 'Expected median latency.' }),
    p95: Duration.optional().meta({ description: 'Expected 95th percentile latency.' }),
    p99: Duration.optional().meta({ description: 'Expected 99th percentile latency.' }),
    errorRate: Percent.optional().meta({
      description: 'Highest acceptable share of failed calls.',
    }),
    total: Duration.optional().meta({ description: 'Expected total time, for flows.' }),
  })
  .meta({
    id: 'Budget',
    description:
      'What "fast enough" means. Results within the budget are ok, up to 1.25 times the budget are a warning, and above that are over budget.',
  });

export const Limits = z
  .strictObject({
    requests: z.number().int().positive().meta({ description: 'Requests allowed per window.' }),
    window: Duration.meta({ description: 'Length of the window, for example "60s".' }),
  })
  .meta({
    id: 'Limits',
    description:
      'A rate limit enforced by the service, for example 20 requests per 60s. Load tests warn before exceeding it.',
  });

export const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]).meta({
  id: 'Scalar',
  description: 'A plain value: text, a number, true/false or null.',
});

export const Tags = z.array(z.string().min(1)).meta({
  description: 'Free-form labels used for filtering and for selecting tests.',
});

export type Id = z.infer<typeof Id>;
export type Duration = z.infer<typeof Duration>;
export type Percent = z.infer<typeof Percent>;
export type Confidence = z.infer<typeof Confidence>;
export type Budget = z.infer<typeof Budget>;
export type Limits = z.infer<typeof Limits>;
export type Scalar = z.infer<typeof Scalar>;
