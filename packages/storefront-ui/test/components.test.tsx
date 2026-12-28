import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDiscoverableProduct, matchesDiscoveryProduct } from '../src/core.js';
import type {
  StorefrontCard,
  StorefrontDetail,
  StorefrontFilters,
  StorefrontHome,
  StorefrontPoster,
  StorefrontSlot,
} from '../src/core.js';
import {
  AppDiscovery,
  useStorefrontDiscovery,
  ExperienceGallery,
  StoreImage,
  StorefrontDetailView,
  deriveCarrierBadges,
  type StorefrontDirectory,
} from '../src/index.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);
const HASH_3 = '3'.repeat(64);
const REV = 'a'.repeat(64);

function makeAsset(appId: string, hash: string) {
  const base = `https://media.nimi.ai/${appId}/${hash}`;
  return {
    url: `${base}.webp`,
    width: 1280,
    height: 720,
    media_type: 'image/webp' as const,
    variants: {
      w480: `${base}.w480.webp`,
      w960: `${base}.w960.webp`,
    },
  };
}

function makeSlot(appId: string, hash = HASH_1, altEn = 'Preview', altZh = '预览'): StorefrontSlot {
  return {
    alt: { en: altEn, zh: altZh },
    default: makeAsset(appId, hash),
    locales: {
      zh: makeAsset(appId, HASH_2),
    },
  };
}

function makePoster(
  id: string,
  appId: string,
  hash: string,
  overrides: Partial<StorefrontPoster> = {},
): StorefrontPoster {
  return {
    id,
    kind: 'poster',
    target_carrier: 'desktop',
    is_fictional_sample: false,
    title: { en: `Poster ${id}`, zh: `海报 ${id}` },
    caption: { en: `Caption for ${id}`, zh: `${id} 说明` },
    alt: { en: `Alt ${id}`, zh: `图 ${id}` },
    default: makeAsset(appId, hash),
    ...overrides,
  };
}

function makeCard(slug: string, overrides: Partial<StorefrontCard> = {}): StorefrontCard {
  const appId = overrides.app_id ?? `world.nimi.${slug}`;
  return {
    app_id: appId,
    slug,
    publisher_id: 'nimi',
    display_name: `App ${slug}`,
    names: { en: `App ${slug}`, zh: `应用 ${slug}` },
    taglines: { en: `Tagline for ${slug}`, zh: `${slug} 标语` },
    summaries: { en: `Summary for ${slug}`, zh: `${slug} 简介` },
    default_locale: 'en',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['hosted-web', 'desktop'],
    bundled_target: null,
    pc_targets: ['macos-aarch64', 'windows-x86_64'],
    pc_target_releases: {},
    displayed_version: '1.2.0',
    web: { url: `https://${slug}.nimi.xyz/`, version: '1.2.0' },
    capabilities: ['text.generate', 'image.generate'],
    primary_genre: 'creation',
    secondary_genres: [],
    tag_ids: ['local-first'],
    accent_color: '#1b6ef3',
    surface_tone: 'dark',
    active_revision: 1,
    published_at: '2026-04-01T00:00:00Z',
    updated_at: '2026-04-01T00:00:00Z',
    blocked: false,
    media: {
      icon: makeSlot(appId),
      capsule_wide: makeSlot(appId),
      hero_banner: makeSlot(appId),
    },
    license: 'MIT',
    repository: `https://github.com/nimiplatform/${slug}`,
    safety_summary: { version: '1.2.0', declared: true },
    ...overrides,
  };
}

