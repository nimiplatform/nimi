import { readFile } from 'node:fs/promises';
import { URL as NodeURL } from 'node:url';
import { compile } from 'tailwindcss';
import { act, StrictMode } from 'react';
import { publicStorefrontDirectory } from '../src/shared/storefront.js';
import { TooltipProvider } from '@nimiplatform/kit/ui';
import { HomePartnerPanel } from '@nimiplatform/home-shell-ui/partner';
import { isPublished, observeProducts, startPublicationRead } from '../src/shared/publication.js';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RemoteSourceAccessState } from '@nimiplatform/sdk/runtime/wire-types';
import { AccountOverview } from '../src/auth/account-overview.js';
import { AccountCatalogCache, AccountCatalogProvider, clearPublicCatalog } from '../src/shared/catalog-cache.js';
import { publicationDeadline, storefrontHomeSchema, storefrontPageSchema } from '@nimiplatform/storefront-ui/core';

const manager = vi.hoisted(() => ({
  primary: null as { bindingId: string; displayName: string; validAfter: string } | null,
  primaryStatus: 'ready',
  activationPending: false,
  connected: false,
  access: { bindingId: 'pc', sources: [] as { clientId: string; state: number }[] },
}));
vi.mock('../src/auth/account-manager-session.js', () => ({ useAccountManager: () => manager }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }));

const homeUrl = '/.well-known/nimi-apps/home';
const revision = 'a'.repeat(64);
const genre = { id: 'ai-games', slug: 'ai-games', label: { en: 'Games', zh: '游戏' }, description: { en: 'Play', zh: '游玩' }, icon_token: 'gamepad', display_order: 1 };
const tag = { id: 'adventure', label: { en: 'Adventure', zh: '冒险' }, group: 'experience' };
const hash = 'b'.repeat(64);
const card = {
  app_id: 'studio.garden', slug: 'garden', publisher_id: 'studio', display_name: 'Garden', names: { en: 'Garden', zh: '花园' },
  taglines: {}, summaries: { en: 'Visit a garden', zh: '游览花园' }, default_locale: 'en', origin: 'community', upstream: null,
  distribution_modes: ['hosted-web'], bundled_target: null, pc_targets: [], pc_target_releases: {}, displayed_version: null,
  web: { url: 'https://garden.nimi.xyz/', version: '1.1.0', client_id: 'garden.web' }, capabilities: [], primary_genre: 'ai-games', secondary_genres: [],
  tag_ids: ['adventure'], accent_color: '#1476d4', surface_tone: 'light', active_revision: 1, updated_at: null,
  blocked: false,
  media: {
    icon: { alt: { en: 'Garden' }, default: { url: `https://media.nimi.ai/studio.garden/${hash}.png`, width: 512, height: 512, media_type: 'image/png' } },
    capsule_wide: { alt: { en: 'Garden' }, default: { url: `https://media.nimi.ai/studio.garden/${hash}.webp`, width: 1280, height: 720, media_type: 'image/webp' } },
  },
  license: 'MIT', repository: 'https://github.com/studio/garden', safety_summary: null,
};
const cursor = 'R2F0ZV9BRDU6MTIz-AB_9';
const home = { schema_version: 2, revision, taxonomy: { genres: [genre], tags: [tag] }, hero_spotlight: [], shelves: [] };
const page = { schema_version: 2, revision, products: [card], next: cursor };
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
let router: ReturnType<typeof createMemoryRouter>;

function pendingResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  manager.access.sources = [];
  manager.primary = null;
  manager.primaryStatus = 'ready';
  manager.connected = false;
  manager.activationPending = false;
  document.body.append(host);
  router = createMemoryRouter([
    { path: '/account', element: <AccountOverview user={{ id: 'test' }} /> },
    { path: '/account/apps', element: <div /> },
    { path: '/account/explore', element: <div /> },
    { path: '/account/runtime', element: <div /> },
    { path: '/account/apps/garden', element: <div /> },
  ], { initialEntries: ['/account'] });
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  router.dispose();
  host.remove();
  vi.useRealTimers();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount() {
  await act(async () => root.render(
    <StrictMode><TooltipProvider>
      <AccountCatalogProvider owner="test"><RouterProvider router={router} /></AccountCatalogProvider>
    </TooltipProvider></StrictMode>,
  ));
}

