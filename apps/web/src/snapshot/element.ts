/** The id of the element in which `systemscope export static` puts the map: JSON, never code. */
export const SNAPSHOT_ELEMENT_ID = 'systemscope-snapshot';

/** True when the page was written by `systemscope export static`: it holds its own map. */
export function holdsSnapshot(doc: Pick<Document, 'getElementById'> | undefined): boolean {
  return doc?.getElementById(SNAPSHOT_ELEMENT_ID) != null;
}