function makeDetail(slug: string, overrides: Partial<StorefrontDetail> = {}): StorefrontDetail {
  const card = makeCard(slug, overrides.app_id ? { app_id: overrides.app_id } : {});
  const posters = [
    makePoster('slide-1', card.app_id, HASH_1, { target_carrier: 'hosted-web', is_fictional_sample: true }),
    makePoster('slide-2', card.app_id, HASH_2, { target_carrier: 'desktop' }),
  ];
  return {
    ...card,
    schema_version: 2,
    revision: REV,
    detail_status: 'published',
    publisher: null,
    storefront: {
      app_id: card.app_id,
      rev: 1,
      default_locale: 'en',
      primary_genre: 'creation',
      secondary_genres: [],
      tag_ids: ['local-first'],
      accent_color: '#1b6ef3',
      surface_tone: 'dark',
      locales: {
        en: {
          display_name: card.names.en ?? card.display_name,
          tagline: card.taglines.en ?? '',
          summary: card.summaries.en ?? '',
          introduction_markdown: 'Intro body',
          highlights: [
            { id: 'hl-1', title: 'Linked feature', description: 'Shown on slide 1', showcase_id: 'slide-1' },
            { id: 'hl-2', title: 'General highlight', description: 'Available on every slide' },
          ],
        },
        zh: {
          display_name: card.names.zh ?? card.display_name,
          tagline: card.taglines.zh ?? '',
          summary: card.summaries.zh ?? '',
          introduction_markdown: '中文介绍',
          highlights: [
            { id: 'hl-1', title: '关联特性', description: '在第一张海报显示', showcase_id: 'slide-1' },
          ],
        },
      },
      media: {
        icon: card.media!.icon,
        capsule_wide: card.media!.capsule_wide,
        hero_banner: card.media!.hero_banner,
        showcase: posters,
      },
    },
    technical: {
      version: '1.2.0',
      readme_markdown: '# Readme',
      app_access: ['runtime.consume', 'realm.data', 'custom.ext'],
    },
    ...overrides,
  };
}

function makeHome(cards: StorefrontCard[]): StorefrontHome {
  return {
    schema_version: 2,
    revision: REV,
    taxonomy: {
      genres: [
        {
          id: 'creation',
          slug: 'creation',
          label: { en: 'Creation', zh: '创作' },
          description: { en: 'Creation apps', zh: '创作类应用' },
          icon_token: 'sparkles',
          display_order: 1,
        },
      ],
      tags: [{ id: 'local-first', label: { en: 'Local first', zh: '本地优先' }, group: 'privacy' }],
    },
    has_bundled_apps: false,
    hero_spotlight: cards.map((p, idx) => ({
      id: `spot-${idx + 1}`,
      app_id: p.app_id,
      slug: p.slug,
      eyebrow: { en: `Pick ${idx + 1}`, zh: `精选 ${idx + 1}` },
      headline: { en: `Headline ${p.slug}`, zh: `标题 ${p.slug}` },
      subheadline: { en: `Sub ${p.slug}`, zh: `副标题 ${p.slug}` },
      product: p,
    })),
    shelves: [
      {
        id: 'featured',
        kind: 'featured',
        layout: 'capsule-row',
        title: { en: 'Featured', zh: '精选' },
        items: cards,
      },
    ],
  };
}

let mounted: { root: Root; container: HTMLElement } | null = null;

async function renderNode(node: React.ReactElement) {
  if (!mounted) {
    const container = document.createElement('div');
    document.body.append(container);
    mounted = { root: createRoot(container), container };
  }
  await act(async () => {
    mounted!.root.render(node);
  });
  return mounted.container;
}

afterEach(async () => {
  if (mounted) {
    await act(async () => {
      mounted!.root.unmount();
    });
    mounted.container.remove();
    mounted = null;
  }
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps management accessible without exposing public actions for pending or suspended details', async () => {
  const manage = vi.fn();
  for (const status of ['pending', 'blocked'] as const) {
    const container = await renderNode(
      <StorefrontDetailView
        product={makeDetail('alpha', { detail_status: status })} language="en"
        onBack={vi.fn()} actions={<button>Install</button>} requirements={<button>Open Web</button>}
        extraControls={<button className="local" onClick={manage}>Manage local copy</button>}
      />,
    );
    expect(container.querySelector('.sf-actions')).toBeNull();
    expect(container.querySelector('.sf-prerequisites')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/synchronized|suspended/);
    await act(async () => container.querySelector<HTMLButtonElement>('.local')!.click());
  }
  expect(manage).toHaveBeenCalledTimes(2);
});

