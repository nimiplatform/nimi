import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { createDevShellAssetMiddleware } from './web-shell-assets.mjs';
import { isAppId } from './app-identifiers.mjs';

const PUBLIC_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u;
const LOCAL_WEB_PORT_MIN = 4400;
const LOCAL_WEB_PORT_RANGE = 600; // 4400..4999 inclusive
const TRUE_LOOPBACK_SOCKET_ADDRESSES = new Set([
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::ffff:7f00:0001',
]);

function isTrueLoopbackSocketAddress(address) {
  return typeof address === 'string' && TRUE_LOOPBACK_SOCKET_ADDRESSES.has(address.toLowerCase());
}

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
  const serveAssets = createDevShellAssetMiddleware(projectRoot, undefined, {
    crossOriginIsolation: manifest?.cross_origin_isolation === true,
  });
  const handle = createLocalWebDevMiddleware({ root: projectRoot, publicDir, localWeb, manifest, env, bridge });
  const host = '127.0.0.1';
  return Object.freeze({
    host,
    port: localWeb.port,
    config: localWeb.config,
    middleware(req, res, next) {
      if (
        !isTrueLoopbackSocketAddress(req.socket?.localAddress)
        || !isTrueLoopbackSocketAddress(req.socket?.remoteAddress)
        || req.socket?.localPort !== localWeb.port
      ) {
        res.writeHead(403, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      serveAssets(req, res, () => handle(req, res, next));
    },
  });
}
