import { z } from 'zod';
import { LayoutSchema } from './layout.ts';
import { Manifest } from './schema/manifest.ts';

/** The id of the element that holds the map in a page written by `systemscope export static`. */
export const SNAPSHOT_ELEMENT_ID = 'systemscope-snapshot';

/** Raised only when older exported pages could not read new snapshots. */
export const SNAPSHOT_FORMAT = 1;

/** What an export leaves out unless asked to keep it, so the page can say so. */
export const SnapshotOmission = z.enum(['addresses', 'issues']);
export type SnapshotOmission = z.infer<typeof SnapshotOmission>;

/**
 * A map written by `systemscope export static`, shown with no runner behind it: the manifest as
 * loaded, includes merged, and where its parts were placed. It holds nothing about the machine
 * it was written on, no stored runs and no secret values. Pages read it as JSON, never as code.
 */
export const SnapshotSchema = z.strictObject({
  format: z.literal(SNAPSHOT_FORMAT),
  /** The files the map came from, relative to the manifest's folder, the root first. */
  files: z.array(z.string().min(1).max(500)).min(1).max(1000),
  /** The manifest's version when it was exported. */
  version: z.string().max(200),
  manifest: Manifest,
  /** Where people placed the parts, by node id. */
  layout: LayoutSchema.shape.nodes.optional(),
  /** What this export left out. */
  omitted: z.array(SnapshotOmission).max(2),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

/** How to write a snapshot. */
export interface SnapshotOptions {
  /** The files the map came from, relative to the manifest's folder, the root first. */
  files: string[];
  version: string;
  /** Hand-placed positions; those of parts the map no longer has are dropped. */
  layout?: Readonly<Record<string, { x: number; y: number }>>;
  /** Keep each environment's `urls` and `hosts`. */
  addresses?: boolean;
  /** Keep the known issues. */
  issues?: boolean;
}

/** What each environment keeps: what kind of place it is and its rules, not where it is. */
const ENVIRONMENT_KEEPS = [
  'kind',
  'label',
  'description',
  'default',
  'readOnly',
  'locked',
  'confirm',
  'limits',
  'allowLoad',
  'propagateTrace',
] as const;

/** Where an environment is: kept only when asked. */
const ENVIRONMENT_ADDRESSES = ['urls', 'hosts'] as const;

function pick<T extends object>(value: T, keys: readonly string[]): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([key, field]) => keys.includes(key) && field !== undefined),
  ) as Partial<T>;
}

/**
 * The snapshot of a loaded manifest. It keeps what draws the map, from a list rather than by
 * leaving things out, so a field added to manifests later stays out until it is chosen: the
 * parts, endpoints, arrows, frames, flows and tests, and each environment's kind and rules.
 * Never kept: the project folder, includes, variables, auth profiles, redaction, live and drift
 * settings, and each environment's connections, dotenv files, variables, auth and TLS files.
 * Environment addresses and issues are kept only when asked for.
 */
export function snapshotOf(manifest: Manifest, options: SnapshotOptions): Snapshot {
  const environmentKeeps: readonly string[] = options.addresses
    ? [...ENVIRONMENT_KEEPS, ...ENVIRONMENT_ADDRESSES]
    : ENVIRONMENT_KEEPS;
  const environments = manifest.environments
    ? Object.fromEntries(
        Object.entries(manifest.environments).map(([id, environment]) => [
          id,
          pick(environment, environmentKeeps),
        ]),
      )
    : undefined;
  const kept: Manifest = {
    version: manifest.version,
    name: manifest.name,
    ...(manifest.description !== undefined ? { description: manifest.description } : {}),
    ...(manifest.groups ? { groups: manifest.groups } : {}),
    nodes: manifest.nodes,
    ...(environments ? { environments } : {}),
    ...(manifest.flows ? { flows: manifest.flows } : {}),
    ...(manifest.tests ? { tests: manifest.tests } : {}),
    ...(options.issues && manifest.issues ? { issues: manifest.issues } : {}),
  };
  const placed = Object.entries(options.layout ?? {}).filter(
    ([id]) => Object.hasOwn(manifest.nodes, id) || Object.hasOwn(manifest.groups ?? {}, id),
  );
  const omitted: SnapshotOmission[] = [];
  if (!options.addresses) omitted.push('addresses');
  if (!options.issues) omitted.push('issues');
  return {
    format: SNAPSHOT_FORMAT,
    files: options.files,
    version: options.version,
    manifest: kept,
    ...(placed.length > 0 ? { layout: Object.fromEntries(placed) } : {}),
    omitted,
  };
}
