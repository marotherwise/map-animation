import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

// The studio is served by apps/studio/server (same origin as the data and API);
// `npm run studio:build` (or the first studio launch) writes apps/studio/dist.
export default defineConfig({
  root,
  base: '/',
  plugins: [react()],
  build: { outDir: 'dist', assetsDir: 'ui', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 6000, sourcemap: false },
  server: { host: '127.0.0.1' },
});
