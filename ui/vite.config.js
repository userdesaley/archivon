import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [vue()],
  // Relative addresses, so that the pages also work under another path, such as /nvr/.
  base: './',
  build: { outDir: '../server/public', emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
});
