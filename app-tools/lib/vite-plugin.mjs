// @nimi-authority: rule.nimi.platform.app-ecosystem.scaffold-web-carrier
// @nimi-authority: rule.nimi.platform.app-ecosystem.hosted-web-publication
// @nimi-authority: rule.nimi.platform.app-ecosystem.hosted-web-preview-sandbox
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  DEFAULT_BUILD_OUTPUT_DIR,
  parseAppManifestV2,
  projectShellBootstrapFromManifest,
} from './app-manifest-v2.mjs';
import {
  assertPublishedNimiDependencies,
  hostedWebViteConfig,
  packHostedWeb,
} from './hosted-web-release.mjs';
import {
  DEV_PREVIEW_SANDBOX_PATH,
  buildPreviewSandboxHeaders,
  buildPreviewSandboxHtml,
} from './hosted-web-sandbox.mjs';
import { validateWebCredentialMode } from './web-coordination.mjs';
import { readLocalWebDevelopment } from './web-server.mjs';

const DEV_SHELL_PREFIX = '/__nimi/shell/dev/';
const DEV_SHELL_JS_PATH = '/__nimi/shell/dev/shell.js';
const DEV_SHELL_PRELOAD_PATH = '/__nimi/shell/dev/shell-preload.js';
const STANDALONE_SHELL_JS_FILE = '__nimi/shell/standalone/shell.js';
const STANDALONE_SHELL_PRELOAD_FILE = '__nimi/shell/standalone/shell-preload.js';
const PRIVATE_WATCH_PATTERNS = Object.freeze([
  '**/.nimi/local',
  '**/.nimi/local/**',
  '**/.local',
  '**/.local/**',
  '**/.tmp',
  '**/.tmp/**',
  '**/dist/**',
  '**/dist-electron/**',
  '**/dist-electron-package/**',
  '**/dist-web/**',
  '**/dist-mobile/**',
  '**/android/**/build/**',
  '**/android/app/src/main/assets/public/**',
]);

export function serializeSafeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');
}

export function buildDevInjectedHeadHtml(bootstrap, { includeShellModule = true } = {}) {
  const safeJson = serializeSafeJsonForScript(bootstrap);
  const parts = [
    `<script type="application/json" id="nimi-shell-bootstrap">${safeJson}</script>`,
  ];
  if (bootstrap?.remoteAccess?.mode === 'pc-app-tunnel') {
    parts.push(`<script src="${DEV_SHELL_PRELOAD_PATH}"></script>`);
  }
  if (includeShellModule) {
    parts.push(`<script type="module" src="${DEV_SHELL_JS_PATH}"></script>`);
  }
  return parts.join('\n    ');
}

export function resolveStandaloneShellAssetUrl(base, assetFileName) {
  const normalizedBase = typeof base === 'string' && base.length > 0 ? base : '/';
  if (normalizedBase === './' || normalizedBase === '.') {
    return `./${assetFileName}`;
  }
  const prefix = normalizedBase.endsWith('/') ? normalizedBase : `${normalizedBase}/`;
  return `${prefix}${assetFileName}`;
}

export function buildStandaloneInjectedHeadHtml(bootstrap, base = './') {
  const safeJson = serializeSafeJsonForScript(bootstrap);
  const parts = [
    `<script type="application/json" id="nimi-shell-bootstrap">${safeJson}</script>`,
  ];
  if (bootstrap?.remoteAccess?.mode === 'pc-app-tunnel') {
    parts.push(`<script src="${resolveStandaloneShellAssetUrl(base, STANDALONE_SHELL_PRELOAD_FILE)}"></script>`);
  }
  parts.push(`<script type="module" src="${resolveStandaloneShellAssetUrl(base, STANDALONE_SHELL_JS_FILE)}"></script>`);
  return parts.join('\n    ');
}