it('restores public pages only for the same signed-in account and expires taxonomy separately', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  const cache = new AccountCatalogCache('reader');
  const data = storefrontPageSchema.parse(page);
  cache.writeHome(storefrontHomeSchema.parse(home));
  cache.writePage({}, data);
  cache.writePage({ genre: 'ai-games', q: 'personal search' }, data);
  cache.writeExplore('characters', '', 20, { items: [], nextCursor: null, totalCount: 0 });
  expect(cache.readPage({ q: 'personal search', genre: 'ai-games' })?.value).toEqual(data);
  const reloaded = new AccountCatalogCache('reader');
  expect(reloaded.readPage({})).toEqual({ value: data, fresh: false });
  expect(reloaded.readHome()?.fresh).toBe(true);
  expect(reloaded.readExplore('characters', '', 20)).toBeUndefined();
  expect(reloaded.readPage({ genre: 'ai-games', q: 'personal search' })).toBeUndefined();
  expect(new AccountCatalogCache('another').readPage({})).toBeUndefined();
  clock.mockReturnValue(301_000);
  expect(reloaded.readHome()?.fresh).toBe(true);
  clock.mockReturnValue(1_801_000);
  expect(reloaded.readHome()?.fresh).toBe(false);
  clock.mockReturnValue(1_001);
  clearPublicCatalog();
  expect(new AccountCatalogCache('reader').readHome()).toBeUndefined();
});

it('ignores corrupt stored data and still caches in memory when storage is unavailable', () => {
  const data = storefrontPageSchema.parse(page);
  new AccountCatalogCache('reader').writePage({}, data);
  const key = window.sessionStorage.key(0)!;
  window.sessionStorage.setItem(key, window.sessionStorage.getItem(key)!.replace('https://garden.nimi.xyz/', 'invalid'));
  expect(new AccountCatalogCache('reader').readPage({})).toBeUndefined();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
  const memory = new AccountCatalogCache('reader');
  memory.writePage({}, data);
  expect(memory.readPage({})?.value).toBe(data);
});

function publication(age = 0, items = [card]) {
  const shelf = { id: 'picks', kind: 'featured', title: { en: 'Featured' }, layout: 'capsule-row', items };
  return Response.json({ ...home, shelves: [shelf] }, { headers: { 'Cache-Control': 'public, max-age=60, must-revalidate', Age: String(age) } });
}

const launch = () => host.querySelector<HTMLAnchorElement>('a[data-testid="home-app:studio.garden"]');

