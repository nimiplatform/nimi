import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { storefrontFiltersSchema } from '../src/core.js';
import type {
  StorefrontCard,
  StorefrontDetail,
  StorefrontFilters,
  StorefrontHome,
  StorefrontPage,
  StorefrontPoster,
  StorefrontSlot,
} from '../src/core.js';
import {
  CapsuleCard,
  ExperienceGallery,
  StoreImage,
  StorefrontCatalog,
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

describe('CapsuleCard and carrier badges', () => {
  it('derives carrier badges cleanly and renders them in .sf-meta without overlaying artwork', async () => {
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

    const onOpen = vi.fn();
    const container = await renderNode(
      <CapsuleCard product={card} language="en" nav={{ onOpen }} genre="Creation" />,
    );
    expect(container.querySelector('.sf-card-art .sf-carrier-pill')).toBeNull();
    const pills = Array.from(container.querySelectorAll('.sf-meta .sf-carrier-pill')).map((el) => el.textContent);
    expect(pills).toEqual(['Included with Nimi', 'Web', 'macOS']);

    const link = container.querySelector('.sf-card-link') as HTMLButtonElement;
    await act(async () => {
      link.click();
    });
    expect(onOpen).toHaveBeenCalledWith(card);
  });

  it('supports custom statusBadges and muted state', async () => {
    const card = makeCard('beta');
    const container = await renderNode(
      <CapsuleCard
        product={card}
        language="en"
        nav={{ onOpen: vi.fn() }}
        statusBadges={[{ id: 'ready', label: 'Ready', tone: 'ready' }]}
        muted
      />,
    );
    expect(container.querySelector('.sf-card')?.classList.contains('is-muted')).toBe(true);
    expect(container.querySelector('.sf-carrier-pill')?.textContent).toBe('Ready');
  });

  it('renders an independent action slot above the card link without triggering detail navigation', async () => {
    const card = makeCard('gamma');
    const onOpen = vi.fn();
    const onLaunch = vi.fn();
    const container = await renderNode(
      <CapsuleCard
        product={card}
        language="en"
        nav={{ onOpen }}
        action={
          <button type="button" className="sf-card-launch" onClick={onLaunch}>
            Open
          </button>
        }
      />,
    );
    const launchBtn = container.querySelector('.sf-card-action .sf-card-launch') as HTMLButtonElement;
    expect(launchBtn).not.toBeNull();
    await act(async () => {
      launchBtn.click();
    });
    expect(onLaunch).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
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

describe('StorefrontCatalog', () => {
  it('accepts a full-length search and bounds the input at the directory query limit', async () => {
    vi.useFakeTimers();
    const home = makeHome([makeCard('studio')]);
    const onFilters = vi.fn();
    const container = await renderNode(
      <StorefrontCatalog api={{ home: async () => home, list: vi.fn(), detail: vi.fn() }}
        initialHome={home} language="zh" filters={{ genre: 'creation', after: 'cursor' }}
        onFilters={onFilters} nav={{ onOpen: vi.fn() }} />,
    );
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(search.maxLength).toBe(160);
    const query = '图'.repeat(search.maxLength);
    const enter = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await enter(query);
    expect(onFilters).toHaveBeenCalledWith({ genre: 'creation', q: query });
    expect(storefrontFiltersSchema.safeParse(onFilters.mock.calls[0]![0]).success).toBe(true);
    expect(storefrontFiltersSchema.safeParse({ q: query + '画' }).success).toBe(false);
    await enter(query + '画');
    expect(onFilters).toHaveBeenLastCalledWith({ genre: 'creation', q: query });
    const prefix = query.slice(1);
    await enter(prefix + '🔎');
    expect(onFilters).toHaveBeenLastCalledWith({ genre: 'creation', q: prefix });
  });

  it('shares a pending showcase across shelf and grid and leaves the artwork in place on pointer exit', async () => {
    vi.useFakeTimers();
    const product = makeCard('studio');
    const home = makeHome([product]);
    let resolveDetail!: (detail: StorefrontDetail) => void;
    const result = new Promise<StorefrontDetail>(resolve => { resolveDetail = resolve; });
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REV, products: [{ ...product }], next: null }),
      detail: vi.fn(() => result),
    };
    const container = await renderNode(
      <StorefrontCatalog api={api} initialHome={home} language="en" filters={{}}
        onFilters={vi.fn()} nav={{ onOpen: vi.fn() }} />,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    const pointer = async (section: string, type: 'pointerover' | 'pointerout') => {
      const link = container.querySelector(section + ' .sf-card-link')!;
      await act(async () => { link.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' })); });
    };
    await pointer('.sf-shelf', 'pointerover');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(api.detail).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(api.detail).toHaveBeenCalledTimes(1);
    await pointer('.sf-shelf', 'pointerout');
    await pointer('.sf-all', 'pointerover');
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(api.detail).toHaveBeenCalledTimes(1);
    await act(async () => { resolveDetail(makeDetail('studio')); });
    // The first poster in this listing is identical to its cover.
    expect(container.querySelector('.sf-all .sf-discovery-sample img')?.getAttribute('src'))
      .toBe(makeAsset(product.app_id, HASH_2).variants.w480);
    expect(container.querySelector('.sf-shelf .sf-discovery-sample')).toBeNull();
    await pointer('.sf-all', 'pointerout');
    expect(container.querySelector('.sf-discovery-sample')).toBeNull();
    expect(container.querySelector('.sf-all .sf-card-art > img')?.getAttribute('src'))
      .toBe(product.media.capsule_wide.default.url);
  });

  it('uses de-commercialized heading, surfaces carrier quick chips, keeps previous results during search, and supports spotlight arrows', async () => {
    const cardA = makeCard('alpha');
    const cardB = makeCard('beta');
    const home = makeHome([cardA, cardB]);

    let resolveSecondList: ((page: StorefrontPage) => void) | null = null;
    const listMock = vi
      .fn<StorefrontDirectory['list']>()
      .mockResolvedValueOnce({ schema_version: 2, revision: REV, products: [cardA, cardB], next: null })
      .mockImplementationOnce(
        () =>
          new Promise<StorefrontPage>((resolve) => {
            resolveSecondList = resolve;
          }),
      );

    const api: StorefrontDirectory = {
      home: vi.fn<StorefrontDirectory['home']>().mockResolvedValue(home),
      list: listMock,
      detail: vi.fn<StorefrontDirectory['detail']>(),
    };

    const onFilters = vi.fn();
    let currentFilters: StorefrontFilters = {};
    const renderCatalog = (filters: StorefrontFilters) => {
      currentFilters = filters;
      return renderNode(
        <StorefrontCatalog
          api={api}
          language="en"
          filters={filters}
          onFilters={onFilters}
          nav={{ onOpen: vi.fn() }}
        />,
      );
    };

    const container = await renderCatalog({});
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.querySelector('h1')?.textContent).toBe('Explore apps');
    expect(container.textContent).not.toContain('App Store');

    // Carrier quick chips are visible above the fold without toggling advanced filters.
    const carrierButtons = Array.from(container.querySelectorAll('.sf-carriers button'));
    expect(carrierButtons.map((b) => b.textContent)).toEqual([
      'All formats',
      'Web',
      'Desktop',
      'Included with Nimi',
    ]);
    await act(async () => {
      (carrierButtons[1] as HTMLButtonElement).click();
    });
    expect(onFilters).toHaveBeenCalledWith({ carrier: 'hosted-web' });

    // Spotlight arrow navigation works via keyboard.
    const spotlight = container.querySelector('.sf-spotlight') as HTMLElement;
    expect(spotlight.querySelector('h2')?.textContent).toBe('Headline alpha');
    await act(async () => {
      spotlight.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(spotlight.querySelector('h2')?.textContent).toBe('Headline beta');

    // Searching preserves previously loaded cards while the new query is in flight.
    await renderCatalog({ ...currentFilters, q: 'beta' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 180));
    });
    expect(container.querySelectorAll('.sf-all .sf-card')).toHaveLength(2);
    expect(container.querySelector('.sf-updating')?.textContent).toBe('Updating…');

    await act(async () => {
      resolveSecondList?.({ schema_version: 2, revision: REV, products: [cardB], next: null });
    });
    expect(container.querySelectorAll('.sf-all .sf-card')).toHaveLength(1);
    expect(container.querySelector('.sf-updating')).toBeNull();
  });

  it('does not show total error banner when home fails but list succeeds', async () => {
    const cardA = makeCard('alpha');
    const api: StorefrontDirectory = {
      home: vi.fn<StorefrontDirectory['home']>().mockRejectedValue(new Error('home down')),
      list: vi
        .fn<StorefrontDirectory['list']>()
        .mockResolvedValue({ schema_version: 2, revision: REV, products: [cardA], next: null }),
      detail: vi.fn<StorefrontDirectory['detail']>(),
    };

    const container = await renderNode(
      <StorefrontCatalog
        api={api}
        language="en"
        filters={{}}
        onFilters={vi.fn()}
        nav={{ onOpen: vi.fn() }}
      />,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.querySelectorAll('.sf-all .sf-card')).toHaveLength(1);
    expect(container.textContent).not.toContain('The app catalog could not be loaded.');
  });

  it('clearing a filter keeps the taxonomy and never paginates the new catalog with the old cursor', async () => {
    const one = makeCard('one'), two = makeCard('two');
    const home = makeHome([one]);
    let finish!: (page: StorefrontPage) => void;
    const list = vi.fn<StorefrontDirectory['list']>()
      .mockResolvedValueOnce({ schema_version: 2, revision: REV, products: [one], next: 'filtered-cursor' })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ schema_version: 2, revision: REV, products: [two], next: null });
    const api: StorefrontDirectory = { list, home: async () => home, detail: vi.fn() };
    const render = (filters: StorefrontFilters) => renderNode(
      <StorefrontCatalog api={api} initialHome={home} language="en" filters={filters} onFilters={vi.fn()} nav={{onOpen:vi.fn()}} />,
    );
    const container = await render({ genre: 'creation' });
    const loadMore = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Load more');
    await vi.waitFor(() => expect(loadMore()).toBeDefined());
    await render({});
    expect(loadMore()).toBeUndefined();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await act(async () => finish({ schema_version: 2, revision: REV, products: [one], next: 'all-cursor' }));
    await act(async () => {
      const button = loadMore()!;
      button.click();
      button.click();
    });
    expect(list.mock.calls.map(([query]) => query.after)).toEqual([undefined, undefined, 'all-cursor']);
    expect(container.querySelectorAll('.sf-all .sf-card')).toHaveLength(2);
  });

  it('retains taxonomy genres and splits instant Web apps above Desktop-only apps when prioritizeWeb is enabled', async () => {
    const webApp = makeCard('web-one', { primary_genre: 'creation' });
    const desktopApp = makeCard('desk-one', {
      primary_genre: 'creation',
      distribution_modes: ['desktop'],
      web: null,
    });
    const home = makeHome([webApp, desktopApp]);
    home.taxonomy.genres.push({
      id: 'empty-genre',
      slug: 'empty-genre',
      label: { en: 'Empty Genre', zh: '空分类' },
      description: { en: 'No apps', zh: '暂无应用' },
      icon_token: 'circle',
      display_order: 2,
    });
    const api: StorefrontDirectory = {
      home: vi.fn<StorefrontDirectory['home']>().mockResolvedValue(home),
      list: vi
        .fn<StorefrontDirectory['list']>()
        .mockResolvedValue({ schema_version: 2, revision: REV, products: [desktopApp, webApp], next: null }),
      detail: vi.fn<StorefrontDirectory['detail']>(),
    };
    const container = await renderNode(
      <StorefrontCatalog
        api={api}
        language="en"
        filters={{}}
        onFilters={vi.fn()}
        nav={{ onOpen: vi.fn() }}
        prioritizeWeb
      />,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const genreButtons = Array.from(container.querySelectorAll('.sf-genres button')).map((b) => b.textContent);
    expect(genreButtons).toEqual(['All', 'Creation', 'Empty Genre']);
    const sectionHeads = Array.from(container.querySelectorAll('.sf-subsection-head')).map((el) => el.textContent);
    expect(sectionHeads).toEqual(['Instant Web apps1', 'Desktop apps1']);

    await renderNode(
      <StorefrontCatalog api={api} language="zh" filters={{}} onFilters={vi.fn()} nav={{ onOpen: vi.fn() }} prioritizeWeb />,
    );
    await vi.waitFor(() => {
      const headings = Array.from(container.querySelectorAll('.sf-subsection-head'), (el) => el.textContent);
      expect(headings).toEqual(['网页即刻使用1', '桌面应用1']);
    });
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