describe('Carrier badges', () => {
  it('reports actual Web, bundled and desktop platforms', () => {
    const card = makeCard('alpha', {
      distribution_modes: ['bundled', 'hosted-web', 'desktop'],
      bundled_target: {
        bundled_in: 'nimi-home-desktop',
        min_host_version: '1.0.0',
        installers: [
          {
            target: 'macos-arm64',
            version: '1.0.0',
            url: 'https://github.com/nimiplatform/nimi/releases/download/nimi%2Fv1.0.0/Nimi-1.0.0-macos-arm64.pkg',
          },
        ],
      },
      pc_targets: ['macos-aarch64'],
    });
    expect(deriveCarrierBadges(card, 'en').map((b) => b.label)).toEqual([
      'Included with Nimi',
      'Web',
      'macOS',
    ]);
    expect(deriveCarrierBadges(card, 'zh-CN').map((b) => b.label)).toEqual([
      '随 Nimi 预装',
      '网页可用',
      'macOS',
    ]);
  });

  it('omits Web badge when product.web is null even if hosted-web is listed in distribution_modes', () => {
    const inactiveWeb = {
      distribution_modes: ['hosted-web', 'desktop', 'bundled'] as StorefrontCard['distribution_modes'],
      bundled_target: null,
      web: null,
      pc_targets: ['windows-x86_64'],
    };
    expect(deriveCarrierBadges(inactiveWeb, 'en')).toEqual([
      { id: 'windows', label: 'Windows', tone: 'muted' },
    ]);
    expect(deriveCarrierBadges(inactiveWeb, 'zh-CN')).toEqual([
      { id: 'windows', label: 'Windows', tone: 'muted' },
    ]);

    const activeWeb = {
      ...inactiveWeb,
      web: { url: 'https://example.nimi.xyz/', version: '0.1.0' },
    };
    expect(deriveCarrierBadges(activeWeb, 'en')).toEqual([
      { id: 'web', label: 'Web', tone: 'web' },
      { id: 'windows', label: 'Windows', tone: 'muted' },
    ]);
    expect(deriveCarrierBadges(activeWeb, 'zh-CN')).toEqual([
      { id: 'web', label: '网页可用', tone: 'web' },
      { id: 'windows', label: 'Windows', tone: 'muted' },
    ]);
  });
});

