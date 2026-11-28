import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    // The UI is served by the local runner, never from a CDN.
    assetsInlineLimit: 0,
  },
});
