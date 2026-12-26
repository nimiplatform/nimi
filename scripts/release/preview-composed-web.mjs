#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const MIME_BY_EXT = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.m4a': 'audio/mp4',
  '.md': 'text/markdown; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

function contentTypeFor(filePath) {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function etagForStat(stat, bytes) {
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  return `"${hash}"`;
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const norm = (v) => v.trim().replace(/^W\//u, '');
  const target = norm(etag);
  return ifNoneMatch.split(',').some((item) => item.trim() === '*' || norm(item) === target);
}

export function createLocalAssetsBinding(distDir) {
  const root = path.resolve(distDir);
  return {
    async fetch(request) {
      const url = new URL(request.url);
      let decoded;
      try {
        decoded = decodeURIComponent(url.pathname);
      } catch {
        return new Response('Bad request', { status: 400 });
      }
      if (
        decoded === '/_worker.js' ||
        decoded === '/_headers' ||
        decoded === '/_routes.json' ||
        decoded === '/_redirects'
      ) {
        return new Response('Not found', { status: 404 });
      }
      const rel = decoded.replace(/^\/+/u, '');
      const candidate = path.resolve(root, rel || 'index.html');
      if (candidate !== root && !candidate.startsWith(root + path.sep)) {
        return new Response('Not found', { status: 404 });
      }
      let filePath = candidate;
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      } else if (!fs.existsSync(filePath) && fs.existsSync(`${filePath}.html`)) {
        filePath = `${filePath}.html`;
      }
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return new Response('Not found', { status: 404 });
      }

      const stat = fs.statSync(filePath);
      const bytes = fs.readFileSync(filePath);
      const etag = etagForStat(stat, bytes);
      const headers = new Headers({
        'Content-Type': contentTypeFor(filePath),
        ETag: etag,
        'Accept-Ranges': 'bytes',
      });

      const ifNoneMatch = request.headers.get('If-None-Match');
      if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
        return new Response(null, { status: 304, headers });
      }

      const rangeHeader = request.headers.get('Range');
      const ifRange = request.headers.get('If-Range');
      const allowRange = !ifRange || ifRange === etag;
      if (rangeHeader && allowRange) {
        const match = /^bytes=(\d*)-(\d*)$/iu.exec(rangeHeader.trim());
        if (match && (match[1] !== '' || match[2] !== '')) {
          const total = bytes.length;
          let start = match[1] === '' ? Math.max(0, total - Number(match[2])) : Number(match[1]);
          let end = match[1] === '' ? total - 1 : match[2] === '' ? total - 1 : Math.min(total - 1, Number(match[2]));
          if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
            headers.set('Content-Range', `bytes */${total}`);
            return new Response(null, { status: 416, headers });
          }
          const slice = bytes.subarray(start, end + 1);
          headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
          headers.set('Content-Length', String(slice.length));
          return new Response(request.method === 'HEAD' ? null : slice, { status: 206, headers });
        }
      }

      headers.set('Content-Length', String(bytes.length));
      return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers });
    },
  };
}

export async function startComposedPreviewServer({
  distDir = path.join(repoRoot, 'apps/web/dist-integrated'),
  host = '127.0.0.1',
  port = 4514,
  catalogOrigin = null,
  appHost = null,
} = {}) {
  const resolvedDist = path.resolve(distDir);
  const workerPath = path.join(resolvedDist, '_worker.js');
  assert(fs.existsSync(workerPath), `Composed _worker.js not found at ${workerPath}`);
  const assets = createLocalAssetsBinding(resolvedDist);
  // The catalog preview needs workerd's HTMLRewriter. Use Hosted Web's pinned emulator.
  let worker, runtime;
  if (appHost || catalogOrigin) {
    const { Miniflare, convertV4MiniflareOptions } = createRequire(path.join(repoRoot, 'apps/hosted-web/package.json'))('miniflare');
    runtime = new Miniflare(convertV4MiniflareOptions({
      workers: [{
        name: 'portal', modules: true, script: fs.readFileSync(workerPath, 'utf8'), compatibilityDate: '2026-08-01',
        serviceBindings: {
          ASSETS: (request) => assets.fetch(request),
          ...(appHost ? { APP_HOST: (request) => appHost.fetch(request) } : {}),
        },
        bindings: catalogOrigin ? { PREVIEW_CATALOG_ORIGIN: catalogOrigin } : {},
      }],
    }));
    worker = await runtime.getWorker('portal');
  } else {
    worker = (await import(`${pathToFileURL(workerPath).href}?t=${Date.now()}`)).default;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const originHost = req.headers.host || `${host}:${port}`;
      const forwardedProto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
      const reqUrl = new URL(req.url || '/', `${forwardedProto}://${originHost}`);
      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers)) {
        if (Array.isArray(val)) {
          for (const item of val) headers.append(key, item);
        } else if (typeof val === 'string') {
          headers.set(key, val);
        }
      }
      const method = req.method || 'GET';
      const webReq = new Request(reqUrl, { method, headers });
      const webRes = runtime ? await worker.fetch(webReq) : await worker.fetch(webReq, { ASSETS: assets });

      res.statusCode = webRes.status;
      if (typeof webRes.headers.getSetCookie === 'function') {
        const cookies = webRes.headers.getSetCookie();
        if (cookies.length > 0) res.setHeader('set-cookie', cookies);
      }
      for (const [k, v] of webRes.headers.entries()) {
        if (k.toLowerCase() === 'set-cookie') continue;
        res.setHeader(k, v);
      }
      if (!webRes.body || method === 'HEAD') {
        res.end();
        return;
      }
      const buf = Buffer.from(await webRes.arrayBuffer());
      res.end(buf);
    } catch (error) {
      res.statusCode = 500;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end(`Preview worker error: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  return {
    server,
    port: actualPort,
    origin: `http://${host}:${actualPort}`,
    close: async () => {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await runtime?.dispose();
    },
  };
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: {
      dist: { type: 'string', default: path.join(repoRoot, 'apps/web/dist-integrated') },
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '4514' },
      'catalog-origin': { type: 'string' },
    },
  });

  const handle = await startComposedPreviewServer({
    distDir: values.dist,
    host: values.host,
    port: Number(values.port),
    catalogOrigin: values['catalog-origin'] || null,
  });
  console.log(`Composed nimi.ai portal preview listening at ${handle.origin}`);
  console.log(`Serving composed directory: ${path.resolve(values.dist)}`);
  if (values['catalog-origin']) {
    console.log(`Read-only /.well-known/nimi-apps* upstream: ${values['catalog-origin']}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
