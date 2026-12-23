import path from 'node:path';
import fs from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createWebPublicEnvDefines, resolveWebPublicEnv } from './public-env.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const repoRootNormalized = repoRoot.replaceAll('\\', '/');

function chunkName(id: string): string | undefined {
  const normalized = id.replaceAll('\\', '/');

  // Cache the bilingual artwork catalog independently of the interactive App browser.
  if (normalized === `${repoRootNormalized}/apps/web/src/landing/generated/preview-artwork.ts`) {
    return 'preview-artwork';
  }

  // Keep each App's authored locale copy in its own cacheable content chunk.
  // Combining all preview dictionaries makes the locale entry exceed the App
  // chunk budget as more previews are added. These remain non-vendor chunks.
  if (normalized.startsWith(`${repoRootNormalized}/apps/web/src/landing/content/app-preview-copy/`)) {
    const copy = /\/([^/]+)\.(en|zh)\.ts$/u.exec(normalized);
    if (copy) return `landing-copy-${copy[1]}-${copy[2]}`;
  }
  if (normalized.startsWith(`${repoRootNormalized}/apps/web/src/landing/content/`)) {
    const authored = /\/(landing-content\.[a-z-]+)\.ts$/u.exec(normalized);
    if (authored) return authored[1];
  }
  if (normalized === `${repoRootNormalized}/apps/web/src/shared/use-page-locale.ts`) {
    return 'web-locale';
  }
  // Keep the Capability Lab's interactive stages, controls and sample content
  // together so changes in the rest of the Platform page can reuse its chunk.
  if (normalized.startsWith(`${repoRootNormalized}/apps/web/src/pages/platform-capability-`)) {
    return 'platform-capability-lab';
  }

  if (
    normalized.includes('/node_modules/react/')
    || normalized.includes('/node_modules/react-dom/')
    || normalized.includes('/node_modules/scheduler/')
  ) {
    return 'vendor-react';
  }
  if (normalized.includes('/node_modules/react-router/')) {
    return 'vendor-router';
  }
  if (
    normalized.includes('/node_modules/i18next/')
    || normalized.includes('/node_modules/react-i18next/')
  ) {
    return 'vendor-i18n';
  }
  if (normalized.includes('/node_modules/@protobuf-ts/')) {
    return 'vendor-protobuf';
  }
  if (normalized.includes('/node_modules/hls.js/')) {
    return 'vendor-hls';
  }
  const isNimiSdk = normalized.startsWith(`${repoRootNormalized}/sdks/typescript/`)
    || normalized.includes('/node_modules/@nimiplatform/sdk/');
  if (isNimiSdk && /\/core-generated\/realm-(?:client|typed-client)\.js$/u.test(normalized)) {
    return 'vendor-nimi-sdk-realm';
  }
  // Keep protobuf owners separate: grouping every SDK helper with Runtime
  // would make static App previews eagerly load the remote transport.
  if (isNimiSdk) {
    // Keep the existing App operation owners separately cacheable when remote
    // Apps add their clients. Do not collapse all helpers into an eager SDK bundle.
    if (/\/core\/app\/local-app-runtime-platform-ai\.js$/u.test(normalized)) return 'vendor-nimi-app-ai';
    if (/\/core\/app\/local-app-runtime-platform-configure\.js$/u.test(normalized)) return 'vendor-nimi-app-agent-configure';
    if (/\/core\/app\/local-app-runtime-platform-(?:realtime|direct-realtime-shared|direct-ai-realtime)\.js$/u.test(normalized)) return 'remote-app-realtime';
    const agentOperations = /\/core\/app\/local-app-(?:runtime-platform-(?:(?:direct-)?(?:agent-work|conversation)|agent-references|embodiment|life|proactive|persona-character)|agent-(?:introduction|work-input)|character-discovery)\.js$/u;
    if (agentOperations.test(normalized)) return 'remote-app-agent-operations';
    const wire = /\/core-generated\/runtime-protobuf\/(?:.+\/)?([^/]+)\.js$/u.exec(normalized);
    if (wire) return `vendor-nimi-proto-${wire[1]}`;
    if (/\/core-generated\/runtime-(?:client|typed-client|wire-codecs)\.js$/u.test(normalized)) return 'vendor-nimi-runtime-client';
    if (/\/runtime\/remote(?:-data-channel)?\.js$/u.test(normalized)) return 'vendor-nimi-runtime-remote';
  }
  const isNimiKit =
    normalized.includes('/node_modules/@nimiplatform/kit/')
    || normalized.startsWith(`${repoRootNormalized}/kit/`);
  if (
    normalized.includes('/node_modules/motion/')
    || normalized.includes('/node_modules/framer-motion/')
    || normalized.includes('/node_modules/motion-dom/')
    || normalized.includes('/node_modules/motion-utils/')
    || (isNimiKit && normalized.includes('/ui/motion/'))
  ) {
    return 'vendor-motion';
  }
  if (
    normalized.includes('/node_modules/@radix-ui/')
    || normalized.includes('/node_modules/@floating-ui/')
  ) {
    return 'vendor-ui-primitives';
  }
  if (
    normalized.includes('/node_modules/@tanstack/react-virtual/')
    || normalized.includes('/node_modules/@tanstack/virtual-core/')
  ) {
    return 'vendor-virtualization';
  }
  if (/\/node_modules\/(?:react-markdown|remark-[^/]+|rehype-[^/]+|micromark(?:-[^/]+)?|mdast-util-[^/]+|hast-util-[^/]+|unist-util-[^/]+|unified|vfile(?:-[^/]+)?)\//u.test(normalized)) {
    return 'vendor-markdown';
  }
  if (
    normalized.includes('/node_modules/tailwind-merge/')
    || normalized.includes('/node_modules/clsx/')
    || normalized.includes('/node_modules/class-variance-authority/')
  ) {
    return 'vendor-styling';
  }
  if (
    normalized.includes('/node_modules/three/')
    || normalized.includes('/node_modules/three-stdlib/')
    || normalized.includes('/node_modules/maath/')
    || normalized.includes('/node_modules/zustand/')
  ) {
    return 'vendor-three';
  }

  if (isNimiKit && normalized.includes('/features/agent-center/')) {
    return 'vendor-nimi-kit-agent-center';
  }

  // Other Kit modules chunk by their real import graph. A unified vendor-nimi-kit
  // chunk would collapse kit's internal lazy boundaries (e.g. the auth
  // particle background's dynamic three import) into static edges and force
  // every kit consumer to load unrelated heavy modules.
  return undefined;
}

