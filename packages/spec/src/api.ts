/**
 * The contract between the runner and the web UI: response bodies of the REST
 * API and the payloads of live events. Both sides import these types, so a
 * change on one side is a type error on the other.
 */

import type { Diagnostic } from './diagnostics.ts';
import type { Manifest } from './schema/manifest.ts';

/** GET /api/health */
export interface HealthResponse {
  ok: true;
  name: 'systemscope';
  version: string;
  manifest: string;
}

/** GET /api/workspace */
export interface WorkspacePayload {
  path: string;
  projectRoot: string;
  /** Files relative to the manifest folder, the root first. */
  files: string[];
  version: string;
  /** The newest manifest that had no errors; kept while the file on disk is broken. */
  manifest?: Manifest;
  /** True when the file on disk has errors and `manifest` is the last good one. */
  stale: boolean;
  diagnostics: Diagnostic[];
}

/** Error responses from any endpoint. */
export interface ErrorResponse {
  error: string;
}

/** `hello`: sent once when the event stream opens. */
export interface HelloEvent {
  version: string;
  lastEventId: number;
  manifest: string;
}

/** `workspace.changed`: a manifest file changed on disk or was saved. */
export interface WorkspaceChangedEvent {
  version: string;
  ok: boolean;
  errors: number;
  warnings: number;
  origin: 'initial' | 'external' | 'save';
}

/** Every live event type and its payload. */
export interface RunnerEventMap {
  hello: HelloEvent;
  'workspace.changed': WorkspaceChangedEvent;
  ping: '';
}

export type RunnerEventType = keyof RunnerEventMap;
