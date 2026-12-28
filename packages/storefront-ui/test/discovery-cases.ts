import assert from 'node:assert/strict';
import type { StorefrontCard, StorefrontHome, StorefrontPage } from '../src/core.js';

export const appHome: StorefrontHome = {
  schema_version: 2,
  revision: 'a'.repeat(64),
  taxonomy: {
    genres: [{ id: 'lifestyle', slug: 'lifestyle', label: { zh: '生活', en: 'Lifestyle' },
      description: {}, icon_token: 'plant', display_order: 1 }],
    tags: [{ id: 'local-first', label: { en: 'Local first', zh: '本地优先' }, group: 'privacy' }],
  },
  has_bundled_apps: false,
  hero_spotlight: [],
  shelves: [],
};

export function sampleApp(slug: string, name: string, desktop = false): StorefrontCard {
  const appId = 'studio.' + slug;
  const asset = 'https://media.nimi.ai/' + appId + '/' + 'b'.repeat(64);
  return {
    app_id: appId, slug, publisher_id: 'studio', display_name: slug, names: { en: slug, zh: name },
    taglines: {}, summaries: { zh: name + '简介', en: 'Visit ' + slug }, default_locale: 'en',
    origin: 'community', upstream: null, distribution_modes: desktop ? ['desktop'] : ['hosted-web'],
    bundled_target: null, pc_targets: desktop ? ['windows-x86_64'] : [], pc_target_releases: {}, displayed_version: null,
    web: desktop ? null : { url: 'https://' + slug + '.nimi.xyz/', version: '1.1.0', client_id: slug + '.web' },
    capabilities: [], primary_genre: 'lifestyle', secondary_genres: [], tag_ids: ['local-first'],
    accent_color: '#1476d4', surface_tone: 'light', active_revision: 1, updated_at: null, blocked: false,
    media: {
      icon: { alt: { zh: name }, default: { url: asset + '.png', width: 512, height: 512, media_type: 'image/png' } },
      capsule_wide: { alt: { zh: name }, default: { url: asset + '.webp', width: 1280, height: 720, media_type: 'image/webp' } },
    },
    license: 'MIT', repository: 'https://github.com/studio/' + slug, safety_summary: null,
  };
}

export const discoveryPage: StorefrontPage = {
  schema_version: 2, revision: appHome.revision, next: null,
  products: [sampleApp('orchard', '果园', true), sampleApp('garden', '花园'),
    { ...sampleApp('blocked', '停发'), blocked: true }, sampleApp('alpha', '日历')],
};

export function assertDiscovery(root: ParentNode, filtered = false) {
  const cards = [...root.querySelectorAll('.sf-discovery-results article')].map(node => [
    node.getAttribute('data-app-id'),
    node.querySelector('strong')?.textContent,
    node.querySelector('.sf-discovery-summary')?.textContent,
    node.querySelector('.sf-discovery-open')?.getAttribute('aria-label'),
  ]);
  const expected = [
    ['studio.orchard', '果园', '果园简介', '果园 · 查看应用'],
    ['studio.garden', '花园', '花园简介', '花园 · 查看应用'],
    ['studio.alpha', '日历', '日历简介', '日历 · 查看应用'],
  ];
  assert.deepEqual(cards, filtered ? expected.slice(0, 2) : expected);
  const cover = root.querySelector('.sf-discovery-results [data-app-id="studio.garden"] .sf-discovery-cover img');
  assert.equal(cover?.getAttribute('data-src'), discoveryPage.products[1]!.media.capsule_wide.default.url);
  assert.equal(root.querySelector('.sf-discovery-filters h2')?.textContent, '探索应用');
  assert.equal(root.querySelector('[aria-label="应用分类"]')?.textContent, '全部分类');
}
