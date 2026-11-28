import { z } from 'zod';

/**
 * An endpoint reference: `node.endpointId` (api.auth.login) or
 * `node:METHOD /path` (api:GET /orders/{id}). Node ids never contain dots,
 * so the first dot always splits node from endpoint id.
 */
export const ENDPOINT_REF_PATTERN =
  /^[a-z][a-z0-9_-]{0,62}(?:\.[a-z][a-z0-9_.-]{0,126}|:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S*)$/;

/** An edge reference: `from->to`, plus `#name` when two edges share the pair. */
export const EDGE_REF_PATTERN =
  /^[a-z][a-z0-9_-]{0,62}\s*->\s*[a-z][a-z0-9_-]{0,62}(?:#[a-z][a-z0-9_-]{0,62})?$/;

export const EndpointRef = z
  .string()
  .regex(ENDPOINT_REF_PATTERN)
  .meta({
    id: 'EndpointRef',
    description:
      'Points at an endpoint: "node.endpointId" (api.auth.login) or "node:METHOD /path" (api:GET /orders/{id}).',
    examples: ['api.auth.login', 'api:GET /orders/{id}'],
  });

export const EdgeRef = z
  .string()
  .regex(EDGE_REF_PATTERN)
  .meta({
    id: 'EdgeRef',
    description:
      'Points at an edge: "from -> to", with "#name" when two edges join the same nodes.',
    examples: ['api -> db', 'api -> queue#events'],
  });
