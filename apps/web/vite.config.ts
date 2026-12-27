import path from 'node:path';
import fs from 'node:fs';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createWebPublicEnvDefines, resolveWebPublicEnv } from './public-env.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const repoRootNormalized = repoRoot.replaceAll('\\', '/');

function chunkName(id: string): string | undefined {
  const normalized = id.replaceAll('\\', '/');

  // Shared lazy imports need the loader without pulling in the account router
  // and all of its other destinations (including PC management).
  if (normalized === '\0vite/preload-helper.js') return 'preload-helper';

  if (normalized === `${repoRootNormalized}/apps/web/src/shared/use-page-locale.ts`) {
    return 'web-locale';
  }

  if (
    normalized.includes('/node_modules/react/')
    || normalized.includes('/node_modules/react-dom/')
    // Keep react-i18next's store subscription out of the Realm client chunk.
    || normalized.includes('/node_modules/use-sync-external-store/')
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

function isLoopback({ hostname }: URL): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function httpOrigin(value: unknown): string | null {
  try {
    const parsed = new URL(String(value || '').trim());
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback(parsed)) ? parsed.origin : null;
  } catch {
    return null;
  }
}

function accountDevSpaPlugin() {
  return {
    name: 'nimi-account-dev-spa',
    apply: 'serve' as const,
    configureServer(server: { middlewares: { use: (fn: (req: { method?: string; url?: string }, res: { writeHead: (code: number, headers: Record<string, string>) => void; end: () => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
        const qIndex = req.url.indexOf('?');
        const pathname = qIndex >= 0 ? req.url.slice(0, qIndex) : req.url;
        const search = qIndex >= 0 ? req.url.slice(qIndex) : '';
        if (pathname === '/') {
          res.writeHead(302, { Location: `/account${search}`, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        if (
          pathname === '/login'
          || pathname === '/register'
          || pathname === '/account'
          || pathname.startsWith('/account/')
        ) {
          req.url = `/account.html${search}`;
        }
        return next();
      });
    },
  };
}

function developmentProxy(target: string) {
  return { target, changeOrigin: true, secure: !isLoopback(new URL(target)) };
}

export default defineConfig(({ command, mode }) => {
  loadRootEnv();
  const env = loadEnv(mode, import.meta.dirname, '');
  const realmProxyTarget = httpOrigin(env.NIMI_REALM_URL || process.env.NIMI_REALM_URL);
  const catalogProxyTarget = httpOrigin(env.NIMI_CATALOG_URL || process.env.NIMI_CATALOG_URL) ?? 'https://nimi.ai';
  const catalogProxy = {
    '/.well-known/nimi-apps': developmentProxy(catalogProxyTarget),
  };
  const publicEnv = resolveWebPublicEnv({ source: { ...process.env, ...env }, realmProxyTarget, mode });
  const sdkDist = path.resolve(import.meta.dirname, '../../sdks/typescript/dist');
  const tlsCert = String(env.NIMI_WEB_DEV_TLS_CERT || process.env.NIMI_WEB_DEV_TLS_CERT || '').trim();
  const tlsKey = String(env.NIMI_WEB_DEV_TLS_KEY || process.env.NIMI_WEB_DEV_TLS_KEY || '').trim();
  if (Boolean(tlsCert) !== Boolean(tlsKey)) throw new Error('NIMI_WEB_DEV_TLS_CERT and NIMI_WEB_DEV_TLS_KEY must be configured together.');
  const buildInput: Record<string, string> = {
    account: path.resolve(import.meta.dirname, 'account.html'),
  };
  return {
    plugins: [
      ...(mode === 'test' ? [] : [accountDevSpaPlugin()]),
      react({ exclude: [/\/node_modules\//, /\/src\/(?:shell\/renderer\/)?(?:account-)?main\.tsx$/] }),
      tailwindcss(),
    ],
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
          '/api': developmentProxy(realmProxyTarget),
          '/health': developmentProxy(realmProxyTarget),
          '/healthz': developmentProxy(realmProxyTarget),
          '/readyz': developmentProxy(realmProxyTarget),
        } : {}),
      },
    },
    preview: {
      proxy: catalogProxy,
    },
    publicDir: command === 'serve' ? 'public' : false,
    test: {
      server: {
        deps: {
          // Workspace symlink resolves outside node_modules; execute prebuilt SDK dist
          // via Node native ESM instead of re-transforming generated protobuf codecs.
          external: [/[/\\]sdks[/\\]typescript[/\\]dist[/\\]/u],
        },
      },
    },
    build: {
      outDir: 'dist-account',
      assetsDir: 'account-assets',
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
