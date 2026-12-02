// @nimi-authority: rule.nimi.platform.app-ecosystem.scaffold-web-carrier
import { createHash } from 'node:crypto';
import { isAppId, isClientId } from './app-identifiers.mjs';
import { hostedWebViteConfig } from './hosted-web-release.mjs';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  handleNimiWebCoordination,
  isWebCoordinationPath as isCoordinationPath,
  validateWebCredentialMode,
} from './web-coordination.mjs';
import { resolveDevelopmentRealm } from './development-environment.mjs';

const privateDirectories = ['**/.nimi/local', '**/.local', '**/.tmp'];
const privateWatchPaths = privateDirectories.flatMap(pattern => [pattern, pattern + '/**']);
const PUBLIC_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u;
const LOCAL_WEB_PORT_MIN = 4400;
const LOCAL_WEB_PORT_RANGE = 600; // 4400..4999 inclusive

export function normalizeLocalWebHost(appId, publicSlug, root = process.cwd()) {
  if (!isAppId(appId)) throw new Error('Invalid Web app_id.');
  if (publicSlug !== undefined && publicSlug !== null && publicSlug !== '') {
    if (typeof publicSlug !== 'string' || publicSlug.length > 63 || !PUBLIC_SLUG_PATTERN.test(publicSlug)) {
      throw new Error('Invalid Web public_slug.');
    }
  }
  const normalized = publicSlug || appId.replaceAll('.', '-');
  // Cookies are scoped to a hostname, regardless of the port a checkout uses.
  const suffix = createHash('sha256').update(appId).update('\0').update(realpathSync(root)).digest('hex').slice(0, 16);
  const prefix = normalized.slice(0, 63 - 1 - suffix.length).replace(/-+$/u, '');
  return `${prefix}-${suffix}`;
}

export function deterministicLocalWebPort(appId) {
  if (!isAppId(appId)) throw new Error('Invalid Web app_id.');
  const digest = createHash('sha256').update(appId).digest();
  return LOCAL_WEB_PORT_MIN + (digest.readUInt32BE(0) % LOCAL_WEB_PORT_RANGE);
}

export function parseLocalWebPort(value, label = '--port') {
  const raw = typeof value === 'number' ? String(value) : value;
  if (typeof raw !== 'string' || raw.trim() !== raw || !/^[1-9][0-9]*$/u.test(raw)) {
    throw new Error(`${label} must be an integer port between 1024 and 65535.`);
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`${label} must be an integer port between 1024 and 65535.`);
  }
  return port;
}

export function resolveLocalWebDevOrigin(manifest, options = {}) {
  const appId = manifest?.app_id;
  const host = normalizeLocalWebHost(appId, manifest?.public_slug, options.root);
  let port;
  if (options.port !== undefined && options.port !== null && options.port !== '') {
    port = parseLocalWebPort(options.port, '--port');
  } else if (options.env?.NIMI_WEB_LOCAL_DEV_PORT !== undefined && options.env.NIMI_WEB_LOCAL_DEV_PORT !== '') {
    port = parseLocalWebPort(options.env.NIMI_WEB_LOCAL_DEV_PORT, 'NIMI_WEB_LOCAL_DEV_PORT');
  } else {
    const manifestPort = manifest?.local_development?.web?.local_port;
    if (manifestPort !== undefined && manifestPort !== null && manifestPort !== '') {
      port = parseLocalWebPort(manifestPort, 'local_development.web.local_port');
    } else {
      port = deterministicLocalWebPort(appId);
    }
  }
  const site = new URL(`http://${host}.localhost:${port}`);
  const official = new URL(`http://127.0.0.1:${port}`);
  const redirectUri = `${site.origin}/`;
  const clientId = `local-dev.${host}`;
  const config = Object.freeze({
    credentialMode: 'same-origin-cookie',
    localDev: true,
    appId,
    clientId,
    realmEnvironmentId: 'local-dev',
    officialWebBaseUrl: official.origin,
    realmBaseUrl: site.origin,
    redirectUri,
  });
  return Object.freeze({ host, port, site, official, config });
}

export function readLocalWebDevelopment(manifest, options = {}) {
  const declaration = manifest?.local_development?.web;
  if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
    throw new Error('Declare local_development.web in nimi.app.yaml.');
  }
  const match = typeof declaration.command === 'string'
    && /^pnpm run ([A-Za-z0-9][A-Za-z0-9:_.-]*)$/u.exec(declaration.command);
  if (!match) throw new Error('Web command must name an App-owned pnpm script.');
  const resolved = resolveLocalWebDevOrigin(manifest, options);
  return Object.freeze({ ...resolved, command: declaration.command, script: match[1] });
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

