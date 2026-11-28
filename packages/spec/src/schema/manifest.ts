import { z } from 'zod';
import { AuthProfile } from './auth.ts';
import { Environment } from './environment.ts';
import { VariableName } from './expect.ts';
import { Flow } from './flow.ts';
import { Group } from './group.ts';
import { Issue } from './issue.ts';
import { Node } from './node.ts';
import { Id, Scalar } from './primitives.ts';
import { Test } from './test.ts';

const sections = {
  $schema: z.string().optional().meta({ description: "Optional URL of this file's JSON Schema." }),
  version: z.literal(1).meta({ description: 'The manifest format version. Always 1 for now.' }),
  name: z.string().min(1).meta({ description: 'The name of the system this manifest describes.' }),
  description: z.string().optional(),
  project: z
    .strictObject({
      root: z.string().optional().meta({
        description:
          "Folder of the code this manifest describes, relative to the manifest. Defaults to the manifest's folder.",
      }),
      repo: z.string().optional().meta({ description: 'URL of the repository, for links.' }),
    })
    .optional(),
  include: z
    .array(z.string().min(1))
    .optional()
    .meta({
      description:
        'More manifest files (or globs) to merge in, relative to this file. Each node, flow or test may be defined in only one file.',
      examples: [['services/*.systemscope.yaml']],
    }),
  vars: z.record(VariableName, Scalar).optional().meta({
    description:
      'Plain values usable as ${vars.name} in every environment. Never put secrets here.',
  }),
  groups: z.record(Id, Group).optional().meta({ description: 'Frames on the map, by id.' }),
  nodes: z.record(Id, Node).meta({ description: 'Every part of the system, by id.' }),
  environments: z
    .record(Id, Environment)
    .optional()
    .meta({ description: 'Where the system runs, by id.' }),
  auth: z.record(Id, AuthProfile).optional().meta({ description: 'Auth profiles, by id.' }),
  flows: z.record(Id, Flow).optional().meta({ description: 'Journeys through the system, by id.' }),
  tests: z.record(Id, Test).optional().meta({ description: 'Checks to run, by id.' }),
  issues: z
    .record(Id, Issue)
    .optional()
    .meta({ description: 'Known risks pinned to nodes, by id.' }),
  drift: z
    .strictObject({
      ignore: z
        .array(z.string().min(1))
        .optional()
        .meta({ description: 'Glob patterns of drift fingerprints or code paths to ignore.' }),
      baseline: z
        .string()
        .optional()
        .meta({ description: 'A baseline file: known drift that should not fail CI.' }),
    })
    .optional()
    .meta({ description: 'Settings for `systemscope check`.' }),
  redact: z
    .strictObject({
      keys: z.array(z.string().min(1)).meta({
        description:
          'Extra header or JSON field names whose values are hidden in results, besides the built-in ones.',
      }),
    })
    .optional(),
  live: z
    .strictObject({
      attributes: z
        .array(z.string().min(1))
        .optional()
        .meta({ description: 'Extra OpenTelemetry span attributes to keep.' }),
      persist: z
        .boolean()
        .optional()
        .meta({ description: 'Save live spans to disk (default: memory only).' }),
    })
    .optional()
    .meta({ description: 'Settings for OpenTelemetry live mode.' }),
};

export const Manifest = z.strictObject(sections).meta({
  id: 'Manifest',
  title: 'SystemScope manifest',
  description:
    'Describes a software system for SystemScope: its parts, how they connect, where they run and how to test them.',
});

/** An included file: the same sections, all optional. */
export const ManifestFragment = z
  .strictObject({
    ...sections,
    version: sections.version.optional(),
    name: sections.name.optional(),
    nodes: sections.nodes.optional(),
  })
  .meta({
    id: 'ManifestFragment',
    title: 'SystemScope manifest fragment',
    description:
      'A file merged into a SystemScope manifest through include. Every section is optional.',
  });

export type Manifest = z.infer<typeof Manifest>;
export type ManifestFragment = z.infer<typeof ManifestFragment>;
