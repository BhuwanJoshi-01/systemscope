import { z } from 'zod';
import { SchemaRef } from './expect.ts';
import { Budget, Confidence, Evidence, Id, Limits, Scalar, Tags } from './primitives.ts';

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

export const HttpMethod = z.enum(HTTP_METHODS).meta({
  id: 'HttpMethod',
  description: 'An HTTP method, in capitals.',
});

export const EndpointResponse = z
  .strictObject({
    status: z
      .number()
      .int()
      .min(100)
      .max(599)
      .optional()
      .meta({ description: 'The usual success status, for example 200 or 201.' }),
    contentType: z.string().optional().meta({ description: 'For example application/json.' }),
    schema: SchemaRef.optional(),
    example: z.unknown().optional().meta({ description: 'An example response body.' }),
  })
  .meta({ id: 'EndpointResponse', description: 'What a successful response looks like.' });

export const Endpoint = z
  .strictObject({
    method: HttpMethod.optional(),
    path: z
      .string()
      .regex(/^\/\S*$/)
      .optional()
      .meta({
        description: 'The URL path, with parameters in braces: /orders/{id}.',
        examples: ['/auth/login', '/orders/{id}'],
      }),
    operation: z
      .string()
      .min(1)
      .optional()
      .meta({ description: 'For GraphQL: the operation name, instead of method and path.' }),
    channel: z.string().min(1).optional().meta({
      description: 'For WebSocket or SSE: the channel or path, instead of method and path.',
    }),
    summary: z.string().optional().meta({ description: 'One line about what the endpoint does.' }),
    description: z.string().optional(),
    auth: Id.optional().meta({
      description: 'The auth profile this endpoint needs, or "none" for public endpoints.',
    }),
    safe: z.boolean().optional().meta({
      description:
        'Mark a POST/PUT/PATCH/DELETE endpoint as safe to call repeatedly (for example a login). Safe endpoints may run in read-only environments without confirmation.',
    }),
    mutating: z.boolean().optional().meta({
      description:
        'Mark an endpoint as changing data even though its method looks harmless (for example a GET that sends an email).',
    }),
    touches: z.array(Id).optional().meta({
      description:
        'Downstream nodes this endpoint uses, such as the database and cache. Shown as dim "expected" hops when it runs.',
    }),
    limits: Limits.optional(),
    budget: Budget.optional(),
    params: z
      .record(z.string(), Scalar)
      .optional()
      .meta({ description: 'Example values for path parameters.' }),
    query: z
      .record(z.string(), z.union([Scalar, z.array(Scalar)]))
      .optional()
      .meta({ description: 'Example query parameters.' }),
    headers: z
      .record(z.string(), z.string())
      .optional()
      .meta({ description: 'Example request headers.' }),
    body: z.unknown().optional().meta({ description: 'An example request body.' }),
    response: EndpointResponse.optional(),
    handler: Evidence.optional().meta({
      description: 'Where the handler code lives, as file:line.',
    }),
    deprecated: z.boolean().optional(),
    tags: Tags.optional(),
    evidence: Evidence.optional(),
    confidence: Confidence.optional(),
  })
  .refine(
    (e) =>
      [
        e.method !== undefined || e.path !== undefined,
        e.operation !== undefined,
        e.channel !== undefined,
      ].filter(Boolean).length === 1 &&
      (e.operation !== undefined ||
        e.channel !== undefined ||
        (e.method !== undefined && e.path !== undefined)),
    {
      message:
        'An endpoint needs "method" and "path" (HTTP), or "operation" (GraphQL), or "channel" (WebSocket/SSE), and only one of them.',
    },
  )
  .meta({
    id: 'Endpoint',
    description:
      'Something a node answers: an HTTP route, a GraphQL operation or a WebSocket/SSE channel.',
  });

export type HttpMethod = z.infer<typeof HttpMethod>;
export type Endpoint = z.infer<typeof Endpoint>;

/** True when calling the endpoint can change data, unless it is explicitly marked safe. */
export function isMutating(endpoint: Pick<Endpoint, 'method' | 'safe' | 'mutating' | 'operation'>) {
  if (endpoint.mutating) return true;
  if (endpoint.safe) return false;
  if (endpoint.method) return !['GET', 'HEAD', 'OPTIONS'].includes(endpoint.method);
  return false;
}
