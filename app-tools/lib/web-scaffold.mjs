// @nimi-authority: rule.nimi.platform.app-ecosystem.scaffold-web-carrier
import { REALM_PROFILES } from './realm-environments.generated.mjs';

export function webDevelopmentInput() {
  const realm = REALM_PROFILES.official;
  // A port hash and a guessed client id are not a registered browser source.
  return {
    origin: '',
    redirect_uri: '',
    client_id: '',
    realm_environment_id: realm.environmentId,
    realm_url: realm.apiOrigin,
    official_web_url: realm.webOrigin,
    command: 'pnpm run dev:web-renderer',
  };
}

export function renderStarterViteConfig(identity = null) {
  const isHybridNative = Boolean(identity?.hasNative && (identity?.hasWeb || identity?.hasManagedWeb));
  if (isHybridNative) {
    const outDirLine = identity?.hasWeb
      ? "      outDir: isWebTarget ? 'dist-web' : 'dist/renderer',"
      : "      outDir: 'dist/renderer',";
    return [
      "import { defineConfig } from 'vite';",
      "import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';",
      '',
      'export default defineConfig(({ mode }) => {',
      "  const isDesktopNative = mode === 'desktop' || mode === 'desktop-release';",
      ...(identity?.hasWeb ? ["  const isWebTarget = mode === 'web-release' || process.env.NIMI_APP_CARRIER === 'web';"] : []),
      '  return {',
      "    base: './',",
      "    cacheDir: '.vite',",
      "    optimizeDeps: { entries: ['index.html'] },",
      '    plugins: [',
      '      nimiAppVitePlugin(),',
      '      ...(isDesktopNative',
      '        ? [{',
      "            name: 'nimi-desktop-entry',",
      "            enforce: 'pre' as const,",
      '            transformIndexHtml: {',
      "              order: 'pre' as const,",
      '              handler(html: string) {',
      "                return html.replace('/src/main.ts', '/src/main.desktop.ts');",
      '              },',
      '            },',
      '          }]',
      '        : []),',
      '    ],',
      '    build: {',
      outDirLine,
      '      emptyOutDir: true,',
      '    },',
      '    server: {',
      '      watch: {',
      "        ignored: ['**/.nimi/local/**', '**/dist/**', '**/dist-electron/**', '**/dist-electron-package/**', '**/dist-web/**', '**/dist-mobile/**'],",
      '      },',
      '    },',
      '  };',
      '});',
      '',
    ].join('\n');
  }
  return [
    "import { defineConfig } from 'vite';",
    "import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';",
    '',
    'export default defineConfig({',
    "  base: './',",
    "  cacheDir: '.vite',",
    "  optimizeDeps: { entries: ['index.html'] },",
    '  plugins: [nimiAppVitePlugin()],',
    '  build: {',
    "    outDir: 'dist/renderer',",
    '    emptyOutDir: true,',
    '  },',
    '  server: {',
    '    watch: {',
    "      ignored: ['**/.nimi/local/**', '**/dist/**', '**/dist-electron/**', '**/dist-electron-package/**', '**/dist-web/**', '**/dist-mobile/**'],",
    '    },',
    '  },',
    '});',
    '',
  ].join('\n');
}