it.each(['light', 'dark'])('keeps a single Home focus treatment after the account CSS loads (%s)', async scheme => {
  await act(async () => root.render(
    <HomePartnerPanel scopeKey="reader" client={null} locale="en" connecting={false} onConnect={() => {}} />,
  ));
  const field = host.querySelector<HTMLTextAreaElement>('textarea')!;
  const form = field.form!;
  const css = document.createElement('style');
  const utilities = await compile('@layer utilities { @tailwind utilities; }');
  const [theme, overview, account] = await Promise.all([
    readFile(new NodeURL(`../../../kit/ui/src/generated/themes/${scheme}.css`, import.meta.url), 'utf8'),
    readFile(new NodeURL('../../../packages/home-shell-ui/src/overview.css', import.meta.url), 'utf8'),
    readFile(new NodeURL('../src/auth/account-center.css', import.meta.url), 'utf8'),
  ]);
  css.textContent = [
    '@layer base, components, utilities;',
    theme,
    overview,
    utilities.build([...form.classList, ...field.classList]),
    account,
  ].join('\n');
  const rootTheme = document.documentElement.dataset;
  const previousScheme = rootTheme.nimiScheme;
  rootTheme.nimiScheme = scheme;
  host.classList.add('ac-root', 'ac-root--home-shell');
  document.head.append(css);
  try {
    const restingShadow = getComputedStyle(field).boxShadow;
    const restingPanel = getComputedStyle(form).boxShadow;
    expect(getComputedStyle(host).backgroundImage).toBe('none');
    await act(async () => field.focus());
    expect(document.activeElement).toBe(field);
    expect(form.matches(':focus-within')).toBe(true);
    expect(getComputedStyle(field).outlineStyle).toBe('none');
    expect(getComputedStyle(field).boxShadow).toBe(restingShadow);
    expect(getComputedStyle(field).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    const focused = getComputedStyle(form);
    expect(focused.boxShadow).not.toBe(restingPanel);
    expect(focused.boxShadow).toContain('0px 0px 0px 1px');
    const lift = focused.getPropertyValue('--nimi-home-composer-shadow-focus').trim();
    expect(lift).not.toBe('');
    expect(focused.getPropertyValue('--tw-shadow')).toContain(lift);
  } finally {
    css.remove();
    host.classList.remove('ac-root', 'ac-root--home-shell');
    if (previousScheme === undefined) delete rootTheme.nimiScheme;
    else rootTheme.nimiScheme = previousScheme;
  }
});

it('keeps the task overview usable when unbound and shares directory eligibility with a connected PC', async () => {
  const products = pendingResponse();
  const fetch = vi.fn(() => products.promise);
  vi.stubGlobal('fetch', fetch);
  await mount();
  expect(host.querySelectorAll('.home-dock-loading span')).toHaveLength(6);
  expect(host.querySelector('form[role=search]')).toBeNull();
  expect(host.querySelector('[data-testid=home-quick-jump-trigger]')).toBeTruthy();
  expect(host.textContent).toContain('Bind primary PC');
  await act(async () => products.resolve(publication()));
  expect(launch()?.href).toBe('https://garden.nimi.xyz/?nimi_launch=1&lang=en');
  await act(async () => router.navigate('/account/apps'));
  manager.primary = { bindingId: 'pc', displayName: 'Other PC', validAfter: '2099-01-01T00:00:00Z' };
  manager.connected = true;
  manager.activationPending = true;
  manager.access.sources = [{ clientId: 'garden.web', state: RemoteSourceAccessState.PAUSED }];
  await act(async () => router.navigate(-1));
  expect(launch()).toBeNull();
  expect(host.textContent).toContain('Other PC');
  expect(host.textContent).toContain('2099');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(homeUrl, expect.anything());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="home-app:studio.garden"]')!.click());
  expect(router.state.location.pathname).toBe('/account/apps/garden');
});

it('expires the old address on time even when another view loaded the same product again', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async () => publication(59));
  await mount();
  expect(launch()).not.toBeNull();
  await act(async () => observeProducts([storefrontPageSchema.parse(page).products[0]!], Date.now() + 60_000, startPublicationRead()));
  await act(async () => vi.advanceTimersByTimeAsync(1_001));
  expect(launch()).toBeNull();
  expect(host.querySelector('[data-testid="home-app:studio.garden"]')).not.toBeNull();
  const refresh = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Refresh Web apps');
  await act(async () => refresh!.click());
  expect(launch()?.href).toBe('https://garden.nimi.xyz/?nimi_launch=1&lang=en');
  expect(host.textContent).not.toContain('Refresh Web apps');
});