describe('ExperienceGallery and StoreImage', () => {
  it('offers zoom without paging controls for a single poster', async () => {
    const container = await renderNode(
      <ExperienceGallery posters={[makePoster('only', 'world.nimi.alpha', HASH_1)]} language="en" defaultLocale="en" />,
    );
    expect(container.querySelector('.sf-gallery-controls')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('.sf-stage-zoom-hit')!.click());
    expect(document.body.querySelector('.sf-lightbox h2')?.textContent).toBe('Poster only');
    expect(document.body.querySelector('.sf-lightbox .sf-gallery-controls')).toBeNull();
  });

  it('opens lightbox on stage click, supports window arrow keys in lightbox, and links highlights', async () => {
    const posters = [
      makePoster('one', 'world.nimi.alpha', HASH_1, { target_carrier: 'hosted-web', is_fictional_sample: true }),
      makePoster('two', 'world.nimi.alpha', HASH_2, { target_carrier: 'desktop' }),
      makePoster('three', 'world.nimi.alpha', HASH_3, { target_carrier: 'bundled' }),
    ];
    const container = await renderNode(
      <ExperienceGallery
        posters={posters}
        language="en"
        defaultLocale="en"
        highlights={[{ id: 'h1', title: 'Slide One Callout', description: 'Only on slide one', showcase_id: 'one' }]}
      />,
    );

    expect(container.textContent).toContain('Fictional example');
    expect(container.textContent).toContain('Slide One Callout');
    const stage = container.querySelector('.sf-stage')!;
    expect(stage.querySelectorAll('.sf-gallery-controls button')).toHaveLength(2);
    expect(container.querySelector('.sf-experience .sf-caption')).toBeNull();
    const description = container.querySelector('.sf-summary .sf-caption')!;
    expect(description.textContent).toContain('01 / 03');
    await act(async () => stage.querySelector<HTMLButtonElement>('[aria-label="Previous image"]')!.click());
    expect(description.textContent).toContain('Caption for three');
    expect(description.textContent).toContain('03 / 03');
    expect(description.textContent).not.toContain('Slide One Callout');
    await act(async () => stage.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click());
    expect(description.textContent).toContain('Caption for one');

    const hit = container.querySelector('.sf-stage-zoom-hit') as HTMLButtonElement;
    await act(async () => {
      hit.click();
    });
    const dialogTitle = document.body.querySelector('.sf.sf-lightbox h2');
    expect(dialogTitle?.textContent).toBe('Poster one');
    const full = document.body.querySelector('.sf-full-image')!;
    await act(async () => full.querySelector<HTMLButtonElement>('[aria-label="Previous image"]')!.click());
    expect(dialogTitle?.textContent).toBe('Poster three');
    expect(document.body.querySelector('.sf-lightbox-foot')?.textContent).toContain('03 / 03');
    await act(async () => full.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click());
    expect(dialogTitle?.textContent).toBe('Poster one');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(document.body.querySelector('.sf-lightbox h2')?.textContent).toBe('Poster two');
    expect(container.textContent).not.toContain('Slide One Callout');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(document.body.querySelector('.sf-lightbox h2')?.textContent).toBe('Poster three');
  });

  it('shows explicit visible fallback placeholder when a thumbnail fails and guards crossOrigin', async () => {
    const localPoster: StorefrontPoster = {
      id: 'local',
      kind: 'poster',
      target_carrier: 'desktop',
      is_fictional_sample: false,
      title: { en: 'Local poster' },
      caption: { en: 'From desktop cache' },
      alt: { en: 'Local' },
      default: {
        url: 'nimi-shell-file://local/?path=%2Fposter.webp',
        width: 1280,
        height: 720,
        media_type: 'image/webp',
      },
    };
    const posters = [localPoster, makePoster('cdn', 'world.nimi.alpha', HASH_2)];
    const container = await renderNode(
      <ExperienceGallery posters={posters} language="en" defaultLocale="en" />,
    );

    const thumbImgs = container.querySelectorAll('.sf-thumbs img');
    expect(thumbImgs[0]?.getAttribute('crossorigin')).toBeNull();
    expect(thumbImgs[1]?.getAttribute('crossorigin')).toBe('anonymous');

    await act(async () => {
      thumbImgs[0]!.dispatchEvent(new Event('error'));
    });
    const fallback = container.querySelector('.sf-thumbs .sf-thumb-fallback');
    expect(fallback).not.toBeNull();
    expect(fallback?.getAttribute('aria-label')).toBe('Thumbnail unavailable');
  });

  it('preserves img element across locale change and appends retry nonce for non-CDN URLs', async () => {
    const localSlot: StorefrontSlot = {
      alt: { en: 'English', zh: '中文' },
      default: {
        url: 'nimi-shell-file://local/?path=%2Fen.webp',
        width: 800,
        height: 450,
        media_type: 'image/webp',
      },
      locales: {
        zh: {
          url: 'nimi-shell-file://local/?path=%2Fzh.webp',
          width: 800,
          height: 450,
          media_type: 'image/webp',
        },
      },
    };

    const container = await renderNode(<StoreImage slot={localSlot} language="en" sizes="800px" />);
    const imgEl = container.querySelector('img') as HTMLImageElement;
    expect(imgEl.getAttribute('crossorigin')).toBeNull();
    await act(async () => {
      imgEl.dispatchEvent(new Event('load'));
    });

    await renderNode(<StoreImage slot={localSlot} language="zh-CN" sizes="800px" />);
    const sameImg = container.querySelector('img') as HTMLImageElement;
    expect(sameImg).toBe(imgEl);
    expect(sameImg.getAttribute('src')).toContain('zh.webp');
    expect(sameImg.getAttribute('data-loading')).toBe('true');

    await act(async () => {
      sameImg.dispatchEvent(new Event('error'));
    });
    const reloadBtn = container.querySelector('.sf-image-error button') as HTMLButtonElement;
    expect(reloadBtn).not.toBeNull();
    await act(async () => {
      reloadBtn.click();
    });
    expect(container.querySelector('img')?.getAttribute('src')).toContain('&retry=1');
  });
});

