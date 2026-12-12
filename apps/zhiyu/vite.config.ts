import { defineConfig, loadEnv, mergeConfig } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMobileConfiguration } from './mobile-config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nativeConfig = {
  base: './',
  plugins: [react({ exclude: [/\/node_modules\//, /\/src\/(?:shell\/renderer\/)?main\.tsx$/] }), tailwindcss()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
  server: {
    watch: { ignored: ['**/dist-web/**', '**/dist-mobile*/**', '**/android/**', '**/.tmp/**'] },
  },
};
export default defineConfig(({ mode }) => {
  if (mode === 'mobile' || mode === 'mobile-release') {
    const { config: mobileConfig, mobileAccess, mobileRelease } = readMobileConfiguration({ ...loadEnv(mode, __dirname, ''), ...process.env });
    if (mobileRelease !== (mode === 'mobile-release')) throw new Error('Use the matching Zhiyu Android build command.');
    return mergeConfig(nativeConfig, {
      define: { __NIMI_APP_MOBILE_CONFIG__: JSON.stringify(mobileAccess) },
      plugins: [{ name: 'zhiyu-mobile-entry', transformIndexHtml: { order: 'pre' as const, handler: (html: string) => html.replace('/src/main.tsx', '/src/mobile/main.tsx') } }],
      build: { outDir: mobileConfig.webDir },
    });
  }
  if (mode !== 'web' && mode !== 'web-release') return nativeConfig;
  return mergeConfig(nativeConfig, {
    // The scanner runs before transformIndexHtml swaps the native entry.
    optimizeDeps: { entries: ['src/web/main.tsx'] },
    plugins: [nimiAppVitePlugin({ root: __dirname,
      env: { ...loadEnv(mode, __dirname, ''), ...process.env, NIMI_APP_CARRIER: 'web' },
    }),
      { name: 'zhiyu-web-entry', transformIndexHtml: { order: 'pre' as const, handler: (html: string) => html.replace('/src/main.tsx', '/src/web/main.tsx') } }],
    build: { outDir: 'dist-web' },
  });
});
