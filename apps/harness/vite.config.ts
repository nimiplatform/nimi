import { defineConfig } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  cacheDir: '.vite',
  build: { outDir: 'dist' },
  optimizeDeps: { entries: ['index.html'] },
  // The bootstrap creates the root once; only components participate in Fast Refresh.
  plugins: [nimiAppVitePlugin({ injectShell: false }), react({ exclude: [/\/node_modules\//, /\/src\/main\.tsx$/] }), tailwindcss()],
  server: {
    watch: { ignored: ['**/.nimi/local/**', '**/dist/**', '**/dist-electron/**', '**/dist-electron-package/**'] },
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
});