function loadRootEnv(): void {
  if (typeof process.loadEnvFile !== 'function') return;
  const file = path.resolve(import.meta.dirname, '..', '..', '.env');
  if (!fs.existsSync(file)) return;
  try { process.loadEnvFile(file); } catch { /* optional local input */ }
}

function httpOrigin(value: unknown): string | null {
  try {
    const parsed = new URL(String(value || '').trim());
    const loopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopback) ? parsed.origin : null;
  } catch {
    return null;
  }
}

export default defineConfig(({ mode }) => {
  loadRootEnv();
  const env = loadEnv(mode, import.meta.dirname, '');
  const realmProxyTarget = httpOrigin(env.NIMI_REALM_URL || process.env.NIMI_REALM_URL);
  const catalogProxyTarget = httpOrigin(env.NIMI_CATALOG_URL || process.env.NIMI_CATALOG_URL) ?? 'https://nimi.ai';
  const catalogProxy = {
    '/.well-known/nimi-apps': {
      target: catalogProxyTarget,
      changeOrigin: true,
      secure: !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/u.test(catalogProxyTarget),
    },
  };
  const publicEnv = resolveWebPublicEnv({ source: { ...process.env, ...env }, realmProxyTarget, mode });
  const sdkDist = path.resolve(import.meta.dirname, '../../sdks/typescript/dist');
  const tlsCert = String(env.NIMI_WEB_DEV_TLS_CERT || process.env.NIMI_WEB_DEV_TLS_CERT || '').trim();
  const tlsKey = String(env.NIMI_WEB_DEV_TLS_KEY || process.env.NIMI_WEB_DEV_TLS_KEY || '').trim();
  if (Boolean(tlsCert) !== Boolean(tlsKey)) throw new Error('NIMI_WEB_DEV_TLS_CERT and NIMI_WEB_DEV_TLS_KEY must be configured together.');
  const surface = String(env.NIMI_WEB_SURFACE || process.env.NIMI_WEB_SURFACE || 'full').trim();
  if (surface !== 'full' && surface !== 'account') {
    throw new Error(`Unsupported NIMI_WEB_SURFACE="${surface}". Expected "full" or "account".`);
  }
  const accountOnly = surface === 'account';
  const buildInput: Record<string, string> = accountOnly
    ? {
        account: path.resolve(import.meta.dirname, 'account.html'),
      }
    : {
        main: path.resolve(import.meta.dirname, 'index.html'),
        account: path.resolve(import.meta.dirname, 'account.html'),
        home: path.resolve(import.meta.dirname, 'home.html'),
        apps: path.resolve(import.meta.dirname, 'apps.html'),
        platform: path.resolve(import.meta.dirname, 'platform.html'),
        developers: path.resolve(import.meta.dirname, 'developers.html'),
        download: path.resolve(import.meta.dirname, 'download.html'),
        codeSigning: path.resolve(import.meta.dirname, 'code-signing.html'),
        terms: path.resolve(import.meta.dirname, 'terms.html'),
        privacy: path.resolve(import.meta.dirname, 'privacy.html'),
      };
  return {
    plugins: [react({ exclude: [/\/node_modules\//, /\/src\/(?:shell\/renderer\/)?(?:account-)?main\.tsx$/] }), tailwindcss()],
    envPrefix: [],
    define: createWebPublicEnvDefines(publicEnv),
    resolve: {
      dedupe: ['react', 'react-dom', 'i18next', 'react-i18next'],
      alias: [
        { find: /^@nimiplatform\/kit\/auth\/styles\.css$/, replacement: path.resolve(import.meta.dirname, '../../kit/auth/src/styles.css') },
        { find: /^@nimiplatform\/kit\/auth$/, replacement: path.resolve(import.meta.dirname, '../../kit/auth/src/index.ts') },
        { find: /^@nimiplatform\/kit\/core\/(.*)$/, replacement: path.resolve(import.meta.dirname, '../../kit/core/src/$1') },
        { find: /^@nimiplatform\/sdk\/realm$/, replacement: path.join(sdkDist, 'realm/index.js') },
      ],
    },
    server: {
      ...(tlsCert ? { https: { cert: fs.readFileSync(tlsCert), key: fs.readFileSync(tlsKey) } } : {}),
      host: '127.0.0.1',
      port: 3000,
      strictPort: true,
      proxy: {
        ...catalogProxy,
        ...(realmProxyTarget ? {
          '/api': { target: realmProxyTarget, changeOrigin: true, secure: false },
          '/health': { target: realmProxyTarget, changeOrigin: true, secure: false },
          '/healthz': { target: realmProxyTarget, changeOrigin: true, secure: false },
          '/readyz': { target: realmProxyTarget, changeOrigin: true, secure: false },
        } : {}),
      },
    },
    preview: {
      proxy: catalogProxy,
    },
    publicDir: accountOnly ? false : 'public',
    build: {
      outDir: accountOnly ? 'dist-account' : 'dist',
      assetsDir: accountOnly ? 'account-assets' : 'assets',
      emptyOutDir: true,
      manifest: true,
      sourcemap: 'hidden',
      rolldownOptions: {
        treeshake: {
          // The static Chat preview consumes a re-export-only Kit entry.
          // The closure test rejects initialization in this exact exception.
          moduleSideEffects: [{
            test: /[/\\]kit[/\\]dist[/\\]features[/\\]chat[/\\]ui\.js$/u,
            external: false,
            sideEffects: false,
          }],
        },
        input: buildInput,
        output: {
          strictExecutionOrder: true,
          codeSplitting: {
            includeDependenciesRecursively: false,
            groups: [{ debugName: 'web-manual-chunks', name: chunkName }],
          },
        },
      },
    },
  };
});