export function emitStandaloneShellAssets(pluginContext, { root, shellDistDir, includePreload = false }) {
  const shellDir = resolveAppShellBrowserDir(root, shellDistDir);
  if (!shellDir) {
    throw new Error(
      'Standalone Web build requires @nimiplatform/app-shell browser bundle (shell.js not found).',
    );
  }
  pluginContext.emitFile({
    type: 'asset',
    fileName: STANDALONE_SHELL_JS_FILE,
    source: readFileSync(path.join(shellDir, 'shell.js')),
  });
  if (includePreload) {
    const preloadPath = path.join(shellDir, 'shell-preload.js');
    if (!existsSync(preloadPath)) {
      throw new Error(
        'Standalone Web build with remote_access.mode=pc-app-tunnel requires @nimiplatform/app-shell shell-preload.js.',
      );
    }
    pluginContext.emitFile({
      type: 'asset',
      fileName: STANDALONE_SHELL_PRELOAD_FILE,
      source: readFileSync(preloadPath),
    });
  }
}

export function resolveAppShellBrowserDir(root, explicitDir) {
  if (explicitDir) {
    const resolved = path.resolve(explicitDir);
    if (existsSync(path.join(resolved, 'shell.js'))) return resolved;
  }
  const candidates = [];
  const tryResolveFrom = (baseFile) => {
    try {
      const req = createRequire(baseFile);
      const resolvedEntry = req.resolve('@nimiplatform/app-shell');
      candidates.push(path.resolve(path.dirname(resolvedEntry), 'browser'));
    } catch {
      // Continue trying fallback resolution paths.
    }
  };
  if (root) {
    tryResolveFrom(path.join(path.resolve(root), 'package.json'));
  }
  tryResolveFrom(import.meta.url);

  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'shell.js'))) return dir;
  }
  return null;
}

function readManifestForRoot(root) {
  const manifestPath = path.join(root, 'nimi.app.yaml');
  if (!existsSync(manifestPath)) {
    throw new Error(`nimiAppVitePlugin requires nimi.app.yaml at ${manifestPath}`);
  }
  return parseAppManifestV2(readFileSync(manifestPath, 'utf8'));
}

export function injectHeadTagsIntoHtml(html, headSnippet) {
  if (/id=["']nimi-shell-bootstrap["']/iu.test(html)) {
    return html;
  }
  if (/<head(?:\s[^>]*)?>/iu.test(html)) {
    return html.replace(/<head(?:\s[^>]*)?>/iu, (match) => `${match}\n    ${headSnippet}`);
  }
  return `${headSnippet}\n${html}`;
}

export function createDevShellAssetMiddleware(root, explicitDir) {
  const shellDir = resolveAppShellBrowserDir(root, explicitDir);
  return (req, res, next) => {
    const rawUrl = req.url || '/';
    const pathname = rawUrl.split('?')[0];
    if (!pathname.startsWith('/__nimi/') && pathname !== '/__nimi') {
      next();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (pathname === DEV_PREVIEW_SANDBOX_PATH) {
      const queryIndex = rawUrl.indexOf('?');
      if (queryIndex !== -1 && queryIndex < rawUrl.length - 1) {
        res.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end('Not found.');
        return;
      }
      const bytes = Buffer.from(buildPreviewSandboxHtml(), 'utf8');
      res.writeHead(200, {
        ...buildPreviewSandboxHeaders({
          frameAncestors: "'self'",
          includeHsts: false,
          cacheControl: 'no-store',
        }),
        'Content-Length': String(bytes.byteLength),
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(bytes);
      }
      return;
    }
    let targetFile = null;
    if (pathname === DEV_SHELL_JS_PATH) {
      targetFile = 'shell.js';
    } else if (pathname === DEV_SHELL_PRELOAD_PATH) {
      targetFile = 'shell-preload.js';
    }
    if (!targetFile || !shellDir) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end('Not found.');
      return;
    }
    const fullPath = path.join(shellDir, targetFile);
    if (!existsSync(fullPath)) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end('Not found.');
      return;
    }
    const bytes = readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Nimi-Shell-Version': 'dev',
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(bytes);
    }
  };
}

