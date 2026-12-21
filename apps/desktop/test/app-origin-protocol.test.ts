import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createDesktopAppOriginProtocol,
  desktopRendererOrigin,
} from '../src-electron/app-origin-protocol.js';

const roots: string[] = [];
test.after(async () => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-app-origin-'));
  roots.push(root);
  const desktop = path.join(root, 'desktop');
  await mkdir(desktop);
  await writeFile(path.join(desktop, 'index.html'), '<main>desktop</main>');
  return { desktop };
}

function protocolCapture() {
  let handler: ((request: Request) => Promise<Response>) | null = null;
  return {
    protocol: {
      handle: async (_scheme: string, next: (request: Request) => Promise<Response>) => { handler = next; },
    },
    handler: () => {
      if (!handler) throw new Error('protocol handler was not registered');
      return handler;
    },
  };
}

test('packaged Desktop protocol projects the custom renderer origin used by Electron', () => {
  assert.equal(desktopRendererOrigin('nimi-app://desktop/index.html'), 'nimi-app://desktop');
  assert.equal(desktopRendererOrigin('https://127.0.0.1:1420/index.html'), 'https://127.0.0.1:1420');
  assert.equal(desktopRendererOrigin('file:///tmp/index.html'), 'file://');
});

test('packaged Desktop protocol rejects former bundled renderer origins', async () => {
  const roots = await fixture();
  const capture = protocolCapture();
  const origin = createDesktopAppOriginProtocol({ protocol: capture.protocol as never, roots });
  origin.register();
  const handle = capture.handler();
  assert.equal(await (await handle(new Request('nimi-app://desktop/'))).text(), '<main>desktop</main>');
  assert.equal((await handle(new Request('nimi-app://avatar/'))).status, 404);
  assert.equal((await handle(new Request('nimi-app://zhiyu/'))).status, 404);
  assert.equal((await handle(new Request('nimi-app://other/'))).status, 404);
  assert.equal((await handle(new Request('nimi-app://desktop/%2e%2e%2fsecret'))).status, 404);
});

test('installed Home pages carry their content policy; other assets do not', async () => {
  const roots = await fixture();
  await writeFile(path.join(roots.desktop, 'app.js'), 'export {}');
  const capture = protocolCapture();
  const origin = createDesktopAppOriginProtocol({ protocol: capture.protocol as never, roots });
  origin.register();
  const handle = capture.handler();
  const desktop = (await handle(new Request('nimi-app://desktop/'))).headers.get('content-security-policy') ?? '';
  const script = await handle(new Request('nimi-app://desktop/app.js'));
  assert.match(desktop, /connect-src 'self' https: data: nimi-shell-file:(;|$)/);
  assert.doesNotMatch(desktop, /127\.0\.0\.1|localhost|ws:/, 'an installed Home page reaches no loopback port');
  assert.equal(script.headers.get('content-security-policy'), null);
  assert.equal(script.headers.get('x-content-type-options'), 'nosniff');
  assert.match(desktop, /object-src 'none'/);
  assert.match(desktop, /frame-ancestors 'none'/);
});
