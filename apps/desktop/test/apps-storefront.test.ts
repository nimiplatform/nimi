import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection.js';
import {
  formatPackageByteSize,
  resolveEntryOrigin,
  resolveLocalDevStorefrontView,
  resolvePackageStorefrontView,
} from '../src/shell/renderer/features/apps/apps-storefront.js';

function makeEntry(sourceClass: 'verified' | 'user_imported', withCatalog = true): DesktopAppsEntry {
  return {
    identity: {
      entryKey: `${sourceClass}:nimi.shijing`,
      appId: 'nimi.shijing',
      sourceClass,
      displayName: 'ShiJing',
      updatedAtUnixMs: 1,
    },
    catalogTarget: withCatalog && sourceClass === 'verified' ? {
      approvedTargetSelector: new Uint8Array([1]),
      observedRegistryRevision: 'c'.repeat(40),
      descriptorId: 'nimi.shijing@0.2.0',
      appId: 'nimi.shijing',
      displayName: 'ShiJing',
      version: '0.2.0',
      publisherGithubNamespace: 'nimiplatform',
      sourceRepository: 'https://github.com/nimiplatform/nimiapp-shijing',
      sourceLicenseSpdxExpression: 'MIT',
      appAccess: ['runtime.consume'],
      capabilityContractRefs: ['text.generate'],
      storagePolicyKind: 'nimi-mediated-default',
      osStorageDisclosures: [],
      targetId: 'windows-x86_64',
      os: 'windows',
      arch: 'x86_64',
      assetName: 'nimi.shijing-0.2.0-windows-x86_64.nimiapp',
      assetSize: '125829120',
      executionProfileRef: 'windows-user-mode-as-invoker-v1',
      windowsCodeSigning: 'unsigned',
      macosNotarization: 'not-applicable',
      policyBlocked: false,
      policyRevision: '0',
      productOrigin: 'nimi-official',
      admissionTrustTier: 'community',
    } : null,
    localDevelopment: null,
    committedRelease: null,
    packageJob: null,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: 'Personal rhythm companion.',
    appInfo: {
      appId: 'nimi.shijing',
      version: '0.2.0',
      targetId: 'windows-x86_64',
      displayName: 'ShiJing',
      summary: 'Personal rhythm companion.',
      acceptsPcWorkHandoff: false, embodimentFormats: [], iconPngBase64: '',
      readmeMarkdown: '# ShiJing\n\nEnglish intro.',
      releaseNotesMarkdown: 'Release 0.2.0',
      licenseIdentifier: 'MIT',
      licenseText: 'MIT',
      appAccess: ['runtime.consume'],
      capabilityContractRefs: ['text.generate'],
      storagePolicyKind: 'nimi-mediated-default',
      osStorageDisclosure: [],
      author: 'Nimi Team',
      homepageUrl: '',
      supportUrl: '',
      localization: {
        defaultLocale: 'en',
        locales: {
          en: {
            displayName: 'ShiJing',
            summary: 'Personal rhythm companion.',
            introductionMarkdown: '# ShiJing\n\nEnglish intro.',
          },
          zh: {
            displayName: '时镜',
            summary: '个人节律观察。',
            introductionMarkdown: '# 时镜\n\n中文介绍。',
          },
        },
      },
    },
  };
}