describe('StorefrontDetailView', () => {
  it.each(['desktop', 'web'] as const)('keeps %s notes after the introduction, independent of the selected image', async (variant) => {
    const product = makeDetail('alpha');
    const view = (item: StorefrontDetail, language = 'en') => (
      <StorefrontDetailView product={item} language={language} variant={variant} onBack={vi.fn()}
        renderIntroduction={(markdown) => <p>{markdown}</p>} />
    );
    const container = await renderNode(view(product));
    const intro = container.querySelector('.sf-introduction')!;
    expect(intro.firstElementChild?.textContent).toBe('Intro body');
    expect(container.querySelector('.sf-caption')?.textContent).toContain('Linked feature');
    expect(container.querySelector('.sf-overview')?.textContent).not.toContain('General highlight');
    const notes = intro.querySelector('details')!;
    expect(notes.open).toBe(false);
    notes.scrollIntoView = vi.fn();
    const summary = notes.querySelector('summary')!;
    expect(summary.textContent).toBe('Additional details');
    await act(async () => summary.click());
    expect(notes.open).toBe(true);
    await vi.waitFor(() => expect(notes.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }));
    expect(notes.querySelector('dt')?.textContent).toBe('General highlight');
    expect(notes.querySelector('dd')?.textContent).toBe('Available on every slide');
    expect(notes.textContent).not.toContain('Linked feature');
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Next image"]')!.click());
    expect(container.textContent).not.toContain('Linked feature');
    expect(intro.querySelector('details')?.open).toBe(true);

    await renderNode(view(makeDetail('beta')));
    expect(container.querySelector('.sf-introduction details')?.hasAttribute('open')).toBe(false);
    await renderNode(view(product, 'zh'));
    expect(container.querySelector('.sf-introduction')?.textContent).toBe('中文介绍');
    expect(container.querySelector('.sf-introduction details')).toBeNull();
  });

  it('shows standalone notes directly when there is no introduction and omits an empty section', async () => {
    const product = makeDetail('alpha');
    const copy = product.storefront!.locales.zh!;
    copy.introduction_markdown = '   ';
    copy.highlights = [
      { id: 'first', title: '本地编辑', description: '可直接修改图形。' },
      { id: 'second', title: '导出', description: '可保存为 SVG。' },
    ];
    const view = () => <StorefrontDetailView product={product} language="zh" onBack={vi.fn()} />;
    const container = await renderNode(view());
    expect(container.querySelector('.sf-introduction details')).toBeNull();
    expect([...container.querySelectorAll('.sf-introduction dt')].map((term) => term.textContent))
      .toEqual(['本地编辑', '导出']);
    copy.introduction_markdown = '使用指南';
    await renderNode(view());
    expect(container.querySelector('.sf-introduction summary')?.textContent).toBe('补充说明');
    copy.introduction_markdown = '';
    copy.highlights = [];
    await renderNode(view());
    expect(container.querySelector('.sf-introduction')).toBeNull();
  });

  it('omits Publisher row when publisher is null, labels capabilities/access, and routes external links via onOpenExternal', async () => {
    const product = makeDetail('alpha', {
      publisher: null,
      upstream: { name: 'Upstream Repo', url: 'https://github.com/example/upstream' },
    });
    const openExternal = vi.fn();
    const container = await renderNode(
      <StorefrontDetailView
        product={product}
        language="en"
        onBack={vi.fn()}
        onOpenExternal={openExternal}
        section="specs"
      />,
    );

    expect(container.querySelector('.sf-back')?.textContent).toContain('Back to apps');
    expect(container.textContent).not.toContain('App Store');

    const dts = Array.from(container.querySelectorAll('.sf-specs dt')).map((el) => el.textContent);
    expect(dts).not.toContain('Publisher');

    expect(container.textContent).toContain('Multimodal text (text.generate)');
    expect(container.textContent).toContain('Image generation (image.generate)');
    expect(container.textContent).toContain('AI runtime (runtime.consume)');
    expect(container.textContent).toContain('Realm data (realm.data)');
    expect(container.textContent).toContain('custom.ext');

    const upstreamLink = Array.from(container.querySelectorAll('.sf-specs a')).find(
      (a) => a.textContent?.includes('Upstream Repo'),
    ) as HTMLAnchorElement;
    expect(upstreamLink.getAttribute('target')).toBeNull();
    await act(async () => {
      upstreamLink.click();
    });
    expect(openExternal).toHaveBeenCalledWith('https://github.com/example/upstream');
  });

  it('keeps the title and actions outside the localized promotion as the gallery changes', async () => {
    const first = makeDetail('alpha');
    const action = vi.fn();
    const product = { ...first, media: {
      ...first.media!,
      hero_banner: makeSlot(first.app_id, HASH_3, 'Harbor', '港湾'),
    } };
    const container = await renderNode(
      <StorefrontDetailView product={product} language="zh" onBack={vi.fn()}
        actions={<button onClick={action}>打开</button>} requirements={<p>需要登录</p>} />,
    );
    expect(container.querySelector('header h1')?.textContent).toBe('应用 alpha');
    const promo = container.querySelector<HTMLImageElement>('.sf-promo img')!;
    expect(promo.alt).toBe('港湾');
    expect(promo.style.objectFit).toBe('contain');
    const primary = container.querySelector<HTMLButtonElement>('header .sf-actions button')!;
    expect(container.querySelector('.sf-prerequisites')?.textContent).toContain('需要登录');
    expect(container.querySelector('header .sf-detail-nav')).toBeNull();
    expect(container.querySelector('.sf-summary-copy')?.textContent).toContain('本地优先');
    await act(async () => container.querySelectorAll<HTMLButtonElement>('.sf-thumbs button')[1]!.click());
    expect(container.querySelector('.sf-stage img')?.getAttribute('alt')).toBe('图 slide-2');
    expect(container.querySelector('.sf-summary .sf-caption')?.textContent).toContain('slide-2 说明');
    expect(container.querySelector('.sf-promo img')).toBe(promo);
    const tabs = container.querySelectorAll<HTMLButtonElement>('.sf-detail-nav button');
    await act(async () => tabs[1]!.click());
    expect(container.querySelector('.sf-overview')).toBeNull();
    expect(container.querySelector('.sf-specs')).not.toBeNull();
    expect(container.querySelector('header .sf-actions button')).toBe(primary);
    await act(async () => tabs[0]!.click());
    expect(container.querySelector('.sf-specs')).toBeNull();
    expect(container.querySelector('.sf-stage img')?.getAttribute('alt')).toBe('图 slide-2');
    await act(async () => primary.click());
    expect(action).toHaveBeenCalledTimes(1);
    await renderNode(
      <StorefrontDetailView product={{ ...first, media: { icon: first.media!.icon, capsule_wide: first.media!.capsule_wide } }}
        language="en" onBack={vi.fn()} />,
    );
    expect(container.querySelector('.sf-promo img')?.getAttribute('src')).toBe(first.media!.capsule_wide.default.url);
  });

  it('resets gallery slide index when switching products and supports collapsibleGallery', async () => {
    const first = makeDetail('alpha');
    const second = makeDetail('beta');

    const container = await renderNode(
      <StorefrontDetailView product={first} language="en" onBack={vi.fn()} />,
    );
    const nextBtn = container.querySelector('button[aria-label="Next image"]') as HTMLButtonElement;
    await act(async () => {
      nextBtn.click();
    });
    expect(container.querySelector('.sf-caption h3')?.textContent).toBe('Poster slide-2');

    await renderNode(<StorefrontDetailView product={second} language="en" onBack={vi.fn()} />);
    expect(container.querySelector('.sf-caption h3')?.textContent).toBe('Poster slide-1');

    await renderNode(
      <StorefrontDetailView product={second} language="en" onBack={vi.fn()} collapsibleGallery />,
    );
    expect(container.querySelector('.sf-gallery')).toBeNull();
    const expandBtn = container.querySelector('.sf-gallery-collapsed button') as HTMLButtonElement;
    expect(expandBtn.textContent).toContain('Show experience gallery (2)');
    expandBtn.focus();
    await act(async () => {
      expandBtn.click();
    });
    expect(container.querySelector('.sf-gallery')).not.toBeNull();
    expect(expandBtn.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(expandBtn);
    const zoom = container.querySelector('.sf-stage-zoom-hit')!;
    expect(expandBtn.compareDocumentPosition(zoom) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => expandBtn.click());
    expect(container.querySelector('.sf-gallery')).toBeNull();
  });
});

