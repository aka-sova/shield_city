import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths, so the build also works from a sub-folder such as GitHub Pages.
  base: './',
  server: { port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 1000 },
});
