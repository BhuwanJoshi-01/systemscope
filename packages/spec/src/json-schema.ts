import { z } from 'zod';
import { Manifest, ManifestFragment } from './schema/manifest.ts';

/** Where the published schema lives, so editors can fetch it from the YAML modeline. */
export const SCHEMA_URL =
  'https://cdn.jsdelivr.net/gh/BhuwanJoshi-01/systemscope@main/schema/systemscope.schema.json';

export const FRAGMENT_SCHEMA_URL =
  'https://cdn.jsdelivr.net/gh/BhuwanJoshi-01/systemscope@main/schema/systemscope.fragment.schema.json';

function toJsonSchema(schema: z.ZodType, id: string): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12' }) as Record<
    string,
    unknown
  >;
  // Put $schema and $id first so the file reads well.
  const { $schema, ...rest } = json;
  return { $schema, $id: id, ...rest };
}

/** JSON Schema of a full manifest, for editors and other tools. */
export function manifestJsonSchema(): Record<string, unknown> {
  return toJsonSchema(Manifest, SCHEMA_URL);
}

/** JSON Schema of an included manifest fragment. */
export function fragmentJsonSchema(): Record<string, unknown> {
  return toJsonSchema(ManifestFragment, FRAGMENT_SCHEMA_URL);
}