/**
 * Unified Nimi App Vite plugin for managed-web, web, and native desktop carriers.
 *
 * - In dev (`serve`), injects `#nimi-shell-bootstrap` JSON, single-track
 *   `/__nimi/shell/dev/shell-preload.js` (when `remote_access.mode === 'pc-app-tunnel'`,
 *   with ZERO Service Worker), and `/__nimi/shell/dev/shell.js` (for web / managed-web).
 * - Serves `/__nimi/shell/dev/{shell.js,shell-preload.js}` directly from the installed
 *   `@nimiplatform/app-shell` browser bundle and fails closed (`404`) on any other `/__nimi/*`
 *   path and any unmatched `/api/*` request.
 * - In `web-release` builds with `public_slug`, emits `nimi-web-bundle.json` (including
 *   canonical `shell_bootstrap`) and packs the immutable archive when `NIMI_WEB_ARCHIVE` is set.
 */
export function nimiAppVitePlugin(options = {}) {
  const credentialMode = options.credentialMode ?? 'same-origin-cookie';
  validateWebCredentialMode(credentialMode);

  let resolvedRoot = options.root ? path.resolve(options.root) : process.cwd();
  let resolvedCommand = 'serve';
  let resolvedMode = 'development';
  let resolvedBase = './';
  let parsedManifest = null;
  let activeEnv = {};
  let localWebState = null;
  let hostedReleaseConfig = null;
  let realmDevState = null;
  let standaloneWebBuild = false;
  let standaloneConfig;
  let blockAppShellRuntime = false;

  function loadContext(userConfig, envInfo) {
    resolvedRoot = options.root
      ? path.resolve(options.root)
      : (userConfig?.root ? path.resolve(userConfig.root) : process.cwd());
    resolvedCommand = envInfo.command;
    resolvedMode = envInfo.mode;
    resolvedBase = typeof userConfig?.base === 'string' && userConfig.base.length > 0 ? userConfig.base : './';
    activeEnv = { ...process.env, ...(options.env || {}) };
    parsedManifest = readManifestForRoot(resolvedRoot);
    localWebState = null;
    hostedReleaseConfig = null;
    realmDevState = null;
    standaloneWebBuild = false;
    standaloneConfig = undefined;
  }

  function resolveDevCarrier() {
    if (activeEnv.NIMI_APP_CARRIER === 'web' || localWebState || realmDevState) {
      return 'hosted-web';
    }
    if (parsedManifest.isManagedWebOnly) {
      return 'managed-web';
    }
    return parsedManifest.hasNative ? 'native' : 'hosted-web';
  }

  function buildServeShellBootstrap() {
    const devCarrier = resolveDevCarrier();
    const isLocalWebServe = devCarrier === 'hosted-web' || (parsedManifest.hasWeb && devCarrier !== 'native');
    const previewSandboxExtra = isLocalWebServe ? { previewSandboxUrl: DEV_PREVIEW_SANDBOX_PATH } : {};
    const extras = localWebState
      ? {
          clientId: localWebState.config.clientId,
          officialWebBaseUrl: localWebState.config.officialWebBaseUrl,
          realmEnvironmentId: localWebState.config.realmEnvironmentId,
          realmBaseUrl: localWebState.config.realmBaseUrl,
          redirectUri: localWebState.config.redirectUri,
          credentialMode: localWebState.config.credentialMode,
          localDev: true,
          carrier: 'hosted-web',
          shellVersion: 'dev',
          ...previewSandboxExtra,
        }
      : realmDevState
        ? {
            clientId: realmDevState.config.clientId,
            officialWebBaseUrl: realmDevState.config.officialWebBaseUrl,
            realmEnvironmentId: realmDevState.config.realmEnvironmentId,
            realmBaseUrl: realmDevState.config.realmBaseUrl,
            redirectUri: realmDevState.config.redirectUri,
            credentialMode: realmDevState.config.credentialMode,
            carrier: 'hosted-web',
            shellVersion: 'dev',
            ...previewSandboxExtra,
          }
        : {
            carrier: devCarrier,
            shellVersion: 'dev',
            ...previewSandboxExtra,
          };
    return {
      devCarrier,
      bootstrap: projectShellBootstrapFromManifest(parsedManifest, extras),
    };
  }

  function buildStandaloneShellBootstrap() {
    return projectShellBootstrapFromManifest(parsedManifest, {
      ...(activeEnv.NIMI_WEB_CLIENT_ID ? { clientId: activeEnv.NIMI_WEB_CLIENT_ID } : {}),
      ...(activeEnv.NIMI_WEB_OFFICIAL_WEB_URL ? { officialWebBaseUrl: activeEnv.NIMI_WEB_OFFICIAL_WEB_URL } : {}),
      ...(activeEnv.NIMI_WEB_REALM_ENVIRONMENT_ID ? { realmEnvironmentId: activeEnv.NIMI_WEB_REALM_ENVIRONMENT_ID } : {}),
      ...(activeEnv.NIMI_WEB_ORIGIN ? { realmBaseUrl: activeEnv.NIMI_WEB_ORIGIN } : {}),
      ...(activeEnv.NIMI_WEB_REDIRECT_URI ? { redirectUri: activeEnv.NIMI_WEB_REDIRECT_URI } : {}),
      ...standaloneConfig,
      ...(credentialMode ? { credentialMode } : {}),
      carrier: 'hosted-web',
    });
  }

  return {
    name: 'nimi-app',
    enforce: 'pre',

    async config(userConfig, envInfo) {
      loadContext(userConfig, envInfo);
      const isRelease = options.release === true || envInfo.mode === 'web-release';
      const isWebCarrierTarget = activeEnv.NIMI_APP_CARRIER === 'web';
      blockAppShellRuntime = isRelease || isWebCarrierTarget || !parsedManifest.hasNative;
      const webTargetPayloadPath = isWebCarrierTarget
        ? parsedManifest.build?.targets?.web?.payload_path
        : undefined;
      const defaultOutDir = webTargetPayloadPath ?? parsedManifest.build?.output_dir ?? DEFAULT_BUILD_OUTPUT_DIR;
      const resolvedOutDir = userConfig?.build?.outDir ?? defaultOutDir;
      standaloneWebBuild = envInfo.command === 'build'
        && parsedManifest.hasWeb
        && !parsedManifest.public_slug
        && (isRelease || isWebCarrierTarget || !parsedManifest.hasDesktopCarrier);

      if (isRelease) {
        if (activeEnv.NIMI_WEB_LOCAL_DEV === '1') {
          throw new Error('Local Web development mode (NIMI_WEB_LOCAL_DEV=1) is not allowed in Web release builds.');
        }
        if (envInfo.command === 'serve') {
          throw new Error('Web release configuration requires a build.');
        }
        assertPublishedNimiDependencies(resolvedRoot);
        if (parsedManifest.public_slug) {
          hostedReleaseConfig = hostedWebViteConfig(parsedManifest, activeEnv, credentialMode, {
            root: resolvedRoot,
            outDir: resolvedOutDir,
          });
          return {
            base: hostedReleaseConfig.base,
            define: hostedReleaseConfig.define,
            build: {
              ...hostedReleaseConfig.build,
              outDir: resolvedOutDir,
              emptyOutDir: userConfig?.build?.emptyOutDir ?? true,
            },
          };
        }
        const { readStandaloneWebRelease } = await import('./web-development.mjs');
        standaloneConfig = { ...readStandaloneWebRelease(parsedManifest.app_id, activeEnv), credentialMode };
        return {
          base: userConfig?.base ?? './',
          define: {
            __NIMI_APP_WEB_CONFIG__: JSON.stringify(standaloneConfig),
            __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(buildStandaloneShellBootstrap()),
          },
          build: {
            outDir: resolvedOutDir,
            emptyOutDir: userConfig?.build?.emptyOutDir ?? true,
          },
        };
      }

      if (activeEnv.NIMI_WEB_LOCAL_DEV === '1') {
        if (envInfo.command !== 'serve') {
          throw new Error('Local Web development mode (NIMI_WEB_LOCAL_DEV=1) requires Vite serve mode.');
        }
        localWebState = readLocalWebDevelopment(parsedManifest, { root: resolvedRoot, env: activeEnv });
        const { bootstrap } = buildServeShellBootstrap();
        return {
          define: {
            __NIMI_APP_WEB_CONFIG__: JSON.stringify(localWebState.config),
            __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(bootstrap),
          },
          server: {
            host: '127.0.0.1',
            port: localWebState.port,
            strictPort: true,
            allowedHosts: [localWebState.site.hostname, '127.0.0.1'],
            fs: { strict: true },
            watch: { ignored: [...PRIVATE_WATCH_PATTERNS] },
          },
        };
      }

      if (envInfo.command === 'serve'
        && parsedManifest.hasWeb
        && (isWebCarrierTarget || !parsedManifest.hasDesktopCarrier)
        && activeEnv.NIMI_WEB_TLS_KEY
        && activeEnv.NIMI_WEB_TLS_CERT) {
        const { readWebDevelopment } = await import('./web-development.mjs');
        const { site, realm, config: source } = readWebDevelopment(parsedManifest, { env: activeEnv });
        const tlsFiles = [activeEnv.NIMI_WEB_TLS_KEY, activeEnv.NIMI_WEB_TLS_CERT].map((file) => path.resolve(resolvedRoot, file));
        realmDevState = { site, realm, config: { ...source, credentialMode }, tlsFiles };
        const { bootstrap } = buildServeShellBootstrap();
        return {
          define: {
            __NIMI_APP_WEB_CONFIG__: JSON.stringify(realmDevState.config),
            __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(bootstrap),
          },
          server: {
            host: activeEnv.NIMI_WEB_BIND_HOST || '127.0.0.1',
            port: Number(site.port || 443),
            strictPort: true,
            ...(userConfig?.server?.middlewareMode ? {} : { https: { key: readFileSync(tlsFiles[0]), cert: readFileSync(tlsFiles[1]) } }),
            fs: { strict: true },
            watch: { ignored: [...PRIVATE_WATCH_PATTERNS] },
          },
        };
      }

      if (standaloneWebBuild && activeEnv.NIMI_DEV_REALM) {
        const { readWebDevelopment } = await import('./web-development.mjs');
        standaloneConfig = { ...readWebDevelopment(parsedManifest, { env: activeEnv }).config, credentialMode };
      }
      const defaultBootstrap = envInfo.command === 'serve'
        ? buildServeShellBootstrap().bootstrap
        : standaloneWebBuild
          ? buildStandaloneShellBootstrap()
          : projectShellBootstrapFromManifest(parsedManifest, {
              carrier: isWebCarrierTarget
                ? 'hosted-web'
                : parsedManifest.isManagedWebOnly
                  ? 'managed-web'
                  : parsedManifest.hasNative
                    ? 'native'
                    : 'hosted-web',
            });

      return {
        base: userConfig?.base ?? './',
        cacheDir: userConfig?.cacheDir ?? '.vite',
        define: {
          ...(standaloneConfig ? { __NIMI_APP_WEB_CONFIG__: JSON.stringify(standaloneConfig) } : {}),
          __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(defaultBootstrap),
        },
        build: {
          outDir: resolvedOutDir,
          emptyOutDir: true,
        },
        server: {
          watch: { ignored: [...PRIVATE_WATCH_PATTERNS] },
        },
      };
    },

    configResolved(resolvedConfig) {
      if (typeof resolvedConfig?.base === 'string' && resolvedConfig.base.length > 0) {
        resolvedBase = resolvedConfig.base;
      }
    },

    async configureServer(server) {
      if (!parsedManifest) {
        parsedManifest = readManifestForRoot(resolvedRoot);
      }

      // Serve precompiled @nimiplatform/app-shell browser scripts on /__nimi/shell/dev/*.
      // Never serve /__nimi/tunnel-sw.js (single-track preload only).
      server.middlewares.use(createDevShellAssetMiddleware(resolvedRoot, options.shellDistDir));

      if (localWebState) {
        const { createLocalWebDevMiddleware } = await import('./web-local-dev.mjs');
        server.middlewares.use(createLocalWebDevMiddleware({
          root: resolvedRoot,
          publicDir: server.config?.publicDir,
          localWeb: localWebState,
          manifest: parsedManifest,
          env: activeEnv,
        }));
      } else if (realmDevState) {
        const { webOriginGuard, createCoordinationMiddleware } = await import('./web-development.mjs');
        server.middlewares.use(webOriginGuard(realmDevState.site));
        server.middlewares.use(createCoordinationMiddleware(
          realmDevState.site,
          realmDevState.realm,
          realmDevState.config,
          resolvedRoot,
          server.config?.publicDir,
          realmDevState.tlsFiles,
        ));
      }

      // Post-middleware: run after all App-owned API middleware and BEFORE Vite's SPA
      // HTML fallback so any unmatched /api/* request fails closed with 404.
      return () => {
        server.middlewares.use((req, res, next) => {
          const pathname = (req.url || '/').split('?')[0];
          if (pathname === '/api' || pathname.startsWith('/api/')) {
            res.writeHead(404, {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            });
            res.end(JSON.stringify({ reasonCode: 'NOT_FOUND', message: 'Not found.' }));
            return;
          }
          next();
        });
      };
    },

    transformIndexHtml(html) {
      if (options.injectShell === false) {
        return html;
      }
      if (!parsedManifest) {
        parsedManifest = readManifestForRoot(resolvedRoot);
      }
      if (resolvedCommand === 'build') {
        if (!standaloneWebBuild) {
          return html;
        }
        const bootstrap = buildStandaloneShellBootstrap();
        const headHtml = buildStandaloneInjectedHeadHtml(bootstrap, resolvedBase);
        return injectHeadTagsIntoHtml(html, headHtml);
      }
      if (resolvedCommand !== 'serve') {
        return html;
      }
      const { devCarrier, bootstrap } = buildServeShellBootstrap();
      const includeShellModule = devCarrier !== 'native';
      const headHtml = buildDevInjectedHeadHtml(bootstrap, { includeShellModule });
      return injectHeadTagsIntoHtml(html, headHtml);
    },

    resolveId(source) {
      if (
        blockAppShellRuntime
        && (source === '@nimiplatform/app-shell/runtime' || source.startsWith('@nimiplatform/app-shell/runtime/'))
      ) {
        throw new Error(
          `Importing "${source}" is forbidden in Web / managed-web builds (shell runtime is host-injected; use @nimiplatform/app-shell).`,
        );
      }
      return null;
    },

    generateBundle() {
      if (hostedReleaseConfig?.plugins?.[0]?.generateBundle) {
        hostedReleaseConfig.plugins[0].generateBundle.call(this);
        return;
      }
      if (standaloneWebBuild && options.injectShell !== false) {
        emitStandaloneShellAssets(this, {
          root: resolvedRoot,
          shellDistDir: options.shellDistDir,
          includePreload: parsedManifest?.remote_access?.mode === 'pc-app-tunnel',
        });
      }
    },

    async writeBundle(writeOptions) {
      if (hostedReleaseConfig && activeEnv.NIMI_WEB_ARCHIVE) {
        if (!writeOptions.dir) {
          throw new Error('Hosted Web packaging requires one static output directory.');
        }
        await packHostedWeb(writeOptions.dir, activeEnv.NIMI_WEB_ARCHIVE, { root: resolvedRoot });
      }
    },
  };
}

export {
  DEV_SHELL_PREFIX,
  DEV_SHELL_JS_PATH,
  DEV_SHELL_PRELOAD_PATH,
  DEV_PREVIEW_SANDBOX_PATH,
  STANDALONE_SHELL_JS_FILE,
  STANDALONE_SHELL_PRELOAD_FILE,
  parseAppManifestV2,
  projectShellBootstrapFromManifest,
};
