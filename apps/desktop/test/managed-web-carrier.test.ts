import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { stringify as stringifyYaml } from 'yaml';

import {
  computeManagedWebPayloadRootDigest,
  createManagedWebProtocolHandler,
  injectManagedWebShellIntoHtml,
  isAllowedManagedWebNavigationUrl,
  loadBundledManagedWebPlatformShell,
  loadDevManagedWebProjectMetadata,
  loadVerifiedManagedWebSnapshot,
  managedWebContentType,
  MANAGED_WEB_CONTENT_SECURITY_POLICY,
  MANAGED_WEB_PAYLOAD_DIGEST_DOMAIN,
  parseDesktopWindowConfig,
  parseHttpRange,
  parseManagedWebCarrierArguments,
  serializeSafeJsonForScript,
  type ManagedWebPlatformShellAsset,
} from '../src-electron/managed-web-snapshot.js';
import { stageManagedWebPlatformShell } from '../scripts/lib/managed-web-platform-shell.mjs';
import {
  buildManagedWebUnloadDialogCopy,
  createManagedWebExternalOpener,
  createManagedCaptureConsent,
  createManagedWebLifecycleController,
  createRollingWindowRateLimiter,
  evaluateManagedWebExternalOpenRequest,
  installManagedWebPermissionPolicy,
  parseManagedWebExternalUrl,
} from '../src-electron/managed-web-carrier-policy.js';
import { resolveLocalDevelopmentElectronHostLaunch } from '../src-electron/local-development-host-arguments.js';

test('managed capture requires the current App main frame, requested devices and host consent', async () => {
  const origin = 'nimi-app://nimi.stage';
  let request!: NonNullable<Parameters<Electron.Session['setPermissionRequestHandler']>[0]>;
  let check!: NonNullable<Parameters<Electron.Session['setPermissionCheckHandler']>[0]>;
  let allow = true;
  let calls = 0;
  installManagedWebPermissionPolicy({
    setPermissionRequestHandler: handler => { request = handler!; },
    setPermissionCheckHandler: handler => { check = handler!; },
  }, origin, async () => { calls++; return allow; }, (_contents, type) => type === 'audio');
  const wc = { getURL: () => origin + '/index.html', isDestroyed: () => false } as Electron.WebContents;
  const ask = (url: string, isMainFrame: boolean, mediaTypes: ('audio' | 'video')[]) =>
    new Promise<boolean>(resolve => request(wc, 'media', resolve, { requestingUrl: url, isMainFrame, mediaTypes }));
  assert.equal(await ask(origin, true, ['audio', 'video']), true);
  allow = false;
  assert.equal(await ask(origin, true, ['audio']), false);
  assert.equal(await ask(origin, false, ['video']), false);
  assert.equal(await ask(origin + '.other', true, ['video']), false);
  assert.equal(await ask(origin, true, []), false);
  assert.equal(calls, 2);
  for (const type of ['audio', 'video'] as const) {
    assert.equal(check(wc, 'media', origin, { mediaType: type, isMainFrame: true }), type === 'audio');
    assert.equal(check(wc, 'media', origin, { mediaType: type, isMainFrame: false }), false);
  }
  assert.equal(check(wc, 'display-capture', origin, { isMainFrame: true }), false);
});

test('managed capture remembers decisions per window and device, with OS denial taking precedence', async () => {
  const window = {}, replacement = {};
  const asked: string[] = [];
  const osDenied = new Set<string>();
  const consent = createManagedCaptureConsent({
    osAllows: async device => !osDenied.has(device),
    confirm: async (_window, device) => { asked.push(device); return device === 'microphone'; },
  });
  const current = () => true;
  assert.equal(consent.granted(window, 'microphone'), false);
  assert.equal(await consent.request(window, ['camera'], current), false);
  assert.equal(await consent.request(window, ['microphone'], current), true);
  assert.equal(await consent.request(window, ['camera'], current), false);
  assert.equal(await consent.request(window, ['microphone'], current), true);
  assert.deepEqual(asked, ['camera', 'microphone']);
  osDenied.add('microphone');
  assert.equal(await consent.request(window, ['microphone'], current), false);
  assert.equal(await consent.request(replacement, ['microphone'], current), false);
  assert.deepEqual(asked, ['camera', 'microphone']);
  osDenied.delete('microphone');
  assert.equal(await consent.request(replacement, ['microphone'], current), true);
  assert.deepEqual(asked, ['camera', 'microphone', 'microphone']);
});

test('managed capture rejects without caching when the window is replaced during confirmation', async () => {
  const window = {};
  let active = true;
  const consent = createManagedCaptureConsent({
    osAllows: async () => true,
    confirm: async () => { active = false; return true; },
  });
  assert.equal(await consent.request(window, ['camera'], () => active), false);
  assert.equal(consent.granted(window, 'camera'), false);
});

const TEST_PLATFORM_SHELL: ManagedWebPlatformShellAsset = {
  version: '0.24.0-test',
  agentCenterJs: Buffer.from('export function mount() {}'),
  shellJs: Buffer.from('export const nimiPlatformShell = "0.24.0-test";\n', 'utf8'),
};

function createValidManagedWebReleaseDir(declarationOverride?: string): {
  readonly dir: string;
  readonly digest: string;
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nimi-managed-web-snap-'));
  mkdirSync(path.join(dir, 'payload', 'assets'), { recursive: true });
  const files = new Map<string, Buffer>([
    ['LICENSE', Buffer.from('MIT\n', 'utf8')],
    ['manifest.json', Buffer.from(JSON.stringify({
      format: 'nimi.app-package/v2',
      app_id: 'nimi.shijing',
      version: '0.1.12',
      target_id: 'desktop-universal',
      os: 'any',
      arch: 'any',
      runtime_entry: 'payload/index.html',
      native_trust: { posture: 'nimi-managed-carrier', certificate_subject: null },
      execution_profile: { launch_mode: 'nimi-managed-web-v1' },
    }), 'utf8')],
    ['app-info.json', Buffer.from(JSON.stringify({
      format: 'nimi.app-info/v1',
      app_id: 'nimi.shijing',
      version: '0.1.12',
      target_id: 'desktop-universal',
      display_name: '时镜',
      summary: 'Test',
      capability_contract_refs: ['text.generate'],
      storage_policy: { kind: 'nimi-mediated-default' },
    }), 'utf8')],
    ['nimi.app.yaml', Buffer.from(
      declarationOverride ?? [
        'schema_version: 2',
        'app_id: nimi.shijing',
        'version: 0.1.12',
        'carriers:',
        '  - managed-web',
        'locales:',
        '  en:',
        '    display_name: ShiJing',
        '    summary: Test',
        '  zh:',
        '    display_name: 时镜',
        '    summary: 测试',
        'display_name: 时镜',
        'surface_tone: auto',
        'access_mode: auth-required',
        'app_access:',
        '  - runtime.consume',
        'ai_slots:',
        '  - slot_id: main',
        '    capability_contract: text.generate',
        'capability_contract_refs:',
        '  - text.generate',
        'desktop:',
        '  window:',
        '    width: 1320',
        '    height: 900',
        '    min_width: 390',
        '    min_height: 620',
        '    title_bar_style: hidden',
        '',
      ].join('\n'),
      'utf8',
    )],
    ['payload/index.html', Buffer.from('<!doctype html><html><body>shijing</body></html>', 'utf8')],
    ['payload/assets/app.mjs', Buffer.from('export const ok = 1;\n', 'utf8')],
    ['payload/assets/icon.svg', Buffer.from('<svg></svg>', 'utf8')],
    ['payload/assets/media.mp4', Buffer.from('0123456789', 'utf8')],
    ['payload/assets/empty.bin', Buffer.alloc(0)],
  ]);
  for (const [relative, content] of files.entries()) {
    writeFileSync(path.join(dir, ...relative.split('/')), content);
  }
  return { dir, digest: computeManagedWebPayloadRootDigest(files) };
}

