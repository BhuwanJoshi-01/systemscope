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
