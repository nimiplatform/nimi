import { defineConfig } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig({
  base: './',
  cacheDir: '.vite',
  optimizeDeps: { entries: ['index.html'] },
  plugins: [nimiAppVitePlugin()],
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api/notes': 'http://127.0.0.1:4310',
    },
    watch: {
      ignored: [
        '**/.nimi/local/**',
        '**/dist/**',
        '**/dist-electron/**',
        '**/dist-electron-package/**',
        '**/dist-web/**',
        '**/dist-mobile/**',
      ],
    },
  },
});
