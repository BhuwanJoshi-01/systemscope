/**
 * Writes the large performance fixture to e2e/.generated/large/systemscope.yaml.
 * JSON is valid YAML, so no YAML library is needed here.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { largeManifest } from './large-manifest.ts';

const dir = new URL('../.generated/large/', import.meta.url);
mkdirSync(dir, { recursive: true });
const manifest = largeManifest({ nodes: 500, edges: 900, groups: 12, seed: 7 });
writeFileSync(new URL('systemscope.yaml', dir), `${JSON.stringify(manifest, null, 2)}\n`);
