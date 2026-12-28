import { defineConfig } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import appPackage from './package.json' with { type: 'json' };

export default defineConfig({
  base: './',
  define: { __NIMI_HARNESS_VERSION__: JSON.stringify(appPackage.version) },
  cacheDir: '.vite',
  build: { outDir: 'dist' },
  optimizeDeps: { entries: ['index.html'] },
  // The bootstrap creates the root once; only components participate in Fast Refresh.
  plugins: [nimiAppVitePlugin({ injectShell: false }), react({ exclude: [/\/node_modules\//, /\/src\/main\.tsx$/] }), tailwindcss()],
  server: {
    watch: { ignored: ['**/.nimi/local/**', '**/dist/**', '**/dist-electron/**'] },
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
});
