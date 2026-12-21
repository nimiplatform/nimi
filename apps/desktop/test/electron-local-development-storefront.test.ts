import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import type { StorefrontPreview } from '@nimiplatform/storefront-ui/core';
import {
  createElectronShellFileProtocolHost,
  type NimiElectronLocalDevelopmentControl,
  type NimiElectronLocalDevelopmentRegistration,
  type NimiElectronShellFileProtocolHost,
} from '@nimiplatform/kit/shell/electron/main';
import { ElectronLocalDevelopmentHost } from '../src-electron/local-development-host.js';
import { WebDevApprovalStore } from '../src-electron/local-development-web.js';

const HANDLE = 'ab'.repeat(32);

function makeRegistration(projectRoot: string): NimiElectronLocalDevelopmentRegistration {
  return {
    registrationHandle: HANDLE,
    project: {
      appId: 'nimi.shijing',
      displayName: 'ShiJing',
      canonicalProjectRoot: projectRoot,
      canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'),
      shell: 'electron',
      appAccess: ['text.generate'],
      sourceGeneration: 1,
      declarationGeneration: 1,
    },
    registeredAtUnixMs: 1_721_000_000_000,
    updatedAtUnixMs: 1_722_000_000_000,
  };
}

function makeControl(projectRoot: string): NimiElectronLocalDevelopmentControl {
  const reg = makeRegistration(projectRoot);
  return {
    register: async () => reg,
    listRegistrations: async () => [reg],
    removeRegistration: async () => undefined,
    launch: async () => ({
      processId: 10,
      bindDeadlineUnixMs: Date.now() + 10_000,
      hostProfileRoot: path.join(projectRoot, '.host-profile'),
    }),
    access: async () => ({
      available: true,
      reasonCode: 'ACTION_EXECUTED',
      executionScopeRef: `execution_scope_${'A'.repeat(43)}`,
    }),
    hostStatus: async () => ({ running: false, exitCode: null }),
    focusHost: async () => undefined,
    terminateHost: async () => undefined,
    endRun: async () => undefined,
    connectLocalDevelopmentWebPeer: async () => ({
      connectionId: 'dev-conn-1',
      answerSdp: 'v=0\r\n',
      expiresAtUnixMs: Date.now() + 60_000,
    }),
    disconnectLocalDevelopmentWebPeers: async ({ connectionIds }) => ({
      closedPeers: connectionIds.length,
    }),
  };
}

function makeTrackedProtocolHost() {
  const granted = new Set<string>();
  const unregistered: string[] = [];
  const inner = createElectronShellFileProtocolHost({
    protocol: {
      registerSchemesAsPrivileged: () => undefined,
      handle: () => undefined,
    },
  });
  const host: NimiElectronShellFileProtocolHost = {
    ...inner,
    registerReadableFile: async (absolutePath, scope) => {
      const canonical = await inner.registerReadableFile(absolutePath, scope);
      granted.add(canonical);
      return canonical;
    },
    unregisterReadableFile: async (absolutePath) => {
      unregistered.push(absolutePath);
      granted.delete(absolutePath);
      await inner.unregisterReadableFile?.(absolutePath);
    },
  };
  return { host, granted, unregistered };
}

