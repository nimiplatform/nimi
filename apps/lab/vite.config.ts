import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { buildDevInjectedHeadHtml, DEV_SHELL_JS_PATH, nimiAppVitePlugin, parseAppManifestV2, projectShellBootstrapFromManifest, STANDALONE_SHELL_JS_FILE } from '@nimiplatform/app-tools/vite';
import { labWebDevelopment } from './scripts/web-config.mjs';

const repoRoot = path.resolve(import.meta.dirname, '../..');

function chunkName(id: string) {
  const normalized = id.replaceAll('\\', '/');
  const repoRootNormalized = repoRoot.replaceAll('\\', '/');
  const isNimiSdk =
    normalized.includes('/node_modules/@nimiplatform/sdk/') || normalized.startsWith(`${repoRootNormalized}/sdks/typescript/`);
  const runtimeProtoPath = '/dist/core-generated/runtime-protobuf/runtime/v1/';
  if (normalized.includes('/node_modules/react/') || normalized.includes('/node_modules/react-dom/')) {
    return 'vendor-react';
  }
  if (normalized.includes('/node_modules/i18next/') || normalized.includes('/node_modules/react-i18next/')) {
    return 'vendor-i18n';
  }
  if (normalized.includes('/node_modules/lucide-react/')) {
    return 'vendor-icons';
  }
  if (normalized.includes('/node_modules/three/')) {
    return 'vendor-three';
  }
  if (normalized.includes('/node_modules/@dimforge/rapier3d-compat/')) {
    // The lazy World controller embeds its physics WASM; keep its explicit
    // dependency budget separate from App code and the existing Spark engine.
    return 'vendor-rapier';
  }
  if (normalized.includes('/node_modules/@sparkjsdev/spark/')) {
    // Spark embeds its WASM and decoder workers. Keep the on-demand viewer
    // dependency under its own size budget instead of counting it as App code.
    return 'vendor-spark';
  }
  if (normalized.includes('/node_modules/@protobuf-ts/runtime/')) {
    return 'vendor-protobuf-ts';
  }
  if (normalized.includes('/node_modules/fflate/')) {
    return 'vendor-fflate';
  }
  if (normalized.includes('/node_modules/hls.js/')) {
    // Video playback loads independently from the shared workbench UI.
    return 'vendor-hls';
  }
  if (normalized.includes('/node_modules/aliyun-rtc-sdk/')) {
    // Keep the on-demand visual session SDK out of the shared workbench chunk.
    return 'vendor-aliyun-rtc';
  }
  if (normalized.includes('/node_modules/@nimiplatform/app-shell/')
    || normalized.startsWith(`${repoRootNormalized}/packages/app-shell/`)) {
    return 'vendor-nimi-app-shell';
  }
  if (isNimiSdk && normalized.includes('/dist/core-generated/runtime-protobuf/google/')) {
    return 'vendor-nimi-sdk-protobuf-google';
  }
  if (isNimiSdk && normalized.includes(runtimeProtoPath)) {
    const protoFile = normalized.slice(normalized.indexOf(runtimeProtoPath) + runtimeProtoPath.length);
    if (protoFile.startsWith('ai') || protoFile === 'artifact_service.js' || protoFile === 'model.js' || protoFile === 'voice.js') {
      return 'vendor-nimi-sdk-protobuf-ai';
    }
    if (protoFile.startsWith('local_runtime')) {
      return 'vendor-nimi-sdk-protobuf-local-runtime';
    }
    if (protoFile.startsWith('agent_') || protoFile === 'external_agent.js' || protoFile === 'delegated_control.js') {
      return 'vendor-nimi-sdk-protobuf-agent';
    }
    if (protoFile === 'memory.js' || protoFile === 'knowledge.js') {
      return 'vendor-nimi-sdk-protobuf-memory';
    }
    return 'vendor-nimi-sdk-protobuf-core';
  }
  if (isNimiSdk) {
    // Generated Runtime descriptors and codecs grow with the public protocol.
    // Keep their cache boundary separate from the handwritten SDK clients.
    if (normalized.includes('/dist/core-generated/runtime-')) {
      return 'vendor-nimi-sdk-runtime-protocol';
    }
    if (
      normalized.includes('/core-generated/realm-')
      || normalized.includes('/dist/realm/')
      || normalized.includes('/dist/types/')
      || normalized.includes('/dist/core-client/')
    ) {
      return 'vendor-nimi-sdk-realm';
    }
    return 'vendor-nimi-sdk';
  }
  const isNimiKit =
    normalized.includes('/node_modules/@nimiplatform/kit/')
    || normalized.startsWith(`${repoRootNormalized}/kit/`);
  if (isNimiKit && normalized.includes('/features/chat/')) {
    return 'vendor-nimi-kit-chat';
  }
  if (isNimiKit && (
    normalized.includes('/features/agent-center/')
    || normalized.includes('/features/agent-realtime/')
  )) {
    return 'vendor-nimi-kit-agent';
  }
  if (isNimiKit && (
    normalized.includes('/features/generation/')
    || normalized.includes('/features/model-config/')
    || normalized.includes('/features/model-picker/')
  )) {
    return 'vendor-nimi-kit-ai';
  }
  if (isNimiKit && normalized.includes('/shell/')) {
    return 'vendor-nimi-kit-shell';
  }
  if (isNimiKit && normalized.includes('/ui/')) {
    return 'vendor-nimi-kit-ui';
  }
  if (isNimiKit && normalized.includes('/core/')) {
    return 'vendor-nimi-kit-core';
  }
  if (isNimiKit) {
    return 'vendor-nimi-kit';
  }
  if (normalized.includes('/node_modules/')) {
    return 'vendor-shared';
  }
  if (normalized.includes('/apps/lab/src/shell/i18n/')) {
    return 'lab-i18n';
  }
  if (normalized.includes('/apps/lab/src/ai-studio-core/history')) {
    return 'lab-history';
  }
  if (normalized.includes('/apps/lab/src/lab/workbench/')) {
    return 'lab-workbench';
  }
  if (normalized.includes('/apps/lab/src/lab/app-access/')) {
    return 'lab-app-access';
  }
  return undefined;
}