describe('Desktop Apps Storefront projection', () => {
  it('shows local language and help independently of Store publishing', () => {
    const local = {
      category: '', defaultLocale: 'en', cover: null, gallery: [],
      locales: [{ locale: 'zh', displayName: '花园', summary: '我的花园', highlights: [], tags: [], introductionMarkdown: '# 开始种花' }],
    };
    const resolve = (lang: string) => resolveLocalDevStorefrontView(makeEntry('verified'), lang, local, '# Garden');
    assert.equal(resolve('zh-CN').introductionMarkdown, '# 开始种花');
    assert.equal(resolve('zh').displayName, '花园');
    assert.equal(resolve('zh').summary, '我的花园');
    assert.equal(resolve('zh').hasStorefront, false);
    assert.equal(resolve('en').introductionMarkdown, '# Garden');
  });

  it('reports an unreadable declared translation only in the affected language', () => {
    const entry = makeEntry('verified');
    const preview = {
      category: 'lifestyle', defaultLocale: 'en', cover: null, gallery: [],
      locales: [{ locale: 'zh', displayName: '', summary: '', highlights: [], tags: [], introductionMarkdown: null }],
    };
    const resolve = (language: string) => resolveLocalDevStorefrontView(entry, language, preview, 'Default intro');
    assert.equal(resolve('zh').introductionMarkdown, null);
    assert.equal(resolve('zh').introductionErrorField, 'NIMI_APP.zh.md');
    assert.equal(resolve('en').introductionMarkdown, 'Default intro');
    assert.equal(resolve('fr').introductionMarkdown, 'Default intro');
    const regional = { ...preview, defaultLocale: 'zh-TW', locales: [{ locale: 'en', displayName: '', summary: '', highlights: [], tags: [], introductionMarkdown: null }] };
    assert.equal(resolveLocalDevStorefrontView(entry, 'en', regional, 'Regional intro').introductionMarkdown, null);
    assert.equal(resolveLocalDevStorefrontView(entry, 'zh-TW', regional, 'Regional intro').introductionMarkdown, 'Regional intro');
  });

  it('resolves bilingual package localization copy by UI language without legacy Storefront v1 media', () => {
    const verified = makeEntry('verified');
    const zh = resolvePackageStorefrontView(verified, 'zh-CN');
    assert.equal(zh.hasStorefront, false);
    assert.equal(zh.displayName, '时镜');
    assert.equal(zh.summary, '个人节律观察。');
    assert.equal(zh.introductionMarkdown, '# 时镜\n\n中文介绍。');
    assert.equal(zh.coverUrl, null);
    assert.deepEqual(zh.gallery, []);

    const en = resolvePackageStorefrontView(verified, 'en-US');
    assert.equal(en.displayName, 'ShiJing');
    assert.equal(en.summary, 'Personal rhythm companion.');
    assert.equal(en.introductionMarkdown, '# ShiJing\n\nEnglish intro.');
    assert.equal(en.coverUrl, null);
    assert.deepEqual(en.gallery, []);
  });

  it('strictly isolates user_imported packages from public media URLs while keeping offline bilingual text', () => {
    const imported = makeEntry('user_imported', false);
    const en = resolvePackageStorefrontView(imported, 'en-US');
    assert.equal(en.displayName, 'ShiJing');
    assert.equal(en.introductionMarkdown, '# ShiJing\n\nEnglish intro.');
    assert.equal(en.coverUrl, null);
    assert.deepEqual(en.gallery, []);
    assert.equal(resolveEntryOrigin(imported), null);
  });

  it('reads exact, base and default package languages offline without a public storefront', () => {
    const base = makeEntry('user_imported', false);
    const text = (name: string) => ({ displayName: name, summary: name + ' summary', introductionMarkdown: '# ' + name });
    const imported: DesktopAppsEntry = {
      ...base,
      appInfo: {
        ...base.appInfo!,
        localization: { defaultLocale: 'zh', locales: { zh: text('时镜'), 'zh-HK': text('時鏡'), en: text('ShiJing') } },
      },
    };
    for (const [lang, name] of [['zh-HK', '時鏡'], ['en-US', 'ShiJing'], ['ja', '时镜']] as const) {
      const view = resolvePackageStorefrontView(imported, lang);
      assert.equal(view.displayName, name);
      assert.equal(view.introductionMarkdown, '# ' + name);
      assert.equal(view.coverUrl, null);
      assert.deepEqual(view.gallery, []);
    }
  });

  it('handles offline user_imported localization missing non-default introductionMarkdown with zero outbound calls', () => {
    const base = makeEntry('user_imported', false);
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('offline user_imported resolution must not call fetch');
    }) as typeof fetch;
    try {
      const imported: DesktopAppsEntry = {
        ...base,
        appInfo: {
          ...base.appInfo!,
          readmeMarkdown: '# 默认离线说明',
          localization: {
            defaultLocale: 'zh',
            locales: {
              zh: { displayName: '私有工具', summary: '仅本机使用。', introductionMarkdown: '# 默认离线说明' },
              en: { displayName: 'Private Tool', summary: 'Local-only package.', introductionMarkdown: '' },
            },
          },
        },
      };
      const en = resolvePackageStorefrontView(imported, 'en-US');
      assert.equal(en.displayName, 'Private Tool');
      assert.equal(en.summary, 'Local-only package.');
      assert.equal(en.introductionMarkdown, '# 默认离线说明');
      assert.equal(en.coverUrl, null);
      assert.deepEqual(en.gallery, []);
      assert.equal(fetchCalls, 0);

      // Even when top-level readmeMarkdown is absent, fall back to defaultLocale introductionMarkdown.
      const withoutTopReadme: DesktopAppsEntry = {
        ...imported,
        appInfo: {
          ...imported.appInfo!,
          readmeMarkdown: '',
        },
      };
      const enFallback = resolvePackageStorefrontView(withoutTopReadme, 'en');
      assert.equal(enFallback.displayName, 'Private Tool');
      assert.equal(enFallback.introductionMarkdown, '# 默认离线说明');
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('never falls back missing offline origin to community', () => {
    const offlineVerified = makeEntry('verified', false);
    assert.equal(resolveEntryOrigin(offlineVerified), null);
    const onlineVerified = makeEntry('verified', true);
    assert.equal(resolveEntryOrigin(onlineVerified), 'nimi-official');
    assert.equal(formatPackageByteSize('125829120'), '120.0 MB');
  });
});
