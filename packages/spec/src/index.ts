/**
 * @systemscope/spec
 *
 * Everything that describes a SystemScope manifest and works in any JavaScript
 * runtime: the browser UI and the Node runner both import from here. Code in
 * this package must never import Node built-ins.
 */

export * from './api.ts';
export * from './assert.ts';
export * from './catalog.ts';
export * from './diagnostics.ts';
export * from './drift.ts';
export * from './edit.ts';
export * from './graph.ts';
export * from './json-pointer.ts';
export * from './json-schema.ts';
export * from './jsonpath.ts';
export * from './layout.ts';
export * from './load.ts';
export * from './mermaid.ts';
export * from './refs.ts';
export * from './route-match.ts';
export * from './routes.ts';
export * from './scan.ts';
export * from './schema/index.ts';
export * from './schema-diagnostics.ts';
export * from './schema-docs.ts';
export * from './snapshot.ts';
export * from './stats.ts';
export * from './template.ts';
export * from './units.ts';
export * from './validate.ts';
export * from './validate-flows.ts';
export * from './validate-placeholders.ts';

import { registerRules } from './validate.ts';
import { FLOW_RULES } from './validate-flows.ts';
import { PLACEHOLDER_RULES } from './validate-placeholders.ts';

registerRules([...FLOW_RULES, ...PLACEHOLDER_RULES]);

/** The manifest format version this package understands. */
export const MANIFEST_VERSION = 1 as const;

/** The default file name of a SystemScope manifest. */
export const MANIFEST_FILE = 'systemscope.yaml' as const;