describe('ElectronLocalDevelopmentHost local_development_project_storefront', () => {
  it('reads declared project translations without media, a Store entry or asset access', async (t) => {
    const project = await mkdtemp(path.join(os.tmpdir(), 'nimi-project-intro-'));
    t.after(() => rm(project, { recursive: true, force: true }));
    const labels = { en: { display_name: 'Garden', summary: 'Home garden' }, zh: { display_name: '花园', summary: '我的花园' } };
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify({
      schema_version: 2, app_id: 'nimi.shijing', locales: labels,
    }));
    await writeFile(path.join(project, 'NIMI_APP.md'), '# Garden');
    const tracked = makeTrackedProtocolHost();
    const host = new ElectronLocalDevelopmentHost(makeControl(project), project, undefined, undefined, undefined, undefined, tracked.host);
    t.after(() => host.shutdown());
    const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
    const payload = { selector: row!.selector };
    const read = async () => {
      const { storefront } = await host.invoke('local_development_project_storefront', { payload }) as {
        storefront: { preview?: unknown; locales: { locale: string; displayName: string; summary: string; introductionMarkdown?: string | null }[] };
      };
      assert.ok(storefront);
      assert.equal(storefront.preview, undefined);
      assert.equal(tracked.granted.size, 0);
      return storefront.locales.find(item => item.locale === 'zh')!;
    };
    const missing = await read();
    assert.equal(missing.displayName, '花园');
    assert.equal(missing.summary, '我的花园');
    assert.equal(missing.introductionMarkdown, undefined);
    await writeFile(path.join(project, 'NIMI_APP.zh.md'), '# 让花园动起来');
    assert.equal((await read()).introductionMarkdown, '# 让花园动起来');
    await writeFile(path.join(project, 'NIMI_APP.zh.md'), Buffer.from([0xff]));
    assert.equal((await read()).introductionMarkdown, null);
  });

  it('opens a local bilingual v2 presentation and releases grants from a failed image read', async (t) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nimi-dev-storefront-v2-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const project = path.join(root, 'app');
    await mkdir(project);
    for (const [file, w, h] of [['icon.png', 512, 512], ['card.webp', 1280, 720], ['hero.webp', 1920, 720]] as const) {
      await sharp({ create: { width:w, height:h, channels:3, background:'seagreen' } }).toFile(path.join(project, file));
    }
    const labels = { en:'Garden', zh:'花园' };
    const topLocale = (name: string) => ({ display_name: name, summary: name });
    const sfLocale = (name: string) => ({ tagline: name, highlights: [] as unknown[] });
    const poster = (id:string) => ({ id, kind:'poster', target_carrier:'desktop', is_fictional_sample:true, default:'card.webp', alt:labels, title:labels, caption:labels });
    const manifest = {
      schema_version: 2,
      app_id: 'nimi.shijing',
      locales: { en: topLocale('Garden'), zh: topLocale('花园') },
      metadata: {
        icon: 'icon.png',
        storefront: {
          schema_version: 2,
          default_locale: 'en',
          primary_genre: 'lifestyle',
          secondary_genres: [],
          tag_ids: [],
          brand: { accent_color: '#257050', surface_tone: 'light' },
          locales: { en: sfLocale('Garden'), zh: sfLocale('花园') } as Record<string, Record<string, unknown>>,
          media: {
            capsule_wide: { default: 'card.webp', alt: labels },
            hero_banner: { default: 'missing.webp', alt: labels },
            showcase: [poster('first'), poster('second')],
          },
        },
      },
    };
    await writeFile(path.join(project, 'NIMI_APP.md'), '# Garden');
    await writeFile(path.join(project, 'NIMI_APP.zh.md'), '# 花园');
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));
    const tracked = makeTrackedProtocolHost();
    const host = new ElectronLocalDevelopmentHost(makeControl(project), root, undefined, undefined, undefined, undefined, tracked.host);
    t.after(() => host.shutdown());
    const [registration] = await host.invoke('local_development_registrations_list', {}) as Array<{selector:string}>;
    const payload = {selector:registration!.selector};
    const read = () => host.invoke('local_development_project_storefront', {payload});
    const partial = await read() as {
      storefront: {
        preview?: StorefrontPreview;
        previewError?: string;
        category: string;
        locales: readonly { locale: string; displayName: string }[];
      };
    };
    assert.equal(partial.storefront.preview, undefined);
    assert.match(partial.storefront.previewError ?? '', /missing\.webp/);
    assert.equal(partial.storefront.category, 'lifestyle');
    assert.equal(partial.storefront.locales.length, 2);
    assert.equal(tracked.granted.size, 0);
    manifest.metadata.storefront.media.hero_banner.default = 'hero.webp';
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));
    const { storefront:{preview} } = await read() as {
      storefront:{ preview: StorefrontPreview & { missing_introductions?: readonly { locale: string; file: string }[] } };
    };
    assert.equal(preview.locales.en?.display_name, 'Garden');
    assert.equal(preview.locales.en?.summary, 'Garden');
    assert.equal(preview.locales.zh?.display_name, '花园');
    assert.equal(preview.locales.zh?.summary, '花园');
    assert.equal(preview.locales.zh?.introduction_markdown, '# 花园');
    assert.equal(preview.missing_introductions, undefined);
    assert.equal(preview.media.hero_banner?.default.width, 1920);
    assert.match(preview.media.showcase[0]!.default.url, /^nimi-shell-file:/);
    assert.equal(tracked.granted.size, 3);

    // Slim v2 storefront without hero_banner, highlights, secondary_genres, tag_ids, and with 1 showcase poster succeeds.
    const slimManifest = structuredClone(manifest) as Record<string, unknown>;
    const slimSf = (slimManifest.metadata as Record<string, Record<string, unknown>>).storefront!;
    delete slimSf.secondary_genres;
    delete slimSf.tag_ids;
    const slimMedia = slimSf.media as Record<string, unknown>;
    delete slimMedia.hero_banner;
    slimMedia.showcase = (slimMedia.showcase as unknown[]).slice(0, 1);
    const slimLocales = slimSf.locales as Record<string, Record<string, unknown>>;
    delete slimLocales.en!.highlights;
    delete slimLocales.zh!.highlights;
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(slimManifest));
    const slimResult = await read() as {
      storefront: { preview?: StorefrontPreview; previewError?: string };
    };
    assert.equal(slimResult.storefront.previewError, undefined);
    assert.equal(slimResult.storefront.preview?.media.hero_banner, undefined);
    assert.equal(slimResult.storefront.preview?.media.showcase.length, 1);
    assert.deepEqual(slimResult.storefront.preview?.secondary_genres, []);
    assert.deepEqual(slimResult.storefront.preview?.tag_ids, []);
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));

    // Duplicating display_name or summary inside metadata.storefront.locales.<lang> is forbidden in v2.
    manifest.metadata.storefront.locales.zh = { ...sfLocale('花园'), display_name: '花园' };
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));
    const duplicatedLocalePreview = await read() as {
      storefront: { preview?: StorefrontPreview; previewError?: string };
    };
    assert.equal(duplicatedLocalePreview.storefront.preview, undefined);
    assert.match(duplicatedLocalePreview.storefront.previewError ?? '', /must not duplicate display_name or summary/u);
    manifest.metadata.storefront.locales.zh = sfLocale('花园');
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));

    // A v2 storefront locale requires a matching top-level locales.<lang> entry.
    const savedZhLocale = manifest.locales.zh;
    delete (manifest.locales as Record<string, unknown>).zh;
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));
    const missingTopLocalePreview = await read() as {
      storefront: { preview?: StorefrontPreview; previewError?: string };
    };
    assert.equal(missingTopLocalePreview.storefront.preview, undefined);
    assert.match(missingTopLocalePreview.storefront.previewError ?? '', /requires a matching top-level locales\.zh entry/u);
    manifest.locales.zh = savedZhLocale;
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));

    const zhEntry = manifest.metadata.storefront.locales.zh;
    const retired = { ...zhEntry, introduction_file: 'other.md' };
    manifest.metadata.storefront.locales.zh = retired;
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));
    const rejected = await read() as { storefront: { preview?: StorefrontPreview; previewError?: string } };
    assert.equal(rejected.storefront.preview, undefined);
    assert.match(rejected.storefront.previewError ?? '', /introduction_file/u);
    manifest.metadata.storefront.locales.zh = zhEntry;
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));

    // Removing the implicit translated introduction must surface missing_introductions
    // explicitly instead of silently copying canonical English NIMI_APP.md into zh.
    await rm(path.join(project, 'NIMI_APP.zh.md'));
    const { storefront: { preview: missingLocalePreview } } = await read() as {
      storefront: { preview: StorefrontPreview & { missing_introductions?: readonly { locale: string; file: string }[] } };
    };
    assert.equal(missingLocalePreview.locales.en?.introduction_markdown, '# Garden');
    assert.equal(missingLocalePreview.locales.zh?.introduction_markdown, undefined);
    assert.deepEqual(missingLocalePreview.missing_introductions, [{ locale: 'zh', file: 'NIMI_APP.zh.md' }]);

    // NIMI_APP.en.md is strictly forbidden in v2.
    await writeFile(path.join(project, 'NIMI_APP.zh.md'), '# 花园');
    await writeFile(path.join(project, 'NIMI_APP.en.md'), '# Forbidden English duplicate');
    const forbiddenPreview = await read() as {
      storefront: { preview?: StorefrontPreview; previewError?: string };
    };
    assert.equal(forbiddenPreview.storefront.preview, undefined);
    assert.match(forbiddenPreview.storefront.previewError ?? '', /NIMI_APP\.en\.md is forbidden/u);
    await rm(path.join(project, 'NIMI_APP.en.md'));

    // v2 requires default_locale: en because root NIMI_APP.md is always canonical English.
    manifest.metadata.storefront.default_locale = 'zh';
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));
    const zhDefaultPreview = await read() as {
      storefront: { preview?: StorefrontPreview; previewError?: string };
    };
    assert.equal(zhDefaultPreview.storefront.preview, undefined);
    assert.match(zhDefaultPreview.storefront.previewError ?? '', /default_locale must be en/u);
    manifest.metadata.storefront.default_locale = 'en';
    await writeFile(path.join(project, 'nimi.app.yaml'), JSON.stringify(manifest));

    await host.invoke('local_development_registration_remove', {payload});
    assert.equal(tracked.granted.size, 0);

    await t.test('Web project preview stays bound to its approved account and live Web registration', async () => {
      const reg = makeRegistration(project);
      const webReg: NimiElectronLocalDevelopmentRegistration = { ...reg, project: { ...reg.project, shell: 'web' } };
      let rows = [webReg];
      let enabled = true;
      let accountId = 'other-account';
      let revision = 1;
      let switchDuringRead = false;
      const webAssets = makeTrackedProtocolHost();
      await new WebDevApprovalStore(root).approve('test-realm', 'approved-account', HANDLE);
      const webHost = new ElectronLocalDevelopmentHost(
        { ...makeControl(project), listRegistrations: async () => rows }, root, undefined, undefined,
        undefined, undefined, webAssets.host, {
          readDeveloperModeStatus: async () => ({ state: enabled ? 'enabled' : 'disabled', revision: 2 }),
          readAccountSessionStatus: async () => ({
            state: 'authenticated', authorizationRevision: String(switchDuringRead ? ++revision : revision),
            accountProjection: { realmEnvironmentId: 'test-realm', accountId, displayName: 'Developer' },
          }),
        },
      );
      t.after(() => webHost.shutdown());
      assert.deepEqual(await webHost.invoke('local_development_registrations_list', {}), []);
      const [web] = await webHost.invoke('local_development_web_registrations_list', {}) as {selector: string}[];
      assert.ok(web);
      const query = { payload: { selector: web.selector } };
      const readWeb = () => webHost.invoke('local_development_project_storefront', query);
      await assert.rejects(webHost.invoke('local_development_registration_start', query), /registration-not-found/);
      await assert.rejects(readWeb(), /account-required/);
      accountId = 'approved-account';
      const result = await readWeb() as { storefront: { preview: StorefrontPreview } };
      assert.equal(result.storefront.preview.locales.en?.introduction_markdown, '# Garden');
      assert.match(result.storefront.preview.media.showcase[0]!.default.url, /^nimi-shell-file:/);
      assert.equal(webAssets.granted.size, 3);
      await webHost.invoke('local_development_web_storefront_close', query);
      assert.equal(webAssets.granted.size, 0);
      await readWeb();
      webHost.observeAccountProjection(null);
      await t.waitFor(() => assert.equal(webAssets.granted.size, 0), { interval: 5, timeout: 1000 });
      await readWeb();
      enabled = false;
      await assert.rejects(readWeb(), /developer-mode-disabled/);
      assert.equal(webAssets.granted.size, 0);
      enabled = true;
      switchDuringRead = true;
      await assert.rejects(readWeb(), /account-required/);
      assert.equal(webAssets.granted.size, 0);
      switchDuringRead = false;
      rows = [];
      await assert.rejects(readWeb(), /registration-not-found/);
      assert.deepEqual(await webHost.invoke('local_development_web_registrations_list', {}), []);
      await assert.rejects(readWeb(), /registration-not-found/);
    });
  });
  it('reads bilingual markdown + v2 storefront images via nimi-shell-file, enforces realpath containment, revokes replaced/removed grants, and rejects v1 storefronts', async (context) => {
    const tempParent = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nimi-dev-storefront-')));
    const homeDir = path.join(tempParent, 'home');
    const projectRoot = path.join(tempParent, 'project');
    const outsideDir = path.join(tempParent, 'outside');
    await mkdir(homeDir, { recursive: true });
    await mkdir(path.join(projectRoot, 'assets', 'storefront'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    context.after(async () => {
      await rm(tempParent, { recursive: true, force: true });
    });

    const iconPng = path.join(projectRoot, 'assets', 'storefront', 'icon.png');
    const coverEn = path.join(projectRoot, 'assets', 'storefront', 'cover-en.webp');
    const heroEn = path.join(projectRoot, 'assets', 'storefront', 'hero-en.webp');
    const shot1 = path.join(projectRoot, 'assets', 'storefront', 'shot-1.webp');
    const shot2 = path.join(projectRoot, 'assets', 'storefront', 'shot-2.webp');
    const outsidePng = path.join(outsideDir, 'secret.png');
    await sharp({ create: { width: 512, height: 512, channels: 3, background: 'seagreen' } }).toFile(iconPng);
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: 'seagreen' } }).toFile(coverEn);
    await sharp({ create: { width: 1920, height: 720, channels: 3, background: 'steelblue' } }).toFile(heroEn);
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: 'goldenrod' } }).toFile(shot1);
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: 'coral' } }).toFile(shot2);
    await sharp({ create: { width: 512, height: 512, channels: 3, background: 'crimson' } }).toFile(outsidePng);

    let symlinkCreated = false;
    const symlinkShot = path.join(projectRoot, 'assets', 'storefront', 'escape.png');
    try {
      await symlink(outsidePng, symlinkShot);
      symlinkCreated = true;
    } catch {
      // Windows without developer mode/elevation may refuse file symlinks; traversal path still tested.
    }

    const labels = { en: 'ShiJing', zh: '时镜' };
    const makeV2Manifest = (posterPaths: readonly string[]) => ({
      schema_version: 2,
      app_id: 'nimi.shijing',
      carriers: ['managed-web'],
      locales: {
        en: { display_name: 'ShiJing', summary: 'Local AI temporal mirror' },
        zh: { display_name: '时镜', summary: '本地 AI 时间镜' },
      },
      metadata: {
        icon: 'assets/storefront/icon.png',
        storefront: {
          schema_version: 2,
          default_locale: 'en',
          primary_genre: 'companions-worlds',
          secondary_genres: [],
          tag_ids: ['local'],
          brand: { accent_color: '#257050', surface_tone: 'light' },
          locales: {
            en: { tagline: 'Temporal mirror', highlights: [] },
            zh: { tagline: '时间镜', highlights: [] },
          },
          media: {
            capsule_wide: { default: 'assets/storefront/cover-en.webp', alt: labels },
            hero_banner: { default: 'assets/storefront/hero-en.webp', alt: labels },
            showcase: posterPaths.map((file, idx) => ({
              id: `shot-${idx + 1}`,
              kind: 'poster',
              target_carrier: 'desktop',
              is_fictional_sample: true,
              default: file,
              alt: labels,
              title: labels,
              caption: labels,
            })),
          },
        },
      },
    });

    await writeFile(path.join(projectRoot, 'NIMI_APP.md'), '# ShiJing\n\nEnglish introduction.');
    await writeFile(path.join(projectRoot, 'NIMI_APP.zh.md'), '# 时镜\n\n中文介绍。');
    await writeFile(
      path.join(projectRoot, 'nimi.app.yaml'),
      JSON.stringify(makeV2Manifest(['assets/storefront/shot-1.webp', 'assets/storefront/cover-en.webp'])),
    );

    const tracked = makeTrackedProtocolHost();
    const host = new ElectronLocalDevelopmentHost(
      makeControl(projectRoot),
      homeDir,
      undefined,
      undefined,
      undefined,
      undefined,
      tracked.host,
    );
    context.after(async () => {
      await host.shutdown();
    });

    const registrations = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
    assert.equal(registrations.length, 1);
    const devSelector = registrations[0]!.selector;

    const first = await host.invoke('local_development_project_storefront', {
      payload: { selector: devSelector },
    }) as {
      selector: string;
      storefront: {
        preview?: StorefrontPreview;
        previewError?: string;
        category: string;
        defaultLocale: string;
        locales: Array<{ locale: string; displayName: string; introductionMarkdown?: string | null }>;
      } | null;
    };

    assert.equal(first.selector, devSelector);
    assert.ok(first.storefront?.preview);
    assert.equal(first.storefront.category, 'companions-worlds');
    assert.equal(first.storefront.defaultLocale, 'en');
    const zhLocale = first.storefront.locales.find((item) => item.locale === 'zh');
    assert.equal(zhLocale?.displayName, '时镜');
    assert.match(zhLocale?.introductionMarkdown ?? '', /中文介绍/);
    assert.match(first.storefront.preview.media.capsule_wide.default.url, /^nimi-shell-file:\/\/local\//);
    assert.equal(await tracked.host.hasReadableFile(shot1), true);
    assert.equal(await tracked.host.hasReadableFile(outsidePng), false);

    // Path traversal and symlink escape fail preview and leave zero new grants for outside files.
    await writeFile(
      path.join(projectRoot, 'nimi.app.yaml'),
      JSON.stringify(makeV2Manifest(['../outside/secret.png', 'assets/storefront/cover-en.webp'])),
    );
    const traversal = await host.invoke('local_development_project_storefront', {
      payload: { selector: devSelector },
    }) as typeof first;
    assert.equal(traversal.storefront?.preview, undefined);
    assert.match(traversal.storefront?.previewError ?? '', /unavailable/u);
    assert.equal(await tracked.host.hasReadableFile(outsidePng), false);

    if (symlinkCreated) {
      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        JSON.stringify(makeV2Manifest(['assets/storefront/escape.png', 'assets/storefront/cover-en.webp'])),
      );
      const symlinkEscape = await host.invoke('local_development_project_storefront', {
        payload: { selector: devSelector },
      }) as typeof first;
      assert.equal(symlinkEscape.storefront?.preview, undefined);
      assert.equal(await tracked.host.hasReadableFile(outsidePng), false);
    }

    // Swap gallery shot-1.webp -> shot-2.webp and refresh: shot-1 must be revoked.
    await writeFile(
      path.join(projectRoot, 'nimi.app.yaml'),
      JSON.stringify(makeV2Manifest(['assets/storefront/shot-2.webp', 'assets/storefront/cover-en.webp'])),
    );
    const refreshed = await host.invoke('local_development_project_storefront', {
      payload: { selector: devSelector },
    }) as typeof first;
    assert.ok(refreshed.storefront?.preview);
    assert.equal(await tracked.host.hasReadableFile(shot2), true);
    assert.equal(await tracked.host.hasReadableFile(shot1), false);

    // Legacy v1 storefront (missing schema_version: 2) MUST fail closed and revoke grants.
    await writeFile(path.join(projectRoot, 'nimi.app.yaml'), [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'metadata:',
      '  storefront:',
      '    category: companions-worlds',
      '    default_locale: en',
    ].join('\n'));
    await assert.rejects(
      host.invoke('local_development_project_storefront', { payload: { selector: devSelector } }),
      /local-development-storefront-schema-v2-required/u,
    );
    assert.equal(tracked.granted.size, 0);

    // Restore valid v2 manifest, then verify removing the registration revokes all grants.
    await writeFile(
      path.join(projectRoot, 'nimi.app.yaml'),
      JSON.stringify(makeV2Manifest(['assets/storefront/shot-2.webp', 'assets/storefront/cover-en.webp'])),
    );
    await host.invoke('local_development_project_storefront', { payload: { selector: devSelector } });
    assert.equal(await tracked.host.hasReadableFile(shot2), true);
    await host.invoke('local_development_registration_remove', {
      payload: { selector: devSelector },
    });
    assert.equal(tracked.granted.size, 0);
    assert.equal(await tracked.host.hasReadableFile(coverEn), false);
    assert.equal(await tracked.host.hasReadableFile(shot2), false);
  });

  it('revokes newly granted files when registration removal races with an in-flight storefront refresh', async (context) => {
    const tempParent = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nimi-dev-sf-race-')));
    const homeDir = path.join(tempParent, 'home');
    const projectRoot = path.join(tempParent, 'project');
    await mkdir(homeDir, { recursive: true });
    await mkdir(path.join(projectRoot, 'assets', 'storefront'), { recursive: true });
    context.after(async () => {
      await rm(tempParent, { recursive: true, force: true });
    });

    const iconPng = path.join(projectRoot, 'assets', 'storefront', 'icon.png');
    const coverWebp = path.join(projectRoot, 'assets', 'storefront', 'cover.webp');
    const heroWebp = path.join(projectRoot, 'assets', 'storefront', 'hero.webp');
    await sharp({ create: { width: 512, height: 512, channels: 3, background: 'seagreen' } }).toFile(iconPng);
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: 'seagreen' } }).toFile(coverWebp);
    await sharp({ create: { width: 1920, height: 720, channels: 3, background: 'steelblue' } }).toFile(heroWebp);
    await writeFile(path.join(projectRoot, 'NIMI_APP.md'), '# ShiJing\n\nIntro.');
    await writeFile(path.join(projectRoot, 'NIMI_APP.zh.md'), '# 时镜\n\n介绍。');
    const labels = { en: 'ShiJing', zh: '时镜' };
    const poster = (id: string) => ({
      id,
      kind: 'poster',
      target_carrier: 'desktop',
      is_fictional_sample: true,
      default: 'assets/storefront/cover.webp',
      alt: labels,
      title: labels,
      caption: labels,
    });
    await writeFile(path.join(projectRoot, 'nimi.app.yaml'), JSON.stringify({
      schema_version: 2,
      app_id: 'nimi.shijing',
      locales: {
        en: { display_name: 'ShiJing', summary: 'Mirror' },
        zh: { display_name: '时镜', summary: '时间镜' },
      },
      metadata: {
        icon: 'assets/storefront/icon.png',
        storefront: {
          schema_version: 2,
          default_locale: 'en',
          primary_genre: 'lifestyle',
          secondary_genres: [],
          tag_ids: [],
          brand: { accent_color: '#257050', surface_tone: 'light' },
          locales: {
            en: { tagline: 'Mirror', highlights: [] },
            zh: { tagline: '时间镜', highlights: [] },
          },
          media: {
            capsule_wide: { default: 'assets/storefront/cover.webp', alt: labels },
            hero_banner: { default: 'assets/storefront/hero.webp', alt: labels },
            showcase: [poster('p1'), poster('p2')],
          },
        },
      },
    }));

    let enteredRegister!: () => void;
    const registerEntered = new Promise<void>((resolve) => { enteredRegister = resolve; });
    let releaseRegister!: () => void;
    const registerGate = new Promise<void>((resolve) => { releaseRegister = resolve; });

    const tracked = makeTrackedProtocolHost();
    const origRegister = tracked.host.registerReadableFile;
    let blockedOnce = false;
    const blockingProtocolHost: NimiElectronShellFileProtocolHost = {
      ...tracked.host,
      registerReadableFile: async (absolutePath, scope) => {
        if (!blockedOnce) {
          blockedOnce = true;
          enteredRegister();
          await registerGate;
        }
        return origRegister(absolutePath, scope);
      },
    };

    const host = new ElectronLocalDevelopmentHost(
      makeControl(projectRoot),
      homeDir,
      undefined,
      undefined,
      undefined,
      undefined,
      blockingProtocolHost,
    );
    context.after(async () => {
      await host.shutdown();
    });

    const registrations = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
    const devSelector = registrations[0]!.selector;

    const refreshPromise = host.invoke('local_development_project_storefront', {
      payload: { selector: devSelector },
    });
    await registerEntered;

    // Remove the registration while readProjectStorefront is paused mid-grant.
    await host.invoke('local_development_registration_remove', {
      payload: { selector: devSelector },
    });
    releaseRegister();

    await assert.rejects(refreshPromise, /local-development-registration-not-found/u);
    assert.equal(tracked.granted.size, 0, 'no stale grant may remain after concurrent removal');
    assert.equal(await tracked.host.hasReadableFile(coverWebp), false);
  });

  it('rejects a new storefront preview read started after registration removal has already begun', async (context) => {
    const tempParent = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nimi-dev-sf-rev-race-')));
    const homeDir = path.join(tempParent, 'home');
    const projectRoot = path.join(tempParent, 'project');
    await mkdir(homeDir, { recursive: true });
    await mkdir(path.join(projectRoot, 'assets', 'storefront'), { recursive: true });
    context.after(async () => {
      await rm(tempParent, { recursive: true, force: true });
    });

    const iconPng = path.join(projectRoot, 'assets', 'storefront', 'icon.png');
    const coverWebp = path.join(projectRoot, 'assets', 'storefront', 'cover.webp');
    const heroWebp = path.join(projectRoot, 'assets', 'storefront', 'hero.webp');
    await sharp({ create: { width: 512, height: 512, channels: 3, background: 'seagreen' } }).toFile(iconPng);
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: 'seagreen' } }).toFile(coverWebp);
    await sharp({ create: { width: 1920, height: 720, channels: 3, background: 'steelblue' } }).toFile(heroWebp);
    await writeFile(path.join(projectRoot, 'NIMI_APP.md'), '# ShiJing\n\nIntro.');
    await writeFile(path.join(projectRoot, 'NIMI_APP.zh.md'), '# 时镜\n\n介绍。');
    const labels = { en: 'ShiJing', zh: '时镜' };
    const poster = (id: string) => ({
      id,
      kind: 'poster',
      target_carrier: 'desktop',
      is_fictional_sample: true,
      default: 'assets/storefront/cover.webp',
      alt: labels,
      title: labels,
      caption: labels,
    });
    await writeFile(path.join(projectRoot, 'nimi.app.yaml'), JSON.stringify({
      schema_version: 2,
      app_id: 'nimi.shijing',
      locales: {
        en: { display_name: 'ShiJing', summary: 'Mirror' },
        zh: { display_name: '时镜', summary: '时间镜' },
      },
      metadata: {
        icon: 'assets/storefront/icon.png',
        storefront: {
          schema_version: 2,
          default_locale: 'en',
          primary_genre: 'lifestyle',
          secondary_genres: [],
          tag_ids: [],
          brand: { accent_color: '#257050', surface_tone: 'light' },
          locales: {
            en: { tagline: 'Mirror', highlights: [] },
            zh: { tagline: '时间镜', highlights: [] },
          },
          media: {
            capsule_wide: { default: 'assets/storefront/cover.webp', alt: labels },
            hero_banner: { default: 'assets/storefront/hero.webp', alt: labels },
            showcase: [poster('p1'), poster('p2')],
          },
        },
      },
    }));

    let enteredControlRemove!: () => void;
    const controlRemoveEntered = new Promise<void>((resolve) => { enteredControlRemove = resolve; });
    let releaseControlRemove!: () => void;
    const controlRemoveGate = new Promise<void>((resolve) => { releaseControlRemove = resolve; });

    const baseControl = makeControl(projectRoot);
    const blockingControl = {
      ...baseControl,
      removeRegistration: async (handle: string) => {
        enteredControlRemove();
        await controlRemoveGate;
        return baseControl.removeRegistration(handle);
      },
    };
    const tracked = makeTrackedProtocolHost();
    const host = new ElectronLocalDevelopmentHost(
      blockingControl,
      homeDir,
      undefined,
      undefined,
      undefined,
      undefined,
      tracked.host,
    );
    context.after(async () => {
      await host.shutdown();
    });

    const registrations = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
    const devSelector = registrations[0]!.selector;

    // Removal begins and pauses inside control.removeRegistration (after revokeStorefrontAssetGrants, before selector delete).
    const removePromise = host.invoke('local_development_registration_remove', {
      payload: { selector: devSelector },
    });
    await controlRemoveEntered;

    // A new storefront refresh arriving mid-removal must fail closed without granting any files.
    await assert.rejects(
      host.invoke('local_development_project_storefront', { payload: { selector: devSelector } }),
      /local-development-registration-not-found/u,
    );
    releaseControlRemove();
    await removePromise;

    assert.equal(tracked.granted.size, 0, 'no grant may be created after removal started');
    assert.equal(await tracked.host.hasReadableFile(coverWebp), false);
  });
});
