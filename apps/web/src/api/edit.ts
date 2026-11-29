import type {
  Diagnostic,
  EditConflict,
  EditPreview,
  EditRequest,
  EditSaved,
  ManifestPath,
} from '@systemscope/spec';
import { type JsonAnswer, sendJson } from './client.ts';

/** What the runner says when it will not preview or save edits. */
export interface EditFailure extends Partial<EditConflict> {
  error: string;
  /** Errors the edits would leave in the manifest. */
  problems?: Diagnostic[];
  /** The edit that does not fit. */
  path?: ManifestPath;
}

/** What saving would change, file by file. Nothing is written. */
export function previewEdits(request: EditRequest): Promise<JsonAnswer<EditPreview | EditFailure>> {
  return sendJson('POST', '/api/manifest/preview', request);
}

/** Writes the edits into the manifest's files. */
export function saveEdits(request: EditRequest): Promise<JsonAnswer<EditSaved | EditFailure>> {
  return sendJson('PUT', '/api/manifest', request);
}
