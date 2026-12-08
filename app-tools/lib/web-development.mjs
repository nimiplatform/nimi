// @nimi-authority: rule.nimi.platform.app-ecosystem.scaffold-web-carrier
import { isAppId, isClientId } from './app-identifiers.mjs';
import { parseAppManifestV2, projectShellBootstrapFromManifest } from './app-manifest-v2.mjs';
import { assertPublishedNimiDependencies, hostedWebViteConfig } from './hosted-web-release.mjs';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  handleNimiWebCoordination,
  isWebCoordinationPath as isCoordinationPath,
  validateWebCredentialMode,
} from './web-coordination.mjs';
import { resolveDevelopmentRealm } from './development-environment.mjs';
import { readLocalWebDevelopment } from './web-server.mjs';
import {
  buildDevInjectedHeadHtml,
  createDevShellAssetMiddleware,
  injectHeadTagsIntoHtml,
  resolveAppShellBrowserDir,
  serializeSafeJsonForScript,
} from './vite-plugin.mjs';
export {
  DEV_SHELL_JS_PATH,
  DEV_SHELL_PRELOAD_PATH,
  DEV_SHELL_PREFIX,
  buildDevInjectedHeadHtml,
  nimiAppVitePlugin,
  resolveAppShellBrowserDir,
  serializeSafeJsonForScript,
} from './vite-plugin.mjs';

export {
  createNimiLocalWebDevServer, deterministicLocalWebPort, normalizeLocalWebHost,
  parseLocalWebPort, readLocalWebDevelopment, resolveLocalWebDevOrigin,
} from './web-server.mjs';

const privateDirectories = ['**/.nimi/local', '**/.local', '**/.tmp'];
const privateWatchPaths = privateDirectories.flatMap(pattern => [pattern, pattern + '/**']);
const STANDALONE_SHELL_JS_FILE = '__nimi/shell/standalone/shell.js';
const STANDALONE_SHELL_PRELOAD_FILE = '__nimi/shell/standalone/shell-preload.js';

function resolveStandaloneShellAssetUrl(base, assetFileName) {
  const normalizedBase = typeof base === 'string' && base.length > 0 ? base : '/';
  if (normalizedBase === './' || normalizedBase === '.') {
    return `./${assetFileName}`;
  }
  const prefix = normalizedBase.endsWith('/') ? normalizedBase : `${normalizedBase}/`;
  return `${prefix}${assetFileName}`;
}

function buildStandaloneInjectedHeadHtml(bootstrap, base) {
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

function createNimiWebShellPlugin({ root, manifest, config, serve, localDev = false }) {
  let resolvedBase = '/';
  const bootstrap = projectShellBootstrapFromManifest(manifest, {
    ...config,
    ...(localDev ? { localDev: true } : {}),
    carrier: 'hosted-web',
    ...(serve ? { shellVersion: 'dev' } : {}),
  });
  return {
    name: 'nimi-web-shell',
    configResolved(resolvedConfig) {
      if (typeof resolvedConfig?.base === 'string' && resolvedConfig.base.length > 0) {
        resolvedBase = resolvedConfig.base;
      }
    },
    ...(serve
      ? {
          configureServer(server) {
            server.middlewares.use(createDevShellAssetMiddleware(root));
          },
        }
      : {
          generateBundle() {
            const shellDir = resolveAppShellBrowserDir(root);
            if (!shellDir) {
              throw new Error(
                'Standalone Web build requires @nimiplatform/app-shell browser bundle (shell.js not found).',
              );
            }
            this.emitFile({
              type: 'asset',
              fileName: STANDALONE_SHELL_JS_FILE,
              source: readFileSync(path.join(shellDir, 'shell.js')),
            });
            if (bootstrap.remoteAccess?.mode === 'pc-app-tunnel') {
              const preloadPath = path.join(shellDir, 'shell-preload.js');
              if (!existsSync(preloadPath)) {
                throw new Error(
                  'Standalone Web build with remote_access.mode=pc-app-tunnel requires @nimiplatform/app-shell shell-preload.js.',
                );
              }
              this.emitFile({
                type: 'asset',
                fileName: STANDALONE_SHELL_PRELOAD_FILE,
                source: readFileSync(preloadPath),
              });
            }
          },
        }),
    resolveId(source) {
      if (
        source === '@nimiplatform/app-shell/runtime'
        || source.startsWith('@nimiplatform/app-shell/runtime/')
      ) {
        throw new Error(
          `Importing "${source}" is forbidden in Web builds (shell runtime is host-injected; use @nimiplatform/app-shell).`,
        );
      }
      return null;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const headHtml = serve
          ? buildDevInjectedHeadHtml(bootstrap, { includeShellModule: true })
          : buildStandaloneInjectedHeadHtml(bootstrap, resolvedBase);
        return injectHeadTagsIntoHtml(html, headHtml);
      },
    },
  };
}