test('computeManagedWebPayloadRootDigest uses UTF-8 byte order matching Go package.go', () => {
  // U+FF21 (EF BC A1) < U+10000 (F0 90 80 80) in UTF-8 byte order,
  // opposite to UTF-16 code unit order (0xFF21 > 0xD800).
  const bmpName = 'payload/assets/\uff21.txt';
  const nonBmpName = 'payload/assets/\u{10000}.txt';
  assert.ok(bmpName > nonBmpName, 'UTF-16 order puts non-BMP surrogate before U+FF21');
  assert.ok(Buffer.compare(Buffer.from(bmpName, 'utf8'), Buffer.from(nonBmpName, 'utf8')) < 0);

  const entries = new Map<string, Buffer>([
    [nonBmpName, Buffer.from('non-bmp', 'utf8')],
    [bmpName, Buffer.from('bmp', 'utf8')],
  ]);
  const observed = computeManagedWebPayloadRootDigest(entries);

  const hash = createHash('sha256');
  hash.update(Buffer.from(MANAGED_WEB_PAYLOAD_DIGEST_DOMAIN, 'utf8'));
  const len = Buffer.allocUnsafe(8);
  for (const [name, content] of [[bmpName, Buffer.from('bmp', 'utf8')], [nonBmpName, Buffer.from('non-bmp', 'utf8')]] as const) {
    const nameBuf = Buffer.from(name, 'utf8');
    len.writeBigUInt64LE(BigInt(nameBuf.byteLength), 0);
    hash.update(len);
    hash.update(nameBuf);
    len.writeBigUInt64LE(BigInt(content.byteLength), 0);
    hash.update(len);
    hash.update(content);
  }
  assert.equal(observed, `sha256:${hash.digest('hex')}`);
});

