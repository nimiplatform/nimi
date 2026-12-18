import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  DEV_PREVIEW_SANDBOX_PATH,
  buildPreviewSandboxHeaders,
  buildPreviewSandboxHtml,
} from './hosted-web-sandbox.mjs';

export const DEV_SHELL_PREFIX = '/__nimi/shell/dev/';
export const DEV_SHELL_JS_PATH = DEV_SHELL_PREFIX + 'shell.js';
export const DEV_SHELL_PRELOAD_PATH = DEV_SHELL_PREFIX + 'shell-preload.js';
export const DEV_AGENT_CENTER_PATH = DEV_SHELL_PREFIX + 'agent-center.js';
export const CROSS_ORIGIN_ISOLATION_HEADERS = Object.freeze({
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

export function resolveAppShellBrowserDirFrom(baseFile) {
  let entry;
  try {
    entry = createRequire(baseFile).resolve('@nimiplatform/app-shell');
  } catch {
    return null;
  }
  const dir = path.join(path.dirname(entry), 'browser');
  return statSync(path.join(dir, 'shell.js'), { throwIfNoEntry: false })?.isFile() ? dir : null;
}

export function resolveAppShellBrowserDir(root, explicitDir) {
  if (explicitDir) {
    const dir = path.resolve(explicitDir);
    if (statSync(path.join(dir, 'shell.js'), { throwIfNoEntry: false })?.isFile()) return dir;
  }
  return (root && resolveAppShellBrowserDirFrom(path.resolve(root, 'package.json')))
    || resolveAppShellBrowserDirFrom(import.meta.url);
}

export function createDevShellAssetMiddleware(root, explicitDir, options = {}) {
  const shellDir = resolveAppShellBrowserDir(root, explicitDir);
  const crossOriginIsolation = options?.crossOriginIsolation === true;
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
    } else if (pathname === DEV_AGENT_CENTER_PATH) {
      targetFile = 'agent-center.js';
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
      ...(crossOriginIsolation ? CROSS_ORIGIN_ISOLATION_HEADERS : {}),
      'X-Nimi-Shell-Version': 'dev',
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(bytes);
    }
  };
}
