import { z } from 'zod';
import { Id } from './primitives.ts';

export const GROUP_COLORS = [
  'blue',
  'green',
  'amber',
  'red',
  'purple',
  'cyan',
  'pink',
  'gray',
] as const;

export const Group = z
  .strictObject({
    label: z.string().min(1).meta({ description: 'Title shown on the frame.' }),
    description: z.string().optional(),
    parent: Id.optional().meta({ description: 'A group this one is nested inside.' }),
    color: z.enum(GROUP_COLORS).optional().meta({ description: 'Tint of the frame.' }),
  })
  .meta({
    id: 'Group',
    description:
      'A frame drawn around related nodes, for example "Clients", "Core services" or "Data".',
  });

export type Group = z.infer<typeof Group>;
