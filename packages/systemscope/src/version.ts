import { readFileSync } from 'node:fs';

/**
 * The package version, read from package.json. Both the source file
 * (src/version.ts) and the bundled file (dist/*.js) sit one folder below
 * package.json, so the same relative URL works in development and when
 * installed.
 */
export const VERSION: string = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
