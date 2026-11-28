import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    // The UI is served by the local runner, never from a CDN.
    assetsInlineLimit: 0,
  },
  server: {
    // During UI development, API calls go to a runner started with `pnpm ss serve`.
    proxy: { '/api': 'http://127.0.0.1:7357' },
  },
});