function coordinationMiddleware(site, realm, config, root, publicDir, tlsFiles) {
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

/** Attach the supervised loopback carrier before an App-owned Node renderer. */
export async function createNimiLocalWebDevServer({ root, publicDir }) {
  const env = process.env;
  if (env.NODE_ENV === 'production' || env.NIMI_WEB_LOCAL_DEV !== '1' ||
      !env.NIMI_WEB_LOCAL_DEV_RUN_ID || !env.NIMI_WEB_LOCAL_DEV_REGISTRATION_HANDLE ||
      !env.NIMI_WEB_LOCAL_DEV_PORT || !env.NIMI_WEB_LOCAL_DEV_ORIGIN) {
    throw new Error('Start this development server with nimi-app dev --platform web.');
  }
  const projectRoot = realpathSync(root);
  const manifest = parseYaml(readFileSync(path.join(projectRoot, 'nimi.app.yaml'), 'utf8'));
  const localWeb = readLocalWebDevelopment(manifest, { root: projectRoot, env });
  if (localWeb.site.origin !== env.NIMI_WEB_LOCAL_DEV_ORIGIN) {
    throw new Error('The development server project does not match the supervised Web origin.');
  }
  const { createDesktopWebBridgeClient, createLocalWebDevMiddleware } = await import('./web-local-dev.mjs');
  const bridge = createDesktopWebBridgeClient({ descriptorPath: env.NIMI_WEB_LOCAL_DEV_PRESENCE_PATH || undefined });
  const status = await bridge.getWebStatus(env.NIMI_WEB_LOCAL_DEV_RUN_ID);
  if (!status.active || !status.developerMode || !status.account || status.app?.appId !== manifest.app_id) {
    throw new Error('A signed-in Nimi Home must supervise this Web project with Developer Mode enabled.');
  }
  const handle = createLocalWebDevMiddleware({ root: projectRoot, publicDir, localWeb, manifest, env, bridge });
  const host = '127.0.0.1';
  return Object.freeze({
    host,
    port: localWeb.port,
    config: localWeb.config,
    middleware(req, res, next) {
      if (req.socket.localAddress !== host || req.socket.remoteAddress !== host || req.socket.localPort !== localWeb.port) {
        res.writeHead(403, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      handle(req, res, next);
    },
  });
}

/** Vite configuration for a declared source. Release hosting owns the same
 * bounded coordination routes independently of the development server. */
export function nimiWebViteConfig({ root, env = process.env, serve = true, release = false, credentialMode }) {
  validateWebCredentialMode(credentialMode);
  const mode = credentialMode ? { credentialMode } : {};
  const manifest = parseYaml(readFileSync(path.join(root, 'nimi.app.yaml'), 'utf8'));
  if (release) {
    if (env.NIMI_WEB_LOCAL_DEV === '1') {
      throw new Error('Local Web development mode (NIMI_WEB_LOCAL_DEV=1) is not allowed in Web release builds.');
    }
    if (serve) throw new Error('Web release configuration requires a build.');
    if (Object.hasOwn(manifest, 'public_slug')) return hostedWebViteConfig(manifest, env, credentialMode);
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
    return { define: { __NIMI_APP_WEB_CONFIG__: JSON.stringify({ ...config, ...mode }) } };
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
      plugins: [{
        name: 'nimi-web-local-dev',
        enforce: 'pre',
        async configureServer(server) {
          const { createLocalWebDevMiddleware } = await import('./web-local-dev.mjs');
          server.middlewares.use(createLocalWebDevMiddleware({
            root,
            publicDir: server.config?.publicDir,
            localWeb,
            manifest,
            env,
          }));
        },
      }],
    };
  }
  const { site, realm, config: source } = readWebDevelopment(manifest, { env });
  const config = { ...source, ...mode };
  const define = { __NIMI_APP_WEB_CONFIG__: JSON.stringify(config) };
  if (!serve) return { define };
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
    plugins: [{ name: 'nimi-web-origin', enforce: 'pre', configureServer(server) {
      server.middlewares.use(webOriginGuard(site));
      server.middlewares.use(coordinationMiddleware(site, realm, config, root, server.config?.publicDir, tlsFiles));
    } }],
  };
}
