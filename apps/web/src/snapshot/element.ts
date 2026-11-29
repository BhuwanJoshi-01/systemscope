import { SNAPSHOT_ELEMENT_ID } from '@systemscope/spec';

export { SNAPSHOT_ELEMENT_ID };

/** True when the page was written by `systemscope export static`: it holds its own map. */
export function holdsSnapshot(doc: Pick<Document, 'getElementById'> | undefined): boolean {
  return doc?.getElementById(SNAPSHOT_ELEMENT_ID) != null;
}
