import { existsSync } from 'node:fs';
import { defineConfig } from 'tsdown';

/** The built web UI, from `pnpm --filter @systemscope/web build`. */
const WEB = '../../apps/web/dist';

/**
 * The published package: the CLI, its programmatic entry and the load worker, bundled with the
 * spec package, plus everything the CLI looks for next to itself (see resolveUiDir,
 * resolveDemoManifest and resolveSkillDir).
 */
export default defineConfig({
  entry: {
    bin: 'src/bin.ts',
    index: 'src/index.ts',
    // startLoad() starts it from the file next to its own: dist/load-worker.js.
    'load-worker': 'src/load/load-worker.ts',
    // And scanInWorker() starts dist/scan-worker.js the same way.
    'scan-worker': 'src/scan/scan-worker.ts',
  },
  platform: 'node',
  format: 'esm',
  // package.json says "type": "module", so .js files are modules: bin, exports and the worker
  // all name .js files.
  fixedExtension: false,
  clean: true,
  deps: {
    // Nothing from node_modules is copied in: dependencies are installed with the package, and
    // anything bundled by mistake fails the build. (The spec package is bundled: it is this
    // repository's source, not a dependency in node_modules.)
    onlyBundle: [],
  },
  copy: () => {
    if (!existsSync(`${WEB}/index.html`)) {
      throw new Error('The web UI is not built: run pnpm --filter @systemscope/web build first.');
    }
    // A folder is copied whole, under the name it is given.
    return [
      { from: WEB, to: 'dist', rename: 'web' },
      { from: '../../examples/demo-shop/systemscope.yaml', to: 'dist/demo' },
      { from: '../../skills/systemscope', to: 'dist', rename: 'skill' },
      // npm takes these from beside package.json. Copies, so they are never out of date.
      { from: ['../../LICENSE', '../../NOTICE'], to: '.' },
    ];
  },
});