function exactOrigin(value, label, requireHttps = false) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} must be an exact origin.`); }
  if (url.origin !== value || url.username || url.password
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && !requireHttps && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error(`${label} requires HTTPS (HTTP is allowed only for loopback coordination).`);
  }
  return url;
}

function readWebSource(appId, web, release = false) {
  const site = exactOrigin(web.origin, 'Web origin', true);
  const official = exactOrigin(web.official_web_url, 'Official Web URL', release);
  if (release && [site, official].some(url => /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/u.test(url.hostname))) {
    throw new Error('Web release requires deployed HTTPS origins.');
  }
  if (site.hostname === official.hostname) throw new Error('Use different hostnames for the App and official sign-in; ports do not isolate cookies.');
  const callback = new URL(web.redirect_uri);
  if (callback.origin !== site.origin || callback.username || callback.password || callback.search || callback.hash || callback.href !== web.redirect_uri) {
    throw new Error('Web callback must be an exact URL on the configured HTTPS App origin.');
  }
  if (!isAppId(appId)) throw new Error('Invalid Web app_id.');
  if (!isClientId(web.client_id)) throw new Error('Invalid Web client_id.');
  if (typeof web.realm_environment_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(web.realm_environment_id)) throw new Error('Invalid Web realm_environment_id.');
  return { site, official, config: Object.freeze({
    appId, clientId: web.client_id, realmEnvironmentId: web.realm_environment_id,
    officialWebBaseUrl: official.origin, realmBaseUrl: site.origin, redirectUri: callback.href,
  }) };
}

export function readWebDevelopment(manifest, options = {}) {
  const declaration = manifest?.local_development?.web;
  if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) throw new Error('Declare local_development.web in nimi.app.yaml.');
  const selected = resolveDevelopmentRealm(options.realm, options.env);
  const sourceInput = selected.name === 'official' ? declaration : declaration.local;
  if (!sourceInput || typeof sourceInput !== 'object' || Array.isArray(sourceInput)) throw new Error('Declare local_development.web.local for local Realm development.');
  const web = { realm_url: selected.apiOrigin, official_web_url: selected.webOrigin, realm_environment_id: selected.environmentId, ...sourceInput, command: declaration.command };
  if (!web.origin || !web.redirect_uri || !web.client_id) throw new Error(`Configure the exact registered ${selected.name} Web origin, redirect_uri and client_id in nimi.app.yaml; a scaffold is not source admission.`);
  if (selected.name === 'official' && (web.realm_url !== selected.apiOrigin || web.official_web_url !== selected.webOrigin || web.realm_environment_id !== selected.environmentId)) {
    throw new Error('Official Web development must use official Realm configuration; select --realm local for local inputs.');
  }
  const source = readWebSource(manifest.app_id, web);
  const realm = exactOrigin(web.realm_url, 'Realm URL');
  const match = typeof web.command === 'string' && /^pnpm run ([A-Za-z0-9][A-Za-z0-9:_.-]*)$/u.exec(web.command);
  if (!match) throw new Error('Web command must name an App-owned pnpm script.');
  return Object.freeze({ ...source, realm, command: web.command, script: match[1] });
}

export function isWebCoordinationPath(method, url) {
  return isCoordinationPath(method, url.split('?')[0]);
}

export function webOriginGuard(site) {
  return (request, response, next) => {
    const h1 = request.headers.host;
    const host = request.headers[':authority'] ?? h1;
    if (typeof host !== 'string' || host.toLowerCase() !== site.host
      || (h1 !== undefined && (typeof h1 !== 'string' || h1.toLowerCase() !== site.host))) {
      response.writeHead(421, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      response.end('Use the configured App origin.'); return;
    }
    if (request.url?.startsWith('/api/') && !isWebCoordinationPath(request.method, request.url)) {
      response.writeHead(404); response.end(); return;
    }
    next();
  };
}

function writeResponseHeaders(res, result) {
  const headers = {};
  for (const [key, value] of result.headers.entries()) {
    if (key.toLowerCase() === 'set-cookie') continue;
    headers[key] = value;
  }
  const cookies = typeof result.headers.getSetCookie === 'function' ? result.headers.getSetCookie() : [];
  if (cookies.length > 0) headers['set-cookie'] = cookies;
  res.writeHead(result.status, headers);
}

export function isSensitiveDevPath(filePath, root, publicDir, tlsFiles = []) {
  const normalized = filePath.toLowerCase();
  if (/(?:^|\/)(?:\.nimi\/local|\.local|\.tmp|\.git)(?:\/|$)/iu.test(normalized)) return true;
  const basename = path.posix.basename(normalized);
  if (basename === '.env' || basename.startsWith('.env.') || /\.(?:crt|pem|key|p12|pfx|cer|der)$/iu.test(basename)) {
    return true;
  }
  const fsTarget = normalized.startsWith('/@fs/') ? normalized.slice(4) : null;
  for (const tlsFile of tlsFiles) {
    const posixTls = tlsFile.split(path.sep).join('/').toLowerCase();
    if (fsTarget && (fsTarget === posixTls || fsTarget === '/' + posixTls)) return true;
    for (const baseDir of [root, publicDir].filter(Boolean)) {
      const rel = path.relative(baseDir, tlsFile).split(path.sep).join('/').toLowerCase();
      if (!rel.startsWith('../') && ('/' + rel) === normalized) return true;
    }
  }
  return false;
}

export function createCoordinationMiddleware(site, realm, config, root, publicDir, tlsFiles) {
  const env = {
    NIMI_WEB_ORIGIN: site.origin, NIMI_REALM_URL: realm.origin, NIMI_WEB_APP_ID: config.appId,
    NIMI_WEB_CLIENT_ID: config.clientId, NIMI_WEB_REDIRECT_URI: config.redirectUri,
    NIMI_WEB_REALM_ENVIRONMENT_ID: config.realmEnvironmentId,
  };
  return async (req, res, next) => {
    if (!req.url?.startsWith('/api/')) {
      let file;
      try { file = decodeURIComponent(new URL(req.url, site).pathname).replaceAll('\\', '/'); }
      catch { res.writeHead(400, { 'Cache-Control': 'no-store' }); res.end(); return; }
      if (isSensitiveDevPath(file, root, publicDir, tlsFiles)) {
        res.writeHead(403, { 'Cache-Control': 'no-store' }); res.end(); return;
      }
      delete req.headers.cookie;
      next();
      return;
    }
    try {
      const headers = new Headers();
      for (const name of ['accept', 'authorization', 'content-type', 'cookie', 'origin', 'sec-fetch-site', 'x-nimi-expected-context-id']) {
        const value = req.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      const request = new Request(new URL(req.url, site), {
        method: req.method, headers, ...(req.method === 'POST' ? { body: req, duplex: 'half' } : {}),
      });
      const result = await handleNimiWebCoordination({ request, env, allowLoopbackRealm: true });
      const body = await result.arrayBuffer();
      writeResponseHeaders(res, result);
      res.end(Buffer.from(body));
    } catch {
      res.writeHead(502, { 'Cache-Control': 'no-store' });
      res.end('Web coordination is unavailable.');
    }
  };
}

/** Vite configuration for a declared source. Release hosting owns the same
 * bounded coordination routes independently of the development server. */
export function nimiWebViteConfig({ root, env = process.env, serve = true, release = false, credentialMode, outDir }) {
  validateWebCredentialMode(credentialMode);
  const mode = credentialMode ? { credentialMode } : {};
  const manifest = parseAppManifestV2(readFileSync(path.join(root, 'nimi.app.yaml'), 'utf8'));
  if (release) {
    if (env.NIMI_WEB_LOCAL_DEV === '1') {
      throw new Error('Local Web development mode (NIMI_WEB_LOCAL_DEV=1) is not allowed in Web release builds.');
    }
    if (serve) throw new Error('Web release configuration requires a build.');
    assertPublishedNimiDependencies(root);
    if (manifest.public_slug) {
      return hostedWebViteConfig(manifest, env, credentialMode, {
        root,
        ...(outDir !== undefined ? { outDir } : {}),
      });
    }
    const required = key => {
      const value = env[key];
      if (typeof value !== 'string' || !value || value !== value.trim()) throw new Error(`Set ${key} for the Web release.`);
      return value;
    };
    const { config } = readWebSource(manifest.app_id, {
      origin: required('NIMI_WEB_ORIGIN'),
      redirect_uri: required('NIMI_WEB_REDIRECT_URI'),
      client_id: required('NIMI_WEB_CLIENT_ID'),
      realm_environment_id: required('NIMI_WEB_REALM_ENVIRONMENT_ID'),
      official_web_url: required('NIMI_WEB_OFFICIAL_WEB_URL'),
    }, true);
    const mergedConfig = { ...config, ...mode };
    return {
      define: { __NIMI_APP_WEB_CONFIG__: JSON.stringify(mergedConfig) },
      plugins: [createNimiWebShellPlugin({ root, manifest, config: mergedConfig, serve: false })],
    };
  }
  if (env.NIMI_WEB_LOCAL_DEV === '1') {
    if (!serve) {
      throw new Error('Local Web development mode (NIMI_WEB_LOCAL_DEV=1) requires Vite serve mode.');
    }
    const localWeb = readLocalWebDevelopment(manifest, { root, env });
    const define = { __NIMI_APP_WEB_CONFIG__: JSON.stringify(localWeb.config) };
    return {
      define,
      server: {
        host: '127.0.0.1',
        port: localWeb.port,
        strictPort: true,
        allowedHosts: [localWeb.site.hostname, '127.0.0.1'],
        fs: { strict: true },
        watch: { ignored: privateWatchPaths, exclude: privateWatchPaths },
      },
      plugins: [
        {
          name: 'nimi-web-local-dev',
          enforce: 'pre',
          async configureServer(server) {
            const { createLocalWebDevMiddleware, createUnmatchedApiFallbackMiddleware } = await import('./web-local-dev.mjs');
            server.middlewares.use(createLocalWebDevMiddleware({
              root,
              publicDir: server.config?.publicDir,
              localWeb,
              manifest,
              env,
            }));
            return () => {
              server.middlewares.use(createUnmatchedApiFallbackMiddleware());
            };
          },
        },
        createNimiWebShellPlugin({ root, manifest, config: localWeb.config, serve: true, localDev: true }),
      ],
    };
  }
  const { site, realm, config: source } = readWebDevelopment(manifest, { env });
  const config = { ...source, ...mode };
  const define = { __NIMI_APP_WEB_CONFIG__: JSON.stringify(config) };
  if (!serve) {
    return manifest.public_slug
      ? { define }
      : {
          define,
          plugins: [createNimiWebShellPlugin({ root, manifest, config, serve: false })],
        };
  }
  if (!env.NIMI_WEB_TLS_KEY || !env.NIMI_WEB_TLS_CERT) throw new Error('Set NIMI_WEB_TLS_KEY and NIMI_WEB_TLS_CERT to browser-trusted certificate files.');
  const tlsFiles = [env.NIMI_WEB_TLS_KEY, env.NIMI_WEB_TLS_CERT].map(file => path.resolve(root, file));
  return {
    define,
    server: {
      host: env.NIMI_WEB_BIND_HOST || '127.0.0.1', port: Number(site.port || 443), strictPort: true,
      https: { key: readFileSync(tlsFiles[0]), cert: readFileSync(tlsFiles[1]) },
      fs: { strict: true },
      watch: { ignored: privateWatchPaths, exclude: privateWatchPaths },
    },
    plugins: [
      {
        name: 'nimi-web-origin',
        enforce: 'pre',
        configureServer(server) {
          server.middlewares.use(webOriginGuard(site));
          server.middlewares.use(createCoordinationMiddleware(site, realm, config, root, server.config?.publicDir, tlsFiles));
        },
      },
      createNimiWebShellPlugin({ root, manifest, config, serve: true }),
    ],
  };
}