export default defineConfig(({ command, mode }) => {
  const web = mode === 'web';
  const webEnv = web ? { ...loadEnv(mode, import.meta.dirname, ''), ...process.env } : {};
  const development = web && command === 'serve' ? labWebDevelopment(webEnv) : null;
  const webBootstrap = {
    clientId: webEnv.VITE_NIMI_LAB_WEB_CLIENT_ID,
    officialWebBaseUrl: webEnv.VITE_NIMI_OFFICIAL_WEB_URL,
    realmEnvironmentId: webEnv.VITE_NIMI_REALM_ENVIRONMENT_ID,
    carrier: 'hosted-web',
    credentialMode: 'same-origin-cookie',
  };
  const webConfigured = Boolean(webBootstrap.clientId && webBootstrap.officialWebBaseUrl && webBootstrap.realmEnvironmentId);
  return {
  base: './',
  plugins: [
    react({ exclude: [/\/node_modules\//, /\/src\/(?:(?:shell\/renderer|web)\/)?main\.tsx$/] }),
    tailwindcss(),
    ...(web ? [
      nimiAppVitePlugin({
        root: import.meta.dirname,
        injectShell: !development && webConfigured,
        env: {
          NIMI_APP_CARRIER: 'web',
          NIMI_WEB_CLIENT_ID: webBootstrap.clientId,
          NIMI_WEB_OFFICIAL_WEB_URL: webBootstrap.officialWebBaseUrl,
          NIMI_WEB_REALM_ENVIRONMENT_ID: webBootstrap.realmEnvironmentId,
        },
      }),
      { name: 'lab-web-entry', transformIndexHtml: { order: 'pre' as const,
        handler(html: string) {
          const entry = html.replace('/src/main.tsx', '/src/web/main.tsx');
          if (!development || !webConfigured) return entry;
          const manifest = parseAppManifestV2(readFileSync(new URL('./nimi.app.yaml', import.meta.url), 'utf8'));
          const head = buildDevInjectedHeadHtml(projectShellBootstrapFromManifest(manifest, webBootstrap));
          return entry.replace('</head>', head + '</head>');
        },
      } },
      {
        name: 'lab-https-shell',
        transformIndexHtml: {
          order: 'post' as const,
          handler(html: string) {
            if (!webConfigured) return html;
            const url = development ? DEV_SHELL_JS_PATH : './' + STANDALONE_SHELL_JS_FILE;
            // Standalone bundles can also be served at an HTTP address. Start the
            // platform-owned session only on the HTTPS browser carrier.
            return html.replace(
              `<script type="module" src="${url}"></script>`,
              `<script type="module">if (location.protocol === 'https:') import(${JSON.stringify(url)});</script>`,
            );
          },
        },
      },
    ] : []),
    ...(development ? [development.plugin] : []),
  ],
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
  server: {
    ...development?.server,
    // Test builds write HTML fixtures here; they are not live App inputs.
    watch: { ignored: ['**/.tmp/**'] },
    fs: {
      allow: [repoRoot],
      deny: ['**/.env*', '**/.git/**', '**/.nimi/local/**', '**/*.key', '**/*.pem', '**/*.pfx', '**/*.p12'],
    },
  },
  build: {
    ...(web ? { outDir: 'dist-web' } : {}),
    rolldownOptions: {
      output: {
        strictExecutionOrder: true,
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [{ debugName: 'lab-manual-chunks', name: chunkName }],
        },
      },
    },
  },
  };
});
