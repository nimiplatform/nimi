import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as rootEntry from '../src/index.js';
import * as runtimeEntry from '../src/runtime.js';
import * as mobile from '../src/mobile.js';

const pkgRoot = path.resolve(import.meta.dirname, '..');
const distDir = path.join(pkgRoot, 'dist');
const browserDir = path.join(distDir, 'browser');

describe('@nimiplatform/app-shell package contract & precompiled browser bundles', () => {
  it('enforces strict 3-subpath package.json with zero Kit/React/Tailwind dependencies and Capacitor Android plugin metadata', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));

    expect(pkg.name).toBe('@nimiplatform/app-shell');
    expect(pkg.type).toBe('module');
    expect(pkg.private).toBe(false);
    expect(Object.keys(pkg.exports).sort()).toEqual(['.', './mobile', './runtime']);
    expect(pkg.exports['./connect-page']).toBeUndefined();

    // Dependencies: ONLY @nimiplatform/sdk (zero React, Tailwind, Kit!)
    expect(Object.keys(pkg.dependencies)).toEqual(['@nimiplatform/sdk']);
    expect(pkg.dependencies['@nimiplatform/kit']).toBeUndefined();
    expect(pkg.dependencies.react).toBeUndefined();
    expect(pkg.dependencies.tailwindcss).toBeUndefined();

    // Optional Capacitor peerDependencies + metadata
    expect(pkg.peerDependencies).toMatchObject({
      '@capacitor/core': '^8.0.0',
      '@capacitor/app': '^8.0.0',
      '@capacitor/browser': '^8.0.0',
    });
    expect(pkg.peerDependenciesMeta['@capacitor/core'].optional).toBe(true);
    expect(pkg.peerDependenciesMeta['@capacitor/app'].optional).toBe(true);
    expect(pkg.peerDependenciesMeta['@capacitor/browser'].optional).toBe(true);
    expect(pkg.capacitor).toEqual({ android: { src: 'android' } });
    expect(pkg.sideEffects).toEqual(['./dist/mobile.js', './dist/runtime.js']);

    // Migrated Android plugin sources exist
    expect(
      fs.existsSync(
        path.join(pkgRoot, 'android/src/main/java/ai/nimi/appshell/auth/NimiAppAccessPlugin.java'),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(pkgRoot, 'android/src/main/java/ai/nimi/appshell/auth/CoordinationHttpClient.java'),
      ),
    ).toBe(true);
    expect(fs.existsSync(path.join(pkgRoot, 'android/build.gradle'))).toBe(true);
  });

  it('produces all 3 subpath dist entries, <2 KB runtime-free root index.js, and verified browser bundles with SHA-256 manifest', () => {
    const expectedFiles = [
      'index.js',
      'index.d.ts',
      'runtime.js',
      'runtime.d.ts',
      'mobile.js',
      'mobile.d.ts',
      'browser/shell.js',
      'browser/shell-preload.js',
      'browser/agent-center.js',
      'browser/manifest.json',
    ];
    for (const rel of expectedFiles) {
      expect(fs.existsSync(path.join(distDir, rel)), `missing dist/${rel}`).toBe(true);
    }

    // Locked 1A: NO tunnel-sw.js
    expect(fs.existsSync(path.join(browserDir, 'tunnel-sw.js'))).toBe(false);

    // Root index.js is strictly <2 KB and runtime-free
    const rootJs = fs.readFileSync(path.join(distDir, 'index.js'), 'utf8');
    expect(Buffer.byteLength(rootJs, 'utf8')).toBeLessThan(2048);
    expect(rootJs).not.toMatch(/customElements\.define|attachShadow|@nimiplatform\/sdk/u);

    // shell.js is a standalone zero-Kit, zero-Node, zero-React browser ESM bundle
    const shellJs = fs.readFileSync(path.join(browserDir, 'shell.js'), 'utf8');
    expect(shellJs).not.toContain('@nimiplatform/kit');
    expect(shellJs).not.toContain('@grpc/grpc-js');
    expect(shellJs).not.toMatch(/["']node:/u);
    expect(shellJs).not.toMatch(/\brequire\s*\(/u);

    const agentJs = fs.readFileSync(path.join(browserDir, 'agent-center.js'), 'utf8');
    expect(shellJs).toContain('./agent-center.js');
    expect(shellJs).not.toContain('data-nimi-app-agent-center-entry');
    expect(agentJs).toContain('data-nimi-app-agent-center-entry');
    expect(agentJs).not.toMatch(/customElements\.define\(|@import ["']|@source ["']/u);

    // shell-preload.js never uses `class extends WebSocket`
    const preloadJs = fs.readFileSync(path.join(browserDir, 'shell-preload.js'), 'utf8');
    expect(preloadJs).not.toMatch(/extends\s+WebSocket/u);

    // Verify manifest.json digests match actual browser bundle bytes
    const manifest = JSON.parse(fs.readFileSync(path.join(browserDir, 'manifest.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
    expect(manifest.package).toBe('@nimiplatform/app-shell');
    expect(manifest.version).toBe(pkg.version);
    for (const filename of ['shell.js', 'shell-preload.js', 'agent-center.js'] as const) {
      const entry = manifest.files[filename];
      const bytes = fs.readFileSync(path.join(browserDir, filename));
      const actualSha = createHash('sha256').update(bytes).digest('hex');
      const actualSri = `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
      expect(entry.bytes).toBe(bytes.byteLength);
      expect(entry.sha256).toBe(actualSha);
      expect(entry.integrity).toBe(actualSri);
    }

    // Verify dist/mobile.js registers Shadow DOM shell elements & exports mount helpers WITHOUT importing ./runtime.js
    const mobileJs = fs.readFileSync(path.join(distDir, 'mobile.js'), 'utf8');
    expect(mobileJs).not.toMatch(/['"]\.\/runtime(?:\.js)?['"]/u);
    expect(mobileJs).toContain('registerNimiShellElements');
    expect(mobileJs).toContain('ensureNimiShellMounted');
    expect(mobileJs).toContain('waitForNimiShell');
    expect(mobileJs).toContain('getNimiShell');
  });

  it('@nimiplatform/app-shell/mobile registers only the shell and model picker without importing ./runtime', async () => {
    expect(typeof rootEntry.requireNimiRuntime).toBe('function');
    expect(typeof rootEntry.isNimiConnectionRequiredResult).toBe('function');
    expect(typeof rootEntry.isNimiSlotReady).toBe('function');
    expect(rootEntry.NIMI_CONNECTION_REQUIRED_REASON_CODE).toBe('NIMI_CONNECTION_REQUIRED');
    expect(runtimeEntry.requireNimiRuntime).toBe(rootEntry.requireNimiRuntime);
    expect(runtimeEntry.isNimiConnectionRequiredResult).toBe(rootEntry.isNimiConnectionRequiredResult);
    expect(runtimeEntry.isNimiSlotReady).toBe(rootEntry.isNimiSlotReady);
    expect(runtimeEntry.NIMI_CONNECTION_REQUIRED_REASON_CODE).toBe('NIMI_CONNECTION_REQUIRED');
    expect(typeof mobile.requireNimiRuntime).toBe('function');
    expect(typeof mobile.isNimiConnectionRequiredResult).toBe('function');
    expect(typeof mobile.isNimiSlotReady).toBe('function');
    expect(mobile.NIMI_CONNECTION_REQUIRED_REASON_CODE).toBe('NIMI_CONNECTION_REQUIRED');
    expect(typeof mobile.installNimiShellPreload).toBe('function');
    expect(typeof mobile.ensureNimiShellMounted).toBe('function');
    expect(typeof mobile.waitForNimiShell).toBe('function');
    expect(typeof mobile.getNimiShell).toBe('function');
    expect(customElements.get('nimi-shell')).toBeDefined();
    expect(customElements.get('nimi-status-pill')).toBeUndefined();
    expect(customElements.get('nimi-model-pill')).toBeDefined();

    document.body.replaceChildren();
    const mounted = mobile.ensureNimiShellMounted(document);
    expect(mounted).not.toBeNull();
    expect(mobile.getNimiShell(document)).toBe(mounted);
    await expect(mobile.waitForNimiShell({ root: document })).resolves.toBe(mounted);
    mounted?.remove();
  });
});
