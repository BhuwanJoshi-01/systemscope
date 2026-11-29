import { z } from 'zod';

const Coordinate = z.number().finite().min(-1_000_000).max(1_000_000);

/**
 * `systemscope.layout.json`, and the body of `PUT /api/layout`: where people placed the parts of
 * the map, by node id. A part in a frame is placed relative to its frame, others on the canvas.
 */
export const LayoutSchema = z.strictObject({
  version: z.literal(1).optional(),
  nodes: z
    .record(
      z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
      z.strictObject({ x: Coordinate, y: Coordinate }),
    )
    .refine((nodes) => Object.keys(nodes).length <= 5000, 'At most 5000 positions.'),
});

/** Placed positions by node id. */
export type MapPositions = Record<string, { x: number; y: number }>;