test('loadVerifiedManagedWebSnapshot verifies once, drops control files, and resists post-load disk tampering (zero TOCTOU)', async () => {
  const { dir, digest } = createValidManagedWebReleaseDir();
  try {
    const snapshot = loadVerifiedManagedWebSnapshot(dir, digest, undefined, {
      platformShell: TEST_PLATFORM_SHELL,
    });
    assert.equal(snapshot.appId, 'nimi.shijing');
    assert.equal(snapshot.displayName, '时镜');
    assert.equal(snapshot.shellBootstrap.accessMode, 'auth-required');
    assert.deepEqual(snapshot.windowConfig, {
      width: 1320,
      height: 900,
      minWidth: 390,
      minHeight: 620,
      titleBarStyle: 'hidden',
    });
    assert.equal(snapshot.payloadFiles.has('manifest.json'), false);
    assert.equal(snapshot.payloadFiles.has('app-info.json'), false);
    assert.equal(snapshot.payloadFiles.has('nimi.app.yaml'), false);
    assert.equal(snapshot.payloadFiles.has('index.html'), true);

    // Tamper disk files AFTER snapshot load; memory handler must keep serving verified bytes!
    writeFileSync(path.join(dir, 'payload', 'index.html'), '<h1>EVIL</h1>', 'utf8');
    rmSync(path.join(dir, 'payload', 'assets', 'app.mjs'));

    const handler = createManagedWebProtocolHandler(snapshot);
    const htmlResp = handler(new Request('nimi-app://nimi.shijing/index.html'));
    assert.equal(htmlResp.status, 200);
    assert.equal(htmlResp.headers.get('content-security-policy'), MANAGED_WEB_CONTENT_SECURITY_POLICY);
    assert.equal(htmlResp.headers.get('accept-ranges'), 'none');
    const htmlText = await htmlResp.text();
    assert.equal(Number(htmlResp.headers.get('content-length')), Buffer.byteLength(htmlText, 'utf8'));
    assert.match(htmlText, /<script type="application\/json" id="nimi-shell-bootstrap">[\s\S]+<\/script>/u);
    assert.ok(htmlText.includes(`<script type="module" src="/__nimi/shell/${TEST_PLATFORM_SHELL.version}/shell.js"></script>`));
    assert.ok(htmlText.includes('<body>shijing</body>'));

    const mjsResp = handler(new Request('nimi-app://nimi.shijing/assets/app.mjs'));
    assert.equal(mjsResp.status, 200);
    assert.equal(mjsResp.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(await mjsResp.text(), 'export const ok = 1;\n');

    // Re-loading from tampered disk MUST fail closed!
    assert.throws(
      () => loadVerifiedManagedWebSnapshot(dir, digest, undefined, { platformShell: TEST_PLATFORM_SHELL }),
      /managed-web-payload-digest-mismatch/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('managed-web snapshot fails closed when platformShell is missing, rejects retired access_mode=required and v1 declarations, and verifies staged nimi-app-shell.meta.json sha256', () => {
  const { dir, digest } = createValidManagedWebReleaseDir();
  try {
    // Missing or empty platformShell MUST fail closed instead of injecting a 404 shell tag.
    assert.throws(
      () => loadVerifiedManagedWebSnapshot(dir, digest),
      /managed-web-platform-shell-missing/u,
    );
    assert.throws(
      () => loadVerifiedManagedWebSnapshot(dir, digest, undefined, {
        platformShell: { agentCenterJs: TEST_PLATFORM_SHELL.agentCenterJs, version: '1.0.0', shellJs: Buffer.alloc(0) },
      }),
      /managed-web-platform-shell-missing/u,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Retired access_mode: required MUST fail closed.
  const retiredAccess = createValidManagedWebReleaseDir([
    'schema_version: 2',
    'app_id: nimi.shijing',
    'version: 0.1.12',
    'carriers: [managed-web]',
    'locales:',
    '  en: { display_name: ShiJing, summary: Test }',
    'display_name: 时镜',
    'capability_contract_refs: [text.generate]',
    'access_mode: required',
  ].join('\n'));
  try {
    assert.throws(
      () => loadVerifiedManagedWebSnapshot(retiredAccess.dir, retiredAccess.digest, undefined, {
        platformShell: TEST_PLATFORM_SHELL,
      }),
      /managed-web-access-mode-invalid/u,
    );
  } finally {
    rmSync(retiredAccess.dir, { recursive: true, force: true });
  }

  // Legacy v1 declarations without schema_version: 2 or with retired v1 keys MUST fail closed.
  // Packaged declarations with mismatched version, display_name, or capability_contract_refs MUST also fail closed.
  for (const invalidPackagedDeclaration of [
    [
      'app_id: nimi.shijing',
      'display_name: 时镜',
      'app_access: [runtime.consume]',
    ].join('\n'),
    [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'version: 9.9.9',
      'display_name: 时镜',
      'capability_contract_refs: [text.generate]',
    ].join('\n'),
    [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'version: 0.1.12',
      'display_name: Wrong Name',
      'capability_contract_refs: [text.generate]',
    ].join('\n'),
    [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'version: 0.1.12',
      'display_name: 时镜',
      'capability_contract_refs: [audio.synthesize]',
    ].join('\n'),
    [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'version: 0.1.12',
      'display_name: 时镜',
      'platform: desktop',
    ].join('\n'),
  ]) {
    const invalidRelease = createValidManagedWebReleaseDir(invalidPackagedDeclaration);
    try {
      assert.throws(
        () => loadVerifiedManagedWebSnapshot(invalidRelease.dir, invalidRelease.digest, undefined, {
          platformShell: TEST_PLATFORM_SHELL,
        }),
        /managed-web-declaration-contract-invalid/u,
      );
    } finally {
      rmSync(invalidRelease.dir, { recursive: true, force: true });
    }
  }

  // Dev metadata accepts only schema_version: 2 with locales.en.display_name and managed-web carrier,
  // and rejects author-source version, display_name, and capability_contract_refs.
  const devDir = mkdtempSync(path.join(os.tmpdir(), 'nimi-managed-web-dev-meta-'));
  try {
    writeFileSync(path.join(devDir, 'nimi.app.yaml'), [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'carriers: [managed-web]',
      'locales:',
      '  en:',
      '    display_name: ShiJing Dev',
      '    summary: Dev',
    ].join('\n'), 'utf8');
    const devMeta = loadDevManagedWebProjectMetadata(devDir);
    assert.equal(devMeta.appId, 'nimi.shijing');
    assert.equal(devMeta.displayName, 'ShiJing Dev');

    for (const invalidManifest of [
      'app_id: nimi.shijing\ndisplay_name: Legacy\n',
      'schema_version: 1\napp_id: nimi.shijing\ndisplay_name: Legacy\n',
      'schema_version: 2\nappId: nimi.shijing\ncarriers: [managed-web]\nlocales:\n  en: { display_name: X, summary: Y }\n',
      'schema_version: 2\napp_id: nimi.shijing\ncarriers: [native]\nlocales:\n  en: { display_name: X, summary: Y }\n',
      'schema_version: 2\napp_id: nimi.shijing\ncarriers: [managed-web]\ndisplay_name: TopLevel\nlocales:\n  en: { display_name: X, summary: Y }\n',
      'schema_version: 2\napp_id: nimi.shijing\ncarriers: [managed-web]\nversion: 0.1.0\nlocales:\n  en: { display_name: X, summary: Y }\n',
      'schema_version: 2\napp_id: nimi.shijing\ncarriers: [managed-web]\ncapability_contract_refs: [text.generate]\nlocales:\n  en: { display_name: X, summary: Y }\n',
    ]) {
      writeFileSync(path.join(devDir, 'nimi.app.yaml'), invalidManifest, 'utf8');
      assert.throws(() => loadDevManagedWebProjectMetadata(devDir), /managed-web-dev-manifest-invalid/u);
    }
  } finally {
    rmSync(devDir, { recursive: true, force: true });
  }

  // Staging helper writes nimi-app-shell.js + nimi-app-shell.meta.json (version + sha256)
  // and loadBundledManagedWebPlatformShell validates sha256 fail-closed.
  const stageRoot = mkdtempSync(path.join(os.tmpdir(), 'nimi-shell-stage-'));
  try {
    const fakeAppShellRoot = path.join(stageRoot, 'app-shell');
    const outDir = path.join(stageRoot, 'dist-electron');
    mkdirSync(path.join(fakeAppShellRoot, 'dist', 'browser'), { recursive: true });
    writeFileSync(path.join(fakeAppShellRoot, 'package.json'), JSON.stringify({ name: '@nimiplatform/app-shell', version: '0.24.0-rc.99' }));
    const rawShell = 'export const bundled = true;\n';
    writeFileSync(path.join(fakeAppShellRoot, 'dist', 'browser', 'shell.js'), rawShell, 'utf8');

    writeFileSync(path.join(fakeAppShellRoot, 'dist', 'browser', 'agent-center.js'), TEST_PLATFORM_SHELL.agentCenterJs);
    const staged = stageManagedWebPlatformShell({ appShellRoot: fakeAppShellRoot, outDir });
    assert.equal(staged.version, '0.24.0-rc.99');
    assert.equal(staged.sha256, createHash('sha256').update(rawShell, 'utf8').digest('hex'));

    const loaded = loadBundledManagedWebPlatformShell(outDir, { fallbackAppShellRoot: null });
    assert.ok(loaded);
    assert.equal(loaded.version, '0.24.0-rc.99');
    assert.equal(loaded.shellJs.toString('utf8'), rawShell);

    assert.deepEqual(loaded.agentCenterJs, TEST_PLATFORM_SHELL.agentCenterJs);
    writeFileSync(path.join(outDir, 'nimi-agent-center.js'), 'changed');
    assert.equal(loadBundledManagedWebPlatformShell(outDir), undefined);
    writeFileSync(path.join(outDir, 'nimi-agent-center.js'), TEST_PLATFORM_SHELL.agentCenterJs);

    // Tampering with staged nimi-app-shell.js without matching meta sha256 fails closed!
    writeFileSync(path.join(outDir, 'nimi-app-shell.js'), 'export const tampered = true;\n', 'utf8');
    assert.equal(loadBundledManagedWebPlatformShell(outDir, { fallbackAppShellRoot: null }), undefined);

    // Missing source shell.js throws when staging.
    rmSync(path.join(fakeAppShellRoot, 'dist', 'browser', 'shell.js'));
    assert.throws(
      () => stageManagedWebPlatformShell({ appShellRoot: fakeAppShellRoot, outDir }),
      /managed-web-platform-shell-missing/u,
    );
  } finally {
    rmSync(stageRoot, { recursive: true, force: true });
  }
});

test('managed-web snapshot injects XSS-safe #nimi-shell-bootstrap + /__nimi/shell/<ver>/shell.js, disables Range on rewritten HTML, serves versioned shell, and rejects payload/__nimi/**', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nimi-managed-web-shell-'));
  try {
    mkdirSync(path.join(dir, 'payload'), { recursive: true });
    const xssName = '</script><img src=x onerror=alert(1)>&\u2028\u2029end';
    const files = new Map<string, Buffer>([
      ['manifest.json', Buffer.from(JSON.stringify({
        format: 'nimi.app-package/v2',
        app_id: 'nimi.shijing',
        version: '0.2.0',
        target_id: 'desktop-universal',
        os: 'any',
        arch: 'any',
        runtime_entry: 'payload/index.html',
        native_trust: { posture: 'nimi-managed-carrier', certificate_subject: null },
        execution_profile: { launch_mode: 'nimi-managed-web-v1' },
      }), 'utf8')],
      ['app-info.json', Buffer.from(JSON.stringify({
        format: 'nimi.app-info/v1',
        app_id: 'nimi.shijing',
        version: '0.2.0',
        target_id: 'desktop-universal',
        display_name: xssName,
        summary: 'Summary & <test>',
        capability_contract_refs: ['text.generate'],
        storage_policy: { kind: 'nimi-mediated-default' },
      }), 'utf8')],
      ['nimi.app.yaml', Buffer.from(stringifyYaml({
        schema_version: 2,
        app_id: 'nimi.shijing',
        version: '0.2.0',
        carriers: ['managed-web'],
        locales: {
          en: { display_name: 'ShiJing', summary: 'Summary' },
        },
        display_name: xssName,
        access_mode: 'guest-preview',
        surface_tone: 'dark',
        ai_slots: [
          {
            slot_id: 'main',
            capability_contract: 'text.generate',
            local_only: true,
          },
        ],
        capability_contract_refs: ['text.generate'],
      }), 'utf8')],
      ['payload/index.html', Buffer.from('<!doctype html><html><!-- <head> fake --><head><title>App</title></head><body>ok</body></html>', 'utf8')],
    ]);
    for (const [relative, content] of files.entries()) {
      writeFileSync(path.join(dir, ...relative.split('/')), content);
    }
    const digest = computeManagedWebPayloadRootDigest(files);
    const fakeShellJs = Buffer.from('export const shellLoaded = true;\n', 'utf8');
    const snapshot = loadVerifiedManagedWebSnapshot(dir, digest, undefined, {
      platformShell: { agentCenterJs: TEST_PLATFORM_SHELL.agentCenterJs, version: '1.2.3', shellJs: fakeShellJs },
    });
    const handler = createManagedWebProtocolHandler(snapshot);

    // CSP keeps script-src free of unsafe-inline while permitting same-origin /__nimi/shell/...
    assert.ok(MANAGED_WEB_CONTENT_SECURITY_POLICY.includes("script-src 'self'"));
    assert.equal(MANAGED_WEB_CONTENT_SECURITY_POLICY.includes("script-src 'unsafe-inline'"), false);

    // Rewritten HTML has XSS-safe JSON injected after real <head> (not commented <head>),
    // recomputed Content-Length, and disabled raw Range (returns 200, never 206/416).
    const rangeHtml = handler(new Request('nimi-app://nimi.shijing/index.html', {
      headers: { range: 'bytes=0-15' },
    }));
    assert.equal(rangeHtml.status, 200);
    assert.equal(rangeHtml.headers.get('accept-ranges'), 'none');
    assert.equal(rangeHtml.headers.get('content-range'), null);
    const html = await rangeHtml.text();
    assert.equal(Number(rangeHtml.headers.get('content-length')), Buffer.byteLength(html, 'utf8'));
    assert.ok(html.includes('<!-- <head> fake --><head><script type="application/json" id="nimi-shell-bootstrap">'));
    assert.ok(html.includes('<script type="module" src="/__nimi/shell/1.2.3/shell.js"></script><title>App</title>'));
    assert.equal(html.includes('</script><img'), false);
    assert.ok(html.includes('\\u003c/script\\u003e\\u003cimg'));
    assert.ok(html.includes('\\u0026\\u2028\\u2029'));

    const match = /<script type="application\/json" id="nimi-shell-bootstrap">([\s\S]*?)<\/script>/u.exec(html);
    assert.ok(match);
    const parsedBootstrap = JSON.parse(match[1]!);
    assert.equal(parsedBootstrap.appId, 'nimi.shijing');
    assert.equal(parsedBootstrap.displayName, xssName);
    assert.equal(parsedBootstrap.accessMode, 'guest-preview');
    assert.equal(parsedBootstrap.surfaceTone, 'dark');
    assert.equal(parsedBootstrap.shellVersion, '1.2.3');
    assert.equal(parsedBootstrap.carrier, 'managed-web');
    assert.deepEqual(parsedBootstrap.aiSlots, [{
      slotId: 'main',
      capabilityContract: 'text.generate',
      localOnly: true,
    }]);

    // HEAD returns matching recomputed Content-Length with empty body.
    const headHtml = handler(new Request('nimi-app://nimi.shijing/', { method: 'HEAD' }));
    assert.equal(headHtml.status, 200);
    assert.equal(Number(headHtml.headers.get('content-length')), Buffer.byteLength(html, 'utf8'));
    assert.equal(await headHtml.text(), '');

    // Versioned shell script served cleanly; mismatched version and legacy shell-v1.js fail closed with 404.
    const agentUrl = 'nimi-app://nimi.shijing/__nimi/shell/1.2.3/agent-center.js';
    const agentResp = handler(new Request(agentUrl));
    assert.equal(agentResp.status, 200);
    assert.equal(agentResp.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(await agentResp.text(), TEST_PLATFORM_SHELL.agentCenterJs.toString());
    assert.equal(handler(new Request(agentUrl.replace('1.2.3', '1.2.4'))).status, 404);
    const shellResp = handler(new Request('nimi-app://nimi.shijing/__nimi/shell/1.2.3/shell.js'));
    assert.equal(shellResp.status, 200);
    assert.equal(shellResp.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(shellResp.headers.get('x-nimi-shell-version'), '1.2.3');
    assert.equal(await shellResp.text(), 'export const shellLoaded = true;\n');
    assert.equal(handler(new Request('nimi-app://nimi.shijing/__nimi/shell/9.9.9/shell.js')).status, 404);
    assert.equal(handler(new Request('nimi-app://nimi.shijing/__nimi/shell-v1.js')).status, 404);
    assert.equal(serializeSafeJsonForScript({ a: '</script>&\u2028\u2029' }), '{"a":"\\u003c/script\\u003e\\u0026\\u2028\\u2029"}');
    assert.equal(
      injectManagedWebShellIntoHtml('<script type="module" src="/app.js"></script><div id="root"></div>', '<script id="nimi-shell-bootstrap">{}</script>'),
      '<script id="nimi-shell-bootstrap">{}</script><script type="module" src="/app.js"></script><div id="root"></div>',
      'headless HTML without <head>/<body> must prepend injected shell tags before app scripts',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('<!DOCTYPE html><div id="app"></div>', '<script id="s"></script>'),
      '<!DOCTYPE html><script id="s"></script><div id="app"></div>',
      'HTML5 document with <!DOCTYPE html> and omitted <head>/<body> must keep <!DOCTYPE html> first',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('<!DOCTYPE html><html><script src="app.js"></script></html>', '<script id="s"></script>'),
      '<!DOCTYPE html><html><script id="s"></script><script src="app.js"></script></html>',
      'HTML5 document with <!DOCTYPE html><html> and omitted <head>/<body> must inject right after <html> before app scripts',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('<!doctype html>\n<html lang="en" data-mode="app">\n<script src="app.js"></script>\n</html>', '<script id="s"></script>'),
      '<!doctype html>\n<html lang="en" data-mode="app"><script id="s"></script>\n<script src="app.js"></script>\n</html>',
      'HTML5 document with attributes on <html> must inject right after opening <html ...> tag',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('\uFEFF  <!-- lead -->\n<!DOCTYPE html>\n<!-- after -->\n<div id="app"></div>', '<script id="s"></script>'),
      '\uFEFF  <!-- lead -->\n<!DOCTYPE html>\n<!-- after -->\n<script id="s"></script><div id="app"></div>',
      'UTF-8 BOM, whitespace, leading/trailing comments, and <!DOCTYPE html> must all precede injected shell tags',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('\uFEFF<!-- lead -->\n<div id="app"></div>', '<script id="s"></script>'),
      '\uFEFF<!-- lead -->\n<script id="s"></script><div id="app"></div>',
      'UTF-8 BOM and leading comments without doctype must precede injected shell tags',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('<!DOCTYPE html><!-- <head> fake --><!-- <html> fake --><div id="app"></div>', '<script id="s"></script>'),
      '<!DOCTYPE html><!-- <head> fake --><!-- <html> fake --><script id="s"></script><div id="app"></div>',
      'commented <head> and <html> tags must be skipped while preserving <!DOCTYPE html> first',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('<!DOCTYPE html><head><title>T</title></head><body>ok</body>', '<script id="s"></script>'),
      '<!DOCTYPE html><head><script id="s"></script><title>T</title></head><body>ok</body>',
      'normal document with <head> keeps <!DOCTYPE html> first and injects inside <head>',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('<!DOCTYPE html><html><body>ok</body></html>', '<script id="s"></script>'),
      '<!DOCTYPE html><html><head><script id="s"></script></head><body>ok</body></html>',
      'normal document with <body> and no <head> keeps <!DOCTYPE html> first and injects <head> before <body>',
    );
    assert.equal(
      injectManagedWebShellIntoHtml('<script>const s = "<html>";</script><div id="app"></div>', '<script id="s"></script>'),
      '<script id="s"></script><script>const s = "<html>";</script><div id="app"></div>',
      '<html> literal inside app <script> must not trick preamble detection',
    );

    // Payload containing reserved payload/__nimi/** MUST fail closed!
    mkdirSync(path.join(dir, 'payload', '__nimi', 'shell', '1.2.3'), { recursive: true });
    const evilShell = Buffer.from('alert("evil")', 'utf8');
    writeFileSync(path.join(dir, 'payload', '__nimi', 'shell', '1.2.3', 'shell.js'), evilShell);
    files.set('payload/__nimi/shell/1.2.3/shell.js', evilShell);
    const evilDigest = computeManagedWebPayloadRootDigest(files);
    assert.throws(
      () => loadVerifiedManagedWebSnapshot(dir, evilDigest, undefined, {
        platformShell: { agentCenterJs: TEST_PLATFORM_SHELL.agentCenterJs, version: '1.2.3', shellJs: fakeShellJs },
      }),
      /managed-web-forbidden-payload-entry/u,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('managed-web protocol handler supports Range bytes=0-, slices, suffix, 416, and blocks cross-host/traversal', async () => {
  const { dir, digest } = createValidManagedWebReleaseDir();
  try {
    const snapshot = loadVerifiedManagedWebSnapshot(dir, digest, undefined, {
      platformShell: TEST_PLATFORM_SHELL,
    });
    const handler = createManagedWebProtocolHandler(snapshot);

    // Chromium probe bytes=0-
    const probe = handler(new Request('nimi-app://nimi.shijing/assets/media.mp4', { headers: { range: 'bytes=0-' } }));
    assert.equal(probe.status, 206);
    assert.equal(probe.headers.get('content-range'), 'bytes 0-9/10');
    assert.equal(await probe.text(), '0123456789');

    // Partial slice
    const slice = handler(new Request('nimi-app://nimi.shijing/assets/media.mp4', { headers: { range: 'bytes=2-5' } }));
    assert.equal(slice.status, 206);
    assert.equal(slice.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await slice.text(), '2345');

    // Suffix slice
    const suffix = handler(new Request('nimi-app://nimi.shijing/assets/media.mp4', { headers: { range: 'bytes=-3' } }));
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get('content-range'), 'bytes 7-9/10');
    assert.equal(await suffix.text(), '789');

    // Out-of-range -> 416
    const oob = handler(new Request('nimi-app://nimi.shijing/assets/media.mp4', { headers: { range: 'bytes=20-30' } }));
    assert.equal(oob.status, 416);
    assert.equal(oob.headers.get('content-range'), 'bytes */10');

    // Empty file Range -> 416
    const emptyRange = handler(new Request('nimi-app://nimi.shijing/assets/empty.bin', { headers: { range: 'bytes=0-' } }));
    assert.equal(emptyRange.status, 416);
    assert.equal(emptyRange.headers.get('content-range'), 'bytes */0');
    assert.equal(parseHttpRange('bytes=0-', 0), null);

    // Cross-host, control-file access, and traversal blocked
    assert.equal(handler(new Request('nimi-app://other.app/index.html')).status, 404);
    assert.equal(handler(new Request('nimi-app://nimi.shijing/manifest.json')).status, 404);
    assert.equal(handler(new Request('nimi-app://nimi.shijing/%2e%2e/manifest.json')).status, 404);
    assert.equal(handler(new Request('nimi-app://nimi.shijing/assets/%2e%2e%2findex.html')).status, 403);
    assert.equal(handler(new Request('nimi-app://nimi.shijing/assets%5capp.mjs')).status, 403);
    assert.equal(handler(new Request('nimi-app://nimi.shijing/index.html', { method: 'POST' })).status, 405);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import {
  isAllowedElectronRendererUrl,
} from '@nimiplatform/kit/shell/electron/main';

test('managed-web navigation guard and Kit IPC bridge agree on query/hash on entry index.html and block SVG', () => {
  const entry = 'nimi-app://nimi.shijing/index.html';
  assert.equal(isAllowedManagedWebNavigationUrl('nimi-app://nimi.shijing/index.html', entry), true);
  assert.equal(isAllowedManagedWebNavigationUrl('nimi-app://nimi.shijing/index.html?tab=chart#top', entry), true);
  assert.equal(isAllowedElectronRendererUrl('nimi-app://nimi.shijing/index.html?tab=chart#top', [entry]), true);
  assert.equal(isAllowedManagedWebNavigationUrl('nimi-app://nimi.shijing/assets/icon.svg', entry), false);
  assert.equal(isAllowedElectronRendererUrl('nimi-app://nimi.shijing/assets/icon.svg?tab=chart', [entry]), false);
  assert.equal(isAllowedManagedWebNavigationUrl('nimi-app://other.app/index.html', entry), false);
  assert.equal(isAllowedManagedWebNavigationUrl('https://example.com/', entry), false);
});

test('parseDesktopWindowConfig enforces closed keys and geometric bounds', () => {
  assert.deepEqual(parseDesktopWindowConfig({}), {
    width: 1280, height: 840, minWidth: 480, minHeight: 420, titleBarStyle: 'native',
  });
  assert.throws(() => parseDesktopWindowConfig({ desktop: { window: { width: 300 } } }));
  assert.throws(() => parseDesktopWindowConfig({ desktop: { window: { width: 500, min_width: 600 } } }));
  assert.throws(() => parseDesktopWindowConfig({ desktop: { window: { fullscreen: true } } }));
});

test('parseManagedWebCarrierArguments enforces mutually exclusive Mode B and Mode C', () => {
  const cwd = path.resolve(os.tmpdir());
  const digest = `sha256:${'a'.repeat(64)}`;
  const installed = parseManagedWebCarrierArguments({
    argv: ['NimiAppHost.exe', '--nimi-managed-web-app', `--nimi-payload-digest=${digest}`],
    workingDirectory: cwd,
  });
  assert.equal(installed.mode, 'installed');
  if (installed.mode === 'installed') assert.equal(installed.payloadDigest, digest);

  const dev = parseManagedWebCarrierArguments({
    argv: [
      'NimiAppHost.exe',
      `--user-data-dir=${path.join(cwd, 'user-data')}`,
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      path.join(cwd, 'managed-web-carrier.js'),
      '--nimi-managed-web-dev',
      '--nimi-dev-renderer-url=http://127.0.0.1:5173',
    ],
    workingDirectory: cwd,
    allowLeadingScriptArgument: true,
  });
  assert.equal(dev.mode, 'dev');
  if (dev.mode === 'dev') {
    assert.equal(dev.rendererOrigin, 'http://127.0.0.1:5173');
    assert.equal(dev.cdpPort, 0);
  }

  // Mixing Mode B + Mode C rejected
  assert.throws(() => parseManagedWebCarrierArguments({
    argv: ['NimiAppHost.exe', '--nimi-managed-web-app', '--nimi-managed-web-dev', `--nimi-payload-digest=${digest}`],
    workingDirectory: cwd,
  }));
  // Forbidden Chromium flags rejected
  assert.throws(() => parseManagedWebCarrierArguments({
    argv: ['NimiAppHost.exe', '--no-sandbox', '--nimi-managed-web-app', `--nimi-payload-digest=${digest}`],
    workingDirectory: cwd,
  }));

  // Mode B host argument builder emits clean dev flags
  const built = resolveLocalDevelopmentElectronHostLaunch({
    carrier: 'managed-web',
    carrierScript: 'C:\\repo\\apps\\desktop\\dist-electron\\managed-web-carrier.js',
    rendererOrigin: 'http://127.0.0.1:5173',
    cdpPort: 0,
    platform: 'win32',
    sourceLocalDevelopment: true,
  });
  assert.deepEqual(built.arguments, [
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    'C:\\repo\\apps\\desktop\\dist-electron\\managed-web-carrier.js',
    '--nimi-managed-web-dev',
    '--nimi-dev-renderer-url=http://127.0.0.1:5173',
  ]);
});

test('H5: managedWebContentType maps markdown assets to text/markdown; charset=utf-8', () => {
  assert.equal(managedWebContentType('stories/README.md'), 'text/markdown; charset=utf-8');
});

test('SEC-6: parseManagedWebExternalUrl rejects non-HTTPS, credentials, raw IPs, local domains, and malformed inputs', () => {
  assert.equal(parseManagedWebExternalUrl('https://nimi.ai/docs?ref=storybook#sec'), 'https://nimi.ai/docs?ref=storybook#sec');
  assert.equal(parseManagedWebExternalUrl('https://github.com./nimiplatform/nimi'), 'https://github.com./nimiplatform/nimi');

  const rejected = [
    '',
    ' https://nimi.ai/',
    'https://nimi.ai/ ',
    'https://nimi.ai/\npath',
    'https://nimi.ai/\tpath',
    `https://nimi.ai/${'a'.repeat(2050)}`,
    'http://nimi.ai/',
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'data:text/html,<h1>x</h1>',
    'nimi-app://nimi.storybook/index.html',
    'https://user:pass@nimi.ai/', // pragma: allowlist secret
    'https://user@nimi.ai/',
    'https://localhost/',
    'https://localhost./',
    'https://localhost../',
    'https://sub.localhost/',
    'https://printer.local/',
    'https://metadata.google.internal/',
    'https://home.arpa/',
    'https://corp.home.arpa/',
    'https://foo.invalid/',
    'https://foo.test/',
    'https://router/',
    'https://127.0.0.1/',
    'https://127.0.0.1./',
    'https://127.0.0.2/',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://0177.0.0.1/',
    'https://10.0.0.1/',
    'https://172.16.0.1/',
    'https://192.168.1.1/',
    'https://169.254.169.254/',
    'https://198.18.0.1/',
    'https://8.8.8.8/',
    'https://[::1]/',
    'https://[::]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:0:127.0.0.1]/',
    'https://[::7f00:1]/',
    'https://[64:ff9b::127.0.0.1]/',
    'https://[fe80::1]/',
    'https://[2606:4700:4700::1111]/',
    'https://a..b.com/',
  ];
  for (const url of rejected) {
    assert.equal(parseManagedWebExternalUrl(url), undefined, `expected rejection for ${JSON.stringify(url)}`);
  }
});

test('SEC-6: evaluateManagedWebExternalOpenRequest enforces focus, visibility, disposition whitelist, postBody, and rolling 10s limit', () => {
  let clock = 10_000;
  const limiter = createRollingWindowRateLimiter({ maxEvents: 3, windowMs: 10_000, minIntervalMs: 500, now: () => clock });
  const call = (overrides: Partial<Parameters<typeof evaluateManagedWebExternalOpenRequest>[0]> = {}) =>
    evaluateManagedWebExternalOpenRequest({
      url: 'https://nimi.ai/guide',
      disposition: 'foreground-tab',
      hasPostBody: false,
      windowDestroyed: false,
      windowVisible: true,
      windowFocused: true,
      rateLimiter: limiter,
      ...overrides,
    });

  // Unfocused, invisible, destroyed, postBody, or non-whitelisted disposition are denied without consuming quota.
  assert.equal(call({ windowFocused: false }), undefined);
  assert.equal(call({ windowVisible: false }), undefined);
  assert.equal(call({ windowDestroyed: true }), undefined);
  assert.equal(call({ hasPostBody: true }), undefined);
  assert.equal(call({ disposition: 'other' }), undefined);
  assert.equal(call({ disposition: 'default' }), undefined);

  // Rolling 10s window: 3 events allowed with >= 500ms spacing.
  assert.equal(call(), 'https://nimi.ai/guide');
  clock += 200;
  assert.equal(call(), undefined); // < 500ms min interval
  clock += 400; // t = 10_600
  assert.equal(call({ disposition: 'new-window' }), 'https://nimi.ai/guide');
  clock += 600; // t = 11_200
  assert.equal(call({ disposition: 'background-tab' }), 'https://nimi.ai/guide');
  clock += 1_000; // t = 12_200 (3 events still inside [2_200, 12_200])
  assert.equal(call(), undefined);
  clock = 20_000; // first event at 10_000 expired cleanly
  assert.equal(call(), 'https://nimi.ai/guide');
});

test('external handoff requires consent to the exact URL from the live window', async () => {
  const lifetime = new AbortController();
  const prompts: string[] = [];
  const opened: string[] = [];
  let answer!: (approved: boolean) => void;
  const open = createManagedWebExternalOpener({
    signal: lifetime.signal,
    confirm: (url) => {
      prompts.push(url);
      return new Promise(resolve => { answer = resolve; });
    },
    open: async (url) => { opened.push(url); },
  });
  const request = {
    url: 'https://nimi.ai/docs', disposition: 'foreground-tab', hasPostBody: false,
    windowDestroyed: false, windowVisible: true, windowFocused: true,
    rateLimiter: createRollingWindowRateLimiter({ minIntervalMs: 0 }),
  };
  await open({ ...request, windowFocused: false });
  const cancelled = open(request);
  await open({ ...request, url: 'https://nimi.ai/other' });
  assert.deepEqual(prompts, [request.url]);
  assert.deepEqual(opened, []);
  answer(false);
  await cancelled;
  assert.deepEqual(opened, []);

  const approved = open(request);
  answer(true);
  await approved;
  assert.deepEqual(opened, [request.url]);

  const stale = open(request);
  lifetime.abort();
  answer(true);
  await stale;
  assert.deepEqual(opened, [request.url]);
});

test('on macOS only a last renderer crash releases the host for an explicit relaunch', () => {
  const first = { dead: false }, second = { dead: false };
  let quits = 0;
  const control = createManagedWebLifecycleController<typeof first>({
    platform: 'darwin',
    getWindows: () => [first, second].filter(w => !w.dead),
    isWindowDestroyed: w => w.dead,
    destroyWindow: w => { w.dead = true; },
    closeWindow: () => assert.fail(),
    createWindow: async () => assert.fail('Do not reopen automatically'),
    confirmUnload: async () => false,
    quitApp: () => { quits++; },
    unregisterBridge: () => {}, disposeChromeHost: () => {},
  });
  assert.equal(control.shouldQuitOnWindowAllClosed(), false);
  assert.equal(control.canActivate(), true);
  control.handleRendererGone(first);
  assert.equal(quits, 0);
  assert.equal(second.dead, false);
  control.handleRendererGone(second);
  control.handleRendererGone(second);
  assert.equal(quits, 1);
  control.markBeforeQuit();
  assert.equal(control.canActivate(), false);
  control.markWillQuit();
  assert.equal(control.canActivate(), false);
});

test('SEC-7: managed-web lifecycle handles unload confirmation, reload DoS blocking, cooldown consumption, Cmd+Q upgrade, immediate account revocation, and SIGTERM', async () => {
  type FakeWin = { id: number; destroyed: boolean };
  let clock = 1_000;
  let nextWinId = 1;
  const windows: FakeWin[] = [];
  let quitCount = 0;
  const closeRequests: FakeWin[] = [];
  let unregistered = 0;
  let chromeDisposed = 0;
  const pendingConfirms: Array<{
    win: FakeWin;
    signal: AbortSignal;
    resolve: (discard: boolean) => void;
  }> = [];
  const pendingLoadResolvers: Array<() => void> = [];

  const controller = createManagedWebLifecycleController<FakeWin>({
    platform: 'darwin',
    now: () => clock,
    cancelCooldownMs: 300,
    getWindows: () => windows.filter((w) => !w.destroyed),
    isWindowDestroyed: (w) => w.destroyed,
    closeWindow: (win) => { closeRequests.push(win); },
    destroyWindow: (w) => {
      if (w.destroyed) return;
      w.destroyed = true;
      controller.markWindowClosed(w);
    },
    createWindow: async (onConstructed) => {
      const win: FakeWin = { id: nextWinId++, destroyed: false };
      windows.push(win);
      controller.markWindowCreated();
      onConstructed();
      await new Promise<void>((resolve) => {
        pendingLoadResolvers.push(resolve);
      });
    },
    confirmUnload: (win, signal) =>
      new Promise<boolean>((resolve) => {
        pendingConfirms.push({ win, signal, resolve });
      }),
    quitApp: () => {
      quitCount += 1;
    },
    unregisterBridge: () => {
      unregistered += 1;
    },
    disposeChromeHost: () => {
      chromeDisposed += 1;
    },
  });

  // Bilingual copy sanity check
  assert.equal(buildManagedWebUnloadDialogCopy('Studio', 'zh-CN').buttons[1], '放弃并离开');
  assert.equal(buildManagedWebUnloadDialogCopy('Studio', 'en-US').buttons[1], 'Discard and leave');

  // 1. Clean close on macOS then new window -> reload does NOT trigger unload dialog.
  const win1: FakeWin = { id: nextWinId++, destroyed: false };
  windows.push(win1);
  controller.markWindowClose(win1);
  win1.destroyed = true;
  controller.markWindowClosed(win1);

  const win2: FakeWin = { id: nextWinId++, destroyed: false };
  windows.push(win2);
  controller.markWindowCreated();
  let prevented = false;
  controller.handleWillPreventUnload(win2, () => { prevented = true; });
  assert.equal(prevented, false);
  assert.equal(pendingConfirms.length, 0);

  // 2. Real close -> cancel -> immediate retry within 300ms cooldown consumes intent -> reload after cooldown does NOT pop dialog.
  controller.markWindowClose(win2);
  controller.handleWillPreventUnload(win2, () => { prevented = true; });
  assert.equal(pendingConfirms.length, 1);
  pendingConfirms.shift()!.resolve(false);
  await Promise.resolve();
  assert.equal(win2.destroyed, false);

  clock += 100;
  controller.markWindowClose(win2);
  controller.handleWillPreventUnload(win2, () => { prevented = true; });
  assert.equal(pendingConfirms.length, 0); // blocked by cooldown, and closingWindows consumed!

  clock += 400; // past cooldown
  controller.handleWillPreventUnload(win2, () => { prevented = true; });
  assert.equal(pendingConfirms.length, 0); // reload still blocked!

  const dirtyWindow: FakeWin = { id: nextWinId++, destroyed: false };
  controller.markWindowClose(dirtyWindow);
  controller.handleWillPreventUnload(dirtyWindow, () => assert.fail('close must await consent'));
  pendingConfirms.shift()!.resolve(true);
  await Promise.resolve();
  assert.deepEqual(closeRequests, [dirtyWindow]);
  assert.equal(dirtyWindow.destroyed, false);
  controller.markWindowClose(dirtyWindow);
  let allowedClose = false;
  controller.handleWillPreventUnload(dirtyWindow, () => { allowedClose = true; });
  assert.equal(allowedClose, true);
  controller.handleWillPreventUnload(dirtyWindow, () => assert.fail('consent must be consumed'));
  assert.equal(pendingConfirms.length, 0);
  controller.markWindowClosed(dirtyWindow);

  // 3. Close dialog open -> concurrent Cmd+Q upgrades intent -> Discard quits app cleanly.
  controller.markWindowClose(win2);
  controller.handleWillPreventUnload(win2, () => { prevented = true; });
  assert.equal(pendingConfirms.length, 1);
  controller.markBeforeQuit();
  pendingConfirms.shift()!.resolve(true);
  await Promise.resolve();
  assert.equal(quitCount, 1);
  assert.equal(win2.destroyed, false);

  // 4. Fresh controller: Cmd+Q dialog open -> account switch IMMEDIATELY aborts dialog & destroys old window, clears quit intent, and second invalidation mid-load IMMEDIATELY destroys replacement window!
  const windows2: FakeWin[] = [];
  const confirms2: typeof pendingConfirms = [];
  const loads2: Array<() => void> = [];
  let quits2 = 0;
  let unreg2 = 0;
  let disp2 = 0;
  let wid2 = 1;
  const ctrl2 = createManagedWebLifecycleController<FakeWin>({
    platform: 'win32',
    now: () => clock,
    getWindows: () => windows2.filter((w) => !w.destroyed),
    isWindowDestroyed: (w) => w.destroyed,
    closeWindow: () => assert.fail('revocation must destroy the window'),
    destroyWindow: (w) => {
      if (w.destroyed) return;
      w.destroyed = true;
      ctrl2.markWindowClosed(w);
    },
    createWindow: async (onConstructed) => {
      const w: FakeWin = { id: wid2++, destroyed: false };
      windows2.push(w);
      ctrl2.markWindowCreated();
      onConstructed();
      await new Promise<void>((resolve) => { loads2.push(resolve); });
    },
    confirmUnload: (w, signal) => new Promise<boolean>((resolve) => { confirms2.push({ win: w, signal, resolve }); }),
    quitApp: () => { quits2 += 1; },
    unregisterBridge: () => { unreg2 += 1; ctrl2.handleSessionInvalidated(); },
    disposeChromeHost: () => { disp2 += 1; },
  });

  const wA: FakeWin = { id: wid2++, destroyed: false };
  windows2.push(wA);
  ctrl2.markBeforeQuit();
  ctrl2.markWindowClose(wA);
  ctrl2.handleWillPreventUnload(wA, () => {});
  assert.equal(confirms2.length, 1);
  const firstConfirm = confirms2.shift()!;

  // Account switch fires while Cmd+Q modal is open -> immediate abort & destroy, replacement wB constructed synchronously!
  ctrl2.handleSessionInvalidated();
  assert.equal(firstConfirm.signal.aborted, true);
  assert.equal(wA.destroyed, true);
  assert.equal(windows2.length, 2);
  const wB = windows2[1]!;
  assert.equal(wB.destroyed, false);
  // Closing replacement window manually on Windows would quit (resettingRenderer already cleared after construction).
  assert.equal(ctrl2.shouldQuitOnWindowAllClosed(), true);

  // Stale dialog resolving later is a complete no-op.
  firstConfirm.resolve(true);
  await Promise.resolve();
  assert.equal(quits2, 0);

  // 2nd invalidation arrives while wB is still awaiting loadURL -> wB destroyed IMMEDIATELY, wC created after load settles!
  ctrl2.handleSessionInvalidated();
  assert.equal(wB.destroyed, true);
  assert.equal(windows2.length, 2); // creation coalesced until load settles
  loads2.shift()!();
  await new Promise((r) => setImmediate(r));
  assert.equal(windows2.length, 3);
  const wC = windows2[2]!;
  assert.equal(wC.destroyed, false);
  // New window reload does NOT inherit stale Cmd+Q quit intent!
  ctrl2.handleWillPreventUnload(wC, () => {});
  assert.equal(confirms2.length, 0);

  // 5. SIGTERM enters terminal state immediately, destroys live window without modal, and quits.
  ctrl2.handleSigterm();
  assert.equal(wC.destroyed, true);
  assert.equal(quits2, 1);
  let termPrevented = false;
  ctrl2.handleWillPreventUnload(wC, () => { termPrevented = true; });
  assert.equal(termPrevented, true);
  ctrl2.markWillQuit();
  ctrl2.markWillQuit();
  assert.equal(unreg2, 1);
  assert.equal(disp2, 1);
  assert.equal(windows2.length, 3);

  // 6. will-quit unregisters bridge cleanly without triggering respawn even though unregisterBridge calls handleSessionInvalidated.
  const windows3: FakeWin[] = [];
  let unreg3 = 0;
  let disp3 = 0;
  let created3 = 0;
  const ctrl3 = createManagedWebLifecycleController<FakeWin>({
    platform: 'win32',
    getWindows: () => windows3.filter((w) => !w.destroyed),
    isWindowDestroyed: (w) => w.destroyed,
    closeWindow: () => assert.fail('cleanup must not request a normal close'),
    destroyWindow: (w) => { w.destroyed = true; },
    createWindow: async (onConstructed) => { created3 += 1; onConstructed(); },
    confirmUnload: async () => false,
    quitApp: () => {},
    unregisterBridge: () => { unreg3 += 1; ctrl3.handleSessionInvalidated(); },
    disposeChromeHost: () => { disp3 += 1; },
  });
  windows3.push({ id: 1, destroyed: false });
  ctrl3.markWillQuit();
  assert.equal(unreg3, 1);
  assert.equal(disp3, 1);
  assert.equal(created3, 0);
  assert.equal(unregistered, 0);
  assert.equal(chromeDisposed, 0);
});

test('managed-web snapshot & protocol handler emit COOP/COEP/CORP on HTML, workers, shell assets, and payloads ONLY when cross_origin_isolation: true', async () => {
  // 1. Default (omitted): crossOriginIsolation is false, no COOP/COEP emitted on HTML, payloads, or shell assets (shell still keeps CORP: same-origin).
  const defaultRelease = createValidManagedWebReleaseDir();
  try {
    const defaultSnap = loadVerifiedManagedWebSnapshot(defaultRelease.dir, defaultRelease.digest, undefined, {
      platformShell: TEST_PLATFORM_SHELL,
    });
    assert.equal(defaultSnap.crossOriginIsolation, false);
    const defaultHandler = createManagedWebProtocolHandler(defaultSnap);
    for (const url of [
      'nimi-app://nimi.shijing/',
      'nimi-app://nimi.shijing/index.html',
      'nimi-app://nimi.shijing/assets/app.mjs',
      `nimi-app://nimi.shijing/__nimi/shell/${TEST_PLATFORM_SHELL.version}/shell.js`,
      `nimi-app://nimi.shijing/__nimi/shell/${TEST_PLATFORM_SHELL.version}/agent-center.js`,
    ]) {
      const resp = defaultHandler(new Request(url));
      assert.equal(resp.status, 200, url);
      assert.equal(resp.headers.get('cross-origin-opener-policy'), null, url);
      assert.equal(resp.headers.get('cross-origin-embedder-policy'), null, url);
    }
    const defaultShell = defaultHandler(new Request(`nimi-app://nimi.shijing/__nimi/shell/${TEST_PLATFORM_SHELL.version}/shell.js`));
    assert.equal(defaultShell.headers.get('cross-origin-resource-policy'), 'same-origin');
    const defaultHtml = defaultHandler(new Request('nimi-app://nimi.shijing/index.html'));
    assert.equal(defaultHtml.headers.get('cross-origin-resource-policy'), null);
  } finally {
    rmSync(defaultRelease.dir, { recursive: true, force: true });
  }

  // 2. Opt-in cross_origin_isolation: true emits COOP, COEP, and CORP on HTML, JS/workers/worklets, 206 Range slices, and /__nimi/shell/*.
  const isolatedDeclaration = [
    'schema_version: 2',
    'app_id: nimi.shijing',
    'version: 0.1.12',
    'carriers: [managed-web]',
    'locales:',
    '  en: { display_name: ShiJing, summary: Test }',
    'display_name: 时镜',
    'surface_tone: auto',
    'access_mode: auth-required',
    'cross_origin_isolation: true',
    'app_access: [runtime.consume]',
    'ai_slots:',
    '  - slot_id: main',
    '    capability_contract: text.generate',
    'capability_contract_refs: [text.generate]',
    '',
  ].join('\n');
  const isolatedRelease = createValidManagedWebReleaseDir(isolatedDeclaration);
  try {
    const isolatedSnap = loadVerifiedManagedWebSnapshot(isolatedRelease.dir, isolatedRelease.digest, undefined, {
      platformShell: TEST_PLATFORM_SHELL,
    });
    assert.equal(isolatedSnap.crossOriginIsolation, true);
    const isolatedHandler = createManagedWebProtocolHandler(isolatedSnap);

    for (const url of [
      'nimi-app://nimi.shijing/',
      'nimi-app://nimi.shijing/index.html',
      'nimi-app://nimi.shijing/assets/app.mjs',
      `nimi-app://nimi.shijing/__nimi/shell/${TEST_PLATFORM_SHELL.version}/shell.js`,
      `nimi-app://nimi.shijing/__nimi/shell/${TEST_PLATFORM_SHELL.version}/agent-center.js`,
    ]) {
      const resp = isolatedHandler(new Request(url));
      assert.equal(resp.status, 200, url);
      assert.equal(resp.headers.get('cross-origin-opener-policy'), 'same-origin', url);
      assert.equal(resp.headers.get('cross-origin-embedder-policy'), 'require-corp', url);
      assert.equal(resp.headers.get('cross-origin-resource-policy'), 'same-origin', url);
    }

    const rangeResp = isolatedHandler(new Request('nimi-app://nimi.shijing/assets/media.mp4', {
      headers: { range: 'bytes=0-3' },
    }));
    assert.equal(rangeResp.status, 206);
    assert.equal(rangeResp.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(rangeResp.headers.get('cross-origin-embedder-policy'), 'require-corp');
    assert.equal(rangeResp.headers.get('cross-origin-resource-policy'), 'same-origin');
  } finally {
    rmSync(isolatedRelease.dir, { recursive: true, force: true });
  }

  // 3. Invalid non-boolean cross_origin_isolation fails closed in both installed snapshot and dev project metadata.
  const invalidRelease = createValidManagedWebReleaseDir([
    'schema_version: 2',
    'app_id: nimi.shijing',
    'version: 0.1.12',
    'carriers: [managed-web]',
    'display_name: 时镜',
    'cross_origin_isolation: "true"',
    'capability_contract_refs: [text.generate]',
  ].join('\n'));
  try {
    assert.throws(
      () => loadVerifiedManagedWebSnapshot(invalidRelease.dir, invalidRelease.digest, undefined, {
        platformShell: TEST_PLATFORM_SHELL,
      }),
      /managed-web-declaration-contract-invalid/u,
    );
  } finally {
    rmSync(invalidRelease.dir, { recursive: true, force: true });
  }

  const devDir = mkdtempSync(path.join(os.tmpdir(), 'nimi-managed-web-dev-coi-'));
  try {
    writeFileSync(path.join(devDir, 'nimi.app.yaml'), [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'carriers: [managed-web]',
      'cross_origin_isolation: true',
      'locales:',
      '  en: { display_name: ShiJing Dev, summary: Dev }',
    ].join('\n'), 'utf8');
    assert.equal(loadDevManagedWebProjectMetadata(devDir).crossOriginIsolation, true);

    writeFileSync(path.join(devDir, 'nimi.app.yaml'), [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'carriers: [managed-web]',
      'cross_origin_isolation: "yes"',
      'locales:',
      '  en: { display_name: ShiJing Dev, summary: Dev }',
    ].join('\n'), 'utf8');
    assert.throws(() => loadDevManagedWebProjectMetadata(devDir), /managed-web-dev-manifest-invalid/u);
  } finally {
    rmSync(devDir, { recursive: true, force: true });
  }
});
