import { z } from 'zod';
import { Duration, Scalar } from './primitives.ts';

/**
 * A JSON path in the small, safe subset SystemScope supports:
 * `$`, `.name`, `[0]` and `["any key"]`. No filters and no script expressions,
 * so evaluating a path can never run code.
 */
export const JSON_PATH_PATTERN =
  /^\$(?:\.[A-Za-z_$][\w$-]*|\[\d+\]|\[(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\])*$/;

export const JsonPath = z
  .string()
  .regex(JSON_PATH_PATTERN)
  .meta({
    id: 'JsonPath',
    description:
      'A path into a JSON body: "$" is the whole body, ".name" picks a field, "[0]" picks an array item, ["odd key"] picks a field with any name.',
    examples: ['$.token', '$.items[0].id', '$["content-type"]'],
  });

/** Where an extracted variable comes from: a body path, a header, a cookie or the status code. */
export const ExtractSource = z
  .string()
  .regex(/^(?:\$.*|header:[A-Za-z0-9!#$%&'*+.^_`|~-]+|cookie:[^\s;=]+|status)$/)
  .meta({
    id: 'ExtractSource',
    description:
      'Where to read a value from: a JSON path ($.token), a response header (header:location), a cookie (cookie:session) or the status code (status).',
    examples: ['$.access_token', 'header:location', 'cookie:session', 'status'],
  });

/** Variable names that `${steps.<step>.<name>}` and `${<name>}` placeholders can refer to. */
export const VariableName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .meta({ id: 'VariableName', description: 'A variable name: letters, digits and _.' });

export const Extract = z.record(VariableName, ExtractSource).meta({
  id: 'Extract',
  description: 'Values to save from the response, by variable name.',
  examples: [{ token: '$.access_token', orderId: '$.id' }],
});

const ValueType = z.enum(['string', 'number', 'boolean', 'object', 'array', 'null']);

const NumericOps = z.strictObject({
  gt: z.number().optional(),
  gte: z.number().optional(),
  lt: z.number().optional(),
  lte: z.number().optional(),
  eq: z.number().optional(),
});

export const MatcherOps = z
  .strictObject({
    eq: z.unknown().optional().meta({ description: 'Equal to this value (deep equality).' }),
    ne: z.unknown().optional().meta({ description: 'Not equal to this value.' }),
    gt: z.number().optional().meta({ description: 'Greater than.' }),
    gte: z.number().optional().meta({ description: 'Greater than or equal to.' }),
    lt: z.number().optional().meta({ description: 'Less than.' }),
    lte: z.number().optional().meta({ description: 'Less than or equal to.' }),
    in: z.array(z.unknown()).optional().meta({ description: 'One of these values.' }),
    contains: Scalar.optional().meta({
      description: 'A string that contains this text, or an array that contains this value.',
    }),
    matches: z.string().optional().meta({
      description:
        'A regular expression the text must match. Patterns with nested repetition are rejected for safety.',
    }),
    exists: z.boolean().optional().meta({ description: 'Whether the value must be present.' }),
    type: ValueType.optional().meta({ description: 'The JSON type the value must have.' }),
    length: z
      .union([z.number().int().nonnegative(), NumericOps])
      .optional()
      .meta({ description: 'Exact length, or a comparison such as { gte: 1 }.' }),
    empty: z
      .boolean()
      .optional()
      .meta({ description: 'Whether the string, array or object is empty.' }),
  })
  .meta({ id: 'MatcherOps', description: 'One or more checks a value must pass.' });

export const Matcher = z.union([Scalar, MatcherOps]).meta({
  id: 'Matcher',
  description: 'A plain value (it must be equal), or an object of checks such as { gt: 0 }.',
  examples: [200, 'paid', { gt: 0 }, { type: 'string', matches: '^ord_' }],
});

export const StatusMatcher = z
  .union([
    z.number().int().min(100).max(599),
    z.array(z.number().int().min(100).max(599)).min(1),
    z.string().regex(/^[1-5]xx$/),
  ])
  .meta({
    id: 'StatusMatcher',
    description: 'An exact status (201), a list ([200, 201]) or a class ("2xx").',
  });

export type StatusMatcher = z.infer<typeof StatusMatcher>;

/** True when a status code matches 201, [200, 201] or "2xx". */
export function statusMatches(matcher: StatusMatcher, status: number): boolean {
  if (typeof matcher === 'number') return status === matcher;
  if (Array.isArray(matcher)) return matcher.includes(status);
  return Math.floor(status / 100) === Number(matcher[0]);
}

export const LatencyMatcher = z
  .strictObject({
    lt: Duration.optional(),
    lte: Duration.optional(),
    gt: Duration.optional(),
    gte: Duration.optional(),
  })
  .meta({ id: 'LatencyMatcher', description: 'Limits on how long the call takes.' });

export const SchemaRef = z.union([z.string().min(1), z.record(z.string(), z.unknown())]).meta({
  id: 'SchemaRef',
  description:
    'A JSON Schema the body must match: inline, "openapi:<file>#/<pointer>", or "endpoint" to use the endpoint\'s declared response schema.',
});

export const Expect = z
  .strictObject({
    status: StatusMatcher.optional(),
    headers: z
      .record(z.string(), Matcher)
      .optional()
      .meta({ description: 'Checks on response headers (names are case-insensitive).' }),
    body: z
      .record(JsonPath, Matcher)
      .optional()
      .meta({ description: 'Checks on the JSON body, by path.' }),
    latency: LatencyMatcher.optional(),
    schema: SchemaRef.optional(),
  })
  .meta({ id: 'Expect', description: 'What a successful response looks like.' });

export const Until = z
  .strictObject({
    status: StatusMatcher.optional(),
    body: z.record(JsonPath, Matcher).optional(),
    timeout: Duration.optional().meta({ description: 'Give up after this long (default 15s).' }),
    interval: Duration.optional().meta({ description: 'Time between attempts (default 500ms).' }),
  })
  .meta({
    id: 'Until',
    description:
      'Repeat the call until the response matches, for results that appear later (for example a queued job finishing).',
  });

export type Matcher = z.infer<typeof Matcher>;
export type MatcherOps = z.infer<typeof MatcherOps>;
export type Expect = z.infer<typeof Expect>;
export type Until = z.infer<typeof Until>;
export type Extract = z.infer<typeof Extract>;
