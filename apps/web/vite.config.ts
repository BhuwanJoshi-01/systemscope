import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Every bundled third-party component, with its license and copyright notice. */
const LICENSES = 'THIRD-PARTY-LICENSES.md';

/** Fonts the UI ships. They arrive through CSS, so Vite's own list leaves them out. */
const FONTS = ['@fontsource-variable/recursive'];

/** Adds the fonts to Vite's list of bundled licenses, in the same form as the rest. */
function fontLicenses(): Plugin {
  const require = createRequire(import.meta.url);
  return {
    name: 'systemscope:font-licenses',
    apply: 'build',
    generateBundle: {
      // After Vite's own license plugin has written the list.
      order: 'post',
      handler(_options, bundle) {
        const list = bundle[LICENSES];
        if (list?.type !== 'asset') return this.error(`${LICENSES} was not written`);
        const entries = FONTS.map((font) => {
          const { name, version, license } = require(`${font}/package.json`);
          const text = readFileSync(require.resolve(`${font}/LICENSE`), 'utf8').trim();
          return `## ${name} - ${version} (${license})\n\n${text}\n`;
        });
        list.source = `${String(list.source).trimEnd()}\n\n${entries.join('\n')}`;
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), fontLicenses()],
  // Relative addresses, so the built UI works from any folder: a static export can be hosted at
  // any path. The runner serves index.html with absolute ones, for pages deeper than one level.
  base: './',
  build: {
    outDir: 'dist',
    // The UI is served by the local runner, never from a CDN.
    assetsInlineLimit: 0,
    // The package ships this list with the UI.
    license: { fileName: LICENSES },
  },
  server: {
    // During UI development, API calls go to a runner started with `pnpm ss serve`.
    proxy: { '/api': 'http://127.0.0.1:7357' },
  },
});
