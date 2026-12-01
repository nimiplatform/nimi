import { readFileSync } from 'node:fs';
import { webOriginGuard } from '@nimiplatform/app-tools/web';
import { handleNimiWebCoordination } from '@nimiplatform/app-tools/web/coordination';

function origin(value, name) {
  const url = new URL(value);
  if (url.origin !== value || url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new Error(`${name} must be an exact HTTP(S) origin.`);
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error(`${name} requires HTTPS outside loopback.`);
  return url;
}

export function writeCoordinationResponseHeaders(res, result) {
  const headers = {};
  for (const [key, value] of result.headers.entries()) {
    if (key.toLowerCase() === 'set-cookie') continue;
    headers[key] = value;
  }
  const cookies = typeof result.headers.getSetCookie === 'function' ? result.headers.getSetCookie() : [];
  if (cookies.length > 0) headers['set-cookie'] = cookies;
  res.writeHead(result.status, headers);
}

export function labWebDevelopment(env, read = readFileSync) {
  const site = origin(env.NIMI_LAB_WEB_ORIGIN || 'https://lab.localhost:4468', 'NIMI_LAB_WEB_ORIGIN');
  if (site.protocol !== 'https:') throw new Error('Lab Web Runtime access requires HTTPS.');
  const realm = origin(env.NIMI_REALM_URL || 'http://127.0.0.1:3002', 'NIMI_REALM_URL');
  if (env.VITE_NIMI_OFFICIAL_WEB_URL) {
    const official = origin(env.VITE_NIMI_OFFICIAL_WEB_URL, 'VITE_NIMI_OFFICIAL_WEB_URL');
    if (official.hostname === site.hostname) throw new Error('Lab and official sign-in require different hostnames. Ports do not isolate cookies.');
  }
  if (!env.NIMI_LAB_WEB_TLS_KEY || !env.NIMI_LAB_WEB_TLS_CERT) throw new Error('Set NIMI_LAB_WEB_TLS_KEY and NIMI_LAB_WEB_TLS_CERT to browser-trusted certificate files.');
  const coordination = {
    NIMI_WEB_ORIGIN: site.origin, NIMI_REALM_URL: realm.origin,
    NIMI_WEB_APP_ID: 'nimi.lab', NIMI_WEB_CLIENT_ID: env.VITE_NIMI_LAB_WEB_CLIENT_ID,
    NIMI_WEB_REDIRECT_URI: new URL('/', site).href,
    NIMI_WEB_REALM_ENVIRONMENT_ID: env.VITE_NIMI_REALM_ENVIRONMENT_ID,
  };
  return {
    origin: site,
    server: {
      host: env.NIMI_LAB_WEB_BIND_HOST || '127.0.0.1', port: Number(site.port || 443), strictPort: true,
      https: { key: read(env.NIMI_LAB_WEB_TLS_KEY), cert: read(env.NIMI_LAB_WEB_TLS_CERT) },
    },
    plugin: { name: 'lab-web-coordination', enforce: 'pre', configureServer(server) {
      server.middlewares.use(webOriginGuard(site));
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) { delete req.headers.cookie; next(); return; }
        try {
          const headers = new Headers();
          for (const [name, value] of Object.entries(req.headers)) {
            if (!name.startsWith(':') && typeof value === 'string') headers.set(name, value);
          }
          const request = new Request(new URL(req.url, site), {
            method: req.method, headers, ...(req.method === 'POST' ? { body: req, duplex: 'half' } : {}),
          });
          const result = await handleNimiWebCoordination({ request, env: coordination, allowLoopbackRealm: true });
          const body = await result.arrayBuffer();
          writeCoordinationResponseHeaders(res, result);
          res.end(Buffer.from(body));
        } catch { res.writeHead(502, { 'cache-control': 'no-store' }); res.end(); }
      });
    } },
  };
}