describe('Public discovery', () => {
  function Discovery({ api, home, products, filters = {}, language = 'en' }: {
    api: StorefrontDirectory;
    home: StorefrontHome;
    products: StorefrontCard[];
    filters?: StorefrontFilters;
    language?: string;
  }) {
    const data = useStorefrontDiscovery({
      api,
      home,
      products: products.filter(card => isDiscoverableProduct(card) && matchesDiscoveryProduct(card, filters)),
      visibleProduct: isDiscoverableProduct,
      language,
      entryFor: () => ({ onOpen: vi.fn() }),
    });
    return <AppDiscovery language={language} {...data} filtered={!!filters.q} onClear={vi.fn()} />;
  }

  function observers() {
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  }

  it('preserves directory order, localized facts and actual platforms in both layouts', async () => {
    observers();
    const a = makeCard('beta', { web: null });
    const b = makeCard('alpha', { primary_genre: 'writing', secondary_genres: ['creation'] });
    const blocked = makeCard('blocked', { blocked: true });
    const archived = makeCard('withdrawn', { active_revision: null });
    const vacant = makeCard('vacant', { web: null, pc_targets: [] });
    const products = [a, blocked, archived, vacant, b];
    const home = makeHome(products);
    const api: StorefrontDirectory = { home: vi.fn(), list: vi.fn(), detail: vi.fn() };
    const render = (filters?: StorefrontFilters) => renderNode(
      <Discovery api={api} home={home} products={products} language="zh" filters={filters} />,
    );
    const container = await render();
    const names = () => [...container.querySelectorAll('.sf-discovery-results strong')].map(el => el.textContent);
    expect(names()).toEqual(['应用 beta', '应用 alpha']);
    expect(container.querySelector('.sf-discovery-feature h2')?.textContent).toBe('应用 beta');
    expect(container.querySelector('.sf-discovery-strip strong')?.textContent).toBe('应用 alpha');
    expect(container.querySelector('.sf-discovery-summary')?.textContent).toBe('alpha 标语');
    expect(container.querySelector('.sf-discovery-cover img')?.getAttribute('data-src')).toBe(b.media.capsule_wide.locales?.zh?.url);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="列表视图"]')!.click());
    await render({ q: ' 标语 ', carrier: 'hosted-web', genre: 'creation' });
    expect(names()).toEqual(['应用 alpha']);
    expect(container.querySelector('.sf-discovery-list .sf-icon img')?.getAttribute('src')).toBe(b.media.icon.locales?.zh?.url);
    await render({ q: 'BETA', carrier: 'desktop' });
    expect(names()).toEqual(['应用 beta']);
  });

  it('shares a pending showcase across shelf and grid and leaves the artwork in place on pointer exit', async () => {
    observers();
    vi.useFakeTimers();
    const product = makeCard('studio');
    const home = makeHome([product]);
    home.hero_spotlight = [];
    let resolveDetail!: (detail: StorefrontDetail) => void;
    const result = new Promise<StorefrontDetail>(resolve => { resolveDetail = resolve; });
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REV, products: [{ ...product }], next: null }),
      detail: vi.fn(() => result),
    };
    const container = await renderNode(
      <Discovery api={api} home={home} products={[{ ...product }]} />,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    const pointer = async (section: string, type: 'pointerover' | 'pointerout') => {
      const link = container.querySelector(section + ' .sf-discovery-open')!;
      await act(async () => { link.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' })); });
    };
    await pointer('.sf-discovery-shelf', 'pointerover');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(api.detail).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(api.detail).toHaveBeenCalledTimes(1);
    await pointer('.sf-discovery-shelf', 'pointerout');
    await pointer('.sf-discovery-results', 'pointerover');
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(api.detail).toHaveBeenCalledTimes(1);
    await act(async () => { resolveDetail(makeDetail('studio')); });
    // The first poster in this listing is identical to its cover.
    expect(container.querySelector('.sf-discovery-results .sf-discovery-sample img')?.getAttribute('src'))
      .toBe(makeAsset(product.app_id, HASH_2).variants.w480);
    expect(container.querySelector('.sf-discovery-shelf .sf-discovery-sample')).toBeNull();
    await pointer('.sf-discovery-results', 'pointerout');
    expect(container.querySelector('.sf-discovery-sample')).toBeNull();
    expect(container.querySelector('.sf-discovery-results .sf-discovery-cover > img')?.getAttribute('data-src'))
      .toBe(product.media.capsule_wide.default.url);
  });

});

it('shows the matching Web safety declaration with the Web release version', async () => {
  const web = {
    url: 'https://safety.nimi.xyz/', version: '2.1.0',
    safety_profile: {
      intended_audience: 'general', content_descriptors: [], high_impact_decision_uses: [],
      ai: { direct_interaction: false, interaction_notice: 'none', subject_notice: 'none', risk_features: [], outputs: [] },
      data_practices: { publisher_direct_external_network: false, sensitive_data_categories: [], telemetry: [],
        commercial_features: [], third_party_account: 'none', user_content_sharing: 'none' },
    },
  };
  const product = makeDetail('safety', { web, technical: null, safety_summary: { version: web.version, declared: true } });
  const render = (detail: StorefrontDetail) => renderNode(
    <StorefrontDetailView product={detail} language="en" onBack={vi.fn()} actions={null} section="specs" />,
  );
  const page = await render(product);
  expect(page.textContent).toContain('Web v2.1.0');
  expect(page.querySelector('.sf-disclosure summary')?.textContent).toContain(web.version);
  await render({ ...product, safety_summary: { version: '1.0.0', declared: true } });
  expect(page.querySelector('.sf-disclosure')).toBeNull();
});