it('keeps a direct Browse apps action when the catalog has no curated Web picks', async () => {
  const shelf = { id: 'all', kind: 'new-releases', title: { en: 'New' }, layout: 'grid', items: [card] };
  const fetch = vi.fn(async () => Response.json({ ...home, shelves: [shelf] }));
  vi.stubGlobal('fetch', fetch);
  await mount();
  expect(launch()).toBeNull();
  const browse = host.querySelector<HTMLButtonElement>('[data-testid=home-apps-more-tile]')!;
  expect(browse.textContent).toBe('Browse apps');
  await act(async () => browse.click());
  expect(router.state.location.pathname).toBe('/account/apps');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('promotes a real visit without relabelling other Web apps as recently visited', async () => {
  const products = [{ ...card, app_id: 'studio.paint', slug: 'paint', names: { en: 'Paint', zh: '画板' },
    web: { ...card.web, client_id: 'paint.web', url: 'https://paint.nimi.xyz/' } }, card];
  vi.stubGlobal('fetch', async () => publication(0, products));
  await mount();
  const names = () => [...host.querySelectorAll('.home-dock-control')].map(button => button.getAttribute('aria-label'));
  expect(names()).toEqual([expect.stringContaining('Paint'), expect.stringContaining('Garden')]);
  launch()!.addEventListener('click', event => event.preventDefault());
  await act(async () => launch()!.click());
  await act(async () => router.navigate('/account/apps'));
  await act(async () => router.navigate(-1));
  expect(names()).toEqual([expect.stringContaining('Garden · Recently visited'), expect.stringContaining('Paint')]);
  expect(names()[1]).not.toContain('Recently visited');
});

it('invalidates an earlier publication when the revision changes without a version change', () => {
  const first = storefrontPageSchema.parse(page).products[0]!;
  const next = { ...first, web: { ...first.web! }, active_revision: 2 };
  const until = Date.now() + 60_000;
  observeProducts([first], until, startPublicationRead());
  expect(isPublished(first)).toBe(true);
  observeProducts([next], until, startPublicationRead());
  expect(isPublished(first)).toBe(false);
  expect(isPublished(next)).toBe(true);
});

it('keeps the card but withdraws stale launches after refresh failure and rechecks on retry', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockResolvedValueOnce(publication())
    .mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(publication());
  vi.stubGlobal('fetch', fetch);
  await mount();
  await act(async () => router.navigate('/account/apps'));
  await act(async () => vi.advanceTimersByTimeAsync(60_500));
  await act(async () => router.navigate(-1));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Could not refresh');
  expect(launch()).toBeNull();
  expect(host.querySelector('[data-testid="home-app:studio.garden"]')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[role=alert] button')!.click());
  expect(launch()).not.toBeNull();
  expect(host.querySelector('[role=alert]')).toBeNull();
});

it.each(['apps', 'worlds', 'characters'])('quick jump opens %s with the typed term while the PC is unavailable', async catalog => {
  manager.primaryStatus = 'error';
  vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }));
  await mount();
  expect(host.querySelector('[role=alert]')?.textContent).toContain('could not be loaded');
  expect(host.textContent).toContain('PC status unavailable');
  expect(host.textContent).not.toContain('Bind primary PC');
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  try {
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="home-quick-jump-trigger"]')!.click());
    const input = document.querySelector<HTMLInputElement>('[role=combobox]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  星河 & C++ ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(router.state.location.search).toBe('');
    await act(async () => document.querySelector<HTMLButtonElement>(`[data-testid="home-quick-jump-item:search:${catalog}"]`)!.click());
    expect(router.state.location.pathname).toBe(catalog === 'apps' ? '/account/apps' : '/account/explore');
    const params = new URLSearchParams(router.state.location.search);
    expect(Object.fromEntries(params)).toEqual({ lang: 'en', q: '星河 & C++', ...(catalog === 'apps' ? {} : { tab: catalog }) });
    await act(async () => router.navigate(-1));
    expect(router.state.location.pathname).toBe('/account');
    expect(router.state.location.search).toBe('');
  } finally {
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

it('uses the remaining response lifetime and never caches blocked responses as launchable', () => {
  const now = Date.UTC(2026, 11, 27);
  const age = (policy: string) => new Headers({ 'Cache-Control': policy, Date: new Date(now - 20_000).toUTCString(), Age: '15' });
  expect(publicationDeadline(age('public, max-age=120'), now - 100, now)).toBe(now + 40_000);
  expect(publicationDeadline(age('no-store'), now - 100, now)).toBe(0);
});

it('does not restore a withdrawn launch when an older public listing arrives later', async () => {
  const late = pendingResponse();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(page, { headers: { 'Cache-Control': 'max-age=60' } })).mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(new Response(null, { status: 410 })));
  const signal = new AbortController().signal;
  const first = await publicStorefrontDirectory.list({}, signal);
  const pending = publicStorefrontDirectory.list({ carrier: 'hosted-web' }, signal);
  await expect(publicStorefrontDirectory.detail('garden', signal)).rejects.toThrow('storefront-not-found');
  late.resolve(Response.json(page, { headers: { 'Cache-Control': 'max-age=60', Age: '20' } }));
  expect(isPublished((await pending).products[0]!)).toBe(false);
  expect(isPublished(first.products[0]!)).toBe(false);
});
