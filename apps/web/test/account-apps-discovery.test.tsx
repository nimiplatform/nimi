import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@nimiplatform/kit/ui';
import { RemoteSourceAccessState } from '@nimiplatform/sdk/runtime/wire-types';
import { appHome, assertDiscovery, discoveryPage, sampleApp } from '../../../packages/storefront-ui/test/discovery-cases.js';
import { AccountApps } from '../src/auth/account-apps.js';
import { AccountCatalogProvider } from '../src/shared/catalog-cache.js';

const manager = vi.hoisted(() => ({
  primary: null as { bindingId: string } | null,
  access: { bindingId: 'pc', sources: [] as {
    clientId: string; state: number; appId?: string; origin?: string; sourceRevision?: string;
  }[] },
  presence: 'unknown',
  connected: false,
  connection: null as { closed: boolean } | null,
  action: vi.fn((perform: () => Promise<void>) => perform()),
  refreshPrimary: vi.fn(),
  refreshPresence: vi.fn(),
  refreshAccess: vi.fn(),
  pauseSource: vi.fn(),
  connect: vi.fn(),
}));
const verify = vi.hoisted(() => vi.fn());
vi.mock('@nimiplatform/sdk/realm/runtime-client', () => ({ readRuntimeClientSource: verify }));
vi.mock('../src/auth/browser-realm.js', () => ({ webRealmOrigin: () => 'https://realm.nimi.test' }));
const language = vi.hoisted(() => ({ language: 'en' }));
vi.mock('../src/auth/account-manager-session.js', () => ({ useAccountManager: () => manager }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: language }) }));

const base = '/.well-known/nimi-apps';
const home = base + '/home';
const garden = sampleApp('garden', '花园');
const first = { ...discoveryPage, products: [garden], next: 'cursor' };
const second = { ...discoveryPage, products: [sampleApp('paper', '纸张')], next: 'third' };
const detail = { ...garden, schema_version: 2, revision: appHome.revision, detail_status: 'published',
  storefront: null, publisher: null, technical: null };
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
let router: ReturnType<typeof createMemoryRouter>;
let requests: string[] = [];

function pendingResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

function json(data: unknown, age = 0) {
  return Response.json(data, { headers: { 'Cache-Control': 'max-age=60, must-revalidate', Age: String(age) } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  document.body.append(host);
  language.language = 'en';
  manager.primary = null;
  manager.connection = null;
  manager.connected = false;
  manager.presence = 'unknown';
  manager.access.sources = [];
  requests = [];
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  router.dispose();
  window.sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mount(read: (url: string) => Response | Promise<Response>, initial = '/account/apps?lang=en') {
  vi.stubGlobal('fetch', (url: string) => {
    requests.push(url);
    return read(url);
  });
  router = createMemoryRouter([
    { path: '/account/apps', element: <AccountApps /> },
    { path: '/account/apps/:slug', element: <AccountApps /> },
    { path: '/account/explore', element: <p>Explore</p> },
  ], { initialEntries: [initial] });
  await act(async () => root.render(
    <TooltipProvider>
      <AccountCatalogProvider owner="reader"><RouterProvider router={router} /></AccountCatalogProvider>
    </TooltipProvider>,
  ));
}

const advance = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const cards = () => [...host.querySelectorAll('.sf-discovery-results article')].map(el => el.getAttribute('data-app-id'));
const launch = () => host.querySelector<HTMLAnchorElement>('.sf-discovery-results .sf-discovery-launch');
const link = () => host.querySelector<HTMLAnchorElement>('.sf-discovery-results .sf-discovery-open')!;
const detailLaunch = () => host.querySelector<HTMLAnchorElement>('.sf-actions [target="_blank"]');
const params = () => new URLSearchParams(router.state.location.search);
const navigate = (destination: string) => act(async () => { await router.navigate(destination); });
const back = () => act(async () => { await router.navigate(-1); });

async function press(label: string) {
  const target = [...host.querySelectorAll('button')].find(button =>
    button.textContent?.trim() === label || button.getAttribute('aria-label') === label);
  expect(target, label).toBeDefined();
  await act(async () => target!.click());
}

async function search(term: string) {
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, term);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('presents the shared directory order and search results through the signed-in Apps route', async () => {
  language.language = 'zh';
  await mount(url => json(url === home ? appHome : discoveryPage), '/account/apps?lang=zh');
  expect(host.querySelector('.sf-discovery-grid[data-sf-skeleton]')).toBeTruthy();
  expect(host.textContent).toContain('正在读取应用目录');
  await advance();
  assertDiscovery(host);
  expect(host.querySelector('[data-app-id="studio.orchard"] .sf-discovery-launch')).toBeNull();
  await search('园');
  await advance(160);
  expect(params().get('q')).toBe('园');
  assertDiscovery(host, true);
});

it('keeps shelf scope in the URL and does not silently narrow a new search from Home', async () => {
  const shelf = { id: 'today', kind: 'featured', layout: 'grid', title: { en: 'Today' }, items: [garden] };
  await mount(url => json(url === home ? { ...appHome, shelves: [shelf] } : url.includes('q=paper') ? second : first));
  await advance();
  await press('View all · Today');
  expect(params().get('shelf')).toBe('today');
  await navigate('/account/explore');
  await navigate('/account/apps?lang=en&q=paper');
  await advance(160);
  expect(cards()).toEqual(['studio.paper']);
});

it('preserves independent URL filters, clears the cursor, and sends just the final query', async () => {
  await mount(url => json(url === home ? appHome : first), '/account/apps?lang=en&carrier=hosted-web&after=old');
  await advance();
  await search('字幕');
  await search('字幕 & C++');
  expect(params().get('q')).toBe('字幕 & C++');
  expect(params().get('carrier')).toBe('hosted-web');
  expect(params().has('after')).toBe(false);
  expect(host.textContent).not.toContain('Load more');
  await press('More filters');
  const selects = [...host.querySelectorAll('select')];
  expect(selects).toHaveLength(4);
  for (const [index, value] of ['windows', 'community', 'local-first', 'name'].entries()) {
    await act(async () => {
      selects[index]!.value = value;
      selects[index]!.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  await advance(160);
  expect(requests).toHaveLength(3);
  expect(Object.fromEntries(new URL(requests.at(-1)!, 'https://nimi.ai').searchParams)).toEqual({
    q: '字幕 & C++', carrier: 'hosted-web', os: 'windows', origin: 'community', tag: 'local-first', sort: 'name',
  });
  await press('Clear filters');
  expect(params().toString()).toBe('lang=en');
  expect(host.textContent).not.toContain('Included with Nimi');
});

it('offers the bundled filter only for an available installer and keeps its URL parameter', async () => {
  const included = {
    ...garden, distribution_modes: ['bundled'],
    bundled_target: { bundled_in: 'nimi-home-desktop', min_host_version: '1.0.0',
      installers: [{ target: 'windows-amd64', version: '1.0.0', url: 'https://nimi.ai/install.exe' }] },
  };
  await mount(url => json(url === home ? { ...appHome, has_bundled_apps: true } : { ...first, products: [included] }));
  await advance();
  await press('More filters');
  await press('Included with Nimi');
  expect(params().get('carrier')).toBe('bundled');
});

it('keeps the selected layout and expanded page on return, and separates native detail links from opening', async () => {
  const append = pendingResponse();
  await mount(url => url === home ? json(appHome) : url === base ? json(first)
    : url.endsWith('/garden') ? json(detail) : append.promise);
  await advance();
  expect(link().getAttribute('href')).toBe('/account/apps/garden?lang=en');
  expect(launch()?.href).toBe('https://garden.nimi.xyz/?nimi_launch=1&lang=en');
  expect(launch()?.target).toBe('_blank');
  await press('List view');
  await press('Load more');
  expect(host.querySelector('.sf-discovery-list[data-sf-skeleton]')).toBeTruthy();
  expect(cards()).toEqual(['studio.garden']);
  await act(async () => append.resolve(json(second)));
  expect(cards()).toEqual(['studio.garden', 'studio.paper']);
  await act(async () => link().click());
  expect(router.state.location.pathname).toBe('/account/apps/garden');
  expect(detailLaunch()?.href).toBe('https://garden.nimi.xyz/?nimi_launch=1&lang=en');
  expect(host.textContent).toContain('No primary PC linked');
  expect(host.querySelector('[href="/account/runtime?lang=en"]')).toBeTruthy();
  expect(manager.action).not.toHaveBeenCalled();
  await press('Back to apps');
  expect(host.querySelector('.sf-recent')).toBeNull();
  expect(host.querySelector('.sf-discovery-list')).toBeTruthy();
  await act(async () => launch()!.click());
  expect(router.state.location.pathname).toBe('/account/apps');
  await navigate('/account/explore');
  await back();
  await advance();
  expect(cards()).toEqual(['studio.garden', 'studio.paper']);
  expect(host.querySelector('.sf-discovery-list')).toBeTruthy();
  expect(host.querySelector('.sf-recent-action')?.getAttribute('href')).toBe(launch()?.href);
  expect(requests).toEqual([home, base, base + '?after=cursor', base + '/garden']);
});

it('refreshes even a fresh directory once and reuses the new result on return', async () => {
  manager.primary = { bindingId: 'pc' };
  manager.connected = true;
  manager.access.sources = [{ clientId: 'garden.web', state: RemoteSourceAccessState.PAUSED }];
  await mount(url => json(url === home ? appHome : first));
  await advance();
  await press('Refresh');
  await advance();
  await navigate('/account/explore');
  await navigate('/account/apps?lang=en');
  await advance();
  expect(requests).toEqual([home, base, home, base]);
});

it('expires launch links in place using remaining lifetime and keeps cached content on refresh failure', async () => {
  const list = vi.fn().mockReturnValueOnce(json(first, 58)).mockReturnValueOnce(new Response(null, { status: 503 }))
    .mockReturnValueOnce(json({ ...second, next: null }));
  await mount(url => url === home ? json(appHome) : list());
  await advance();
  expect(launch()).toBeTruthy();
  await advance(2_000);
  expect(launch()).toBeNull();
  expect(link().getAttribute('href')).toBe('/account/apps/garden?lang=en');
  expect(host.textContent).toContain('Check availability');
  await press('Refresh');
  await advance();
  expect(host.textContent).toContain('Could not refresh the app list');
  expect(host.querySelector('[data-sf-skeleton]')).toBeNull();
  expect(cards()).toEqual(['studio.garden']);
  expect(launch()).toBeNull();
  await press('Try again');
  await advance();
  expect(cards()).toEqual(['studio.paper']);
  expect(launch()).toBeTruthy();
  expect(requests).toEqual([home, base, home, base, base]);
});

it('lets an offline PC coexist with a current web link, then requires new evidence before opening again', async () => {
  manager.primary = { bindingId: 'pc' };
  manager.presence = 'offline';
  const read = vi.fn().mockReturnValueOnce(json(detail, 59)).mockReturnValueOnce(json(detail));
  await mount(read, '/account/apps/garden?lang=en');
  expect(host.textContent).toContain('Primary PC offline');
  expect(detailLaunch()).toBeTruthy();
  await advance(1_000);
  expect(detailLaunch()).toBeNull();
  expect(host.textContent).toContain('needs verification');
  await press('Refresh');
  expect(detailLaunch()).toBeTruthy();
  expect(requests).toEqual([base + '/garden', base + '/garden']);
});

it('offers verification through details when a paused client has no matching source proof', async () => {
  manager.primary = { bindingId: 'pc' };
  manager.connected = true;
  manager.access.sources = [{ clientId: 'garden.web', state: RemoteSourceAccessState.PAUSED }];
  await mount(url => json(url === home ? appHome : url === base ? first : detail));
  await advance();
  expect(launch()).toBeNull();
  await act(async () => link().click());
  expect(detailLaunch()).toBeNull();
  expect(host.textContent).toContain('needs verification');
  expect(host.textContent).not.toContain('Resume access');
  expect(manager.action).not.toHaveBeenCalled();
});

it('keeps an old catalog response unlaunchable until a fresh verification succeeds', async () => {
  const old = () => Response.json(detail, { headers: {
    'Cache-Control': 'max-age=60', Date: new Date(Date.now() - 180_000).toUTCString(), Age: '0',
  } });
  const read = vi.fn().mockImplementationOnce(old).mockImplementationOnce(old).mockReturnValueOnce(json(detail));
  await mount(read, '/account/apps/garden?lang=en');
  expect(detailLaunch()).toBeNull();
  await press('Refresh');
  expect(detailLaunch()).toBeNull();
  expect(host.textContent).toContain('date and time');
  await press('Refresh');
  expect(detailLaunch()).toBeTruthy();
  expect(host.textContent).not.toContain('date and time');
});

it('retries only the failed recommendations when the list loaded successfully but was empty', async () => {
  const readHome = vi.fn().mockReturnValueOnce(new Response(null, { status: 503 })).mockReturnValueOnce(json(appHome));
  await mount(url => url === home ? readHome() : json({ ...first, products: [], next: null }));
  await advance();
  expect(host.textContent).toContain('Could not refresh recommendations');
  expect(host.textContent).toContain('No public apps yet.');
  await press('Try again');
  await advance();
  expect(requests).toEqual([home, base, home]);
  expect(host.textContent).not.toContain('Could not refresh');
});

it('keeps the last page after an append failure, retries the cursor and restarts after revision change', async () => {
  const list = vi.fn().mockReturnValueOnce(json(first)).mockReturnValueOnce(json(second))
    .mockReturnValueOnce(new Response(null, { status: 503 }))
    .mockReturnValueOnce(json({ ...first, revision: 'c'.repeat(64) }))
    .mockReturnValueOnce(json({ ...first, products: [sampleApp('new', '新版')], revision: 'c'.repeat(64) }));
  await mount(url => url === home ? json(appHome) : list());
  await advance();
  await press('Load more');
  await press('Load more');
  expect(cards()).toEqual(['studio.garden', 'studio.paper']);
  expect(host.textContent).toContain('Could not load more');
  await press('Try again');
  expect(cards()).toEqual(['studio.new']);
  expect(requests).toEqual([home, base, base + '?after=cursor', base + '?after=third', base + '?after=third', base]);
});

it('keeps an updated list visible and offers a refresh to recover matching recommendations', async () => {
  const revision = 'c'.repeat(64);
  const recommendations = { ...appHome, shelves: [
    { id: 'today', kind: 'featured', layout: 'grid', title: { en: 'Today' }, items: [garden] },
  ] };
  const readHome = vi.fn().mockReturnValueOnce(json(recommendations)).mockReturnValueOnce(json({ ...recommendations, revision }));
  await mount(url => url === home ? readHome() : json({ ...first, revision }));
  await advance();
  expect(cards()).toEqual(['studio.garden']);
  expect(host.textContent).not.toContain('Today');
  await press('Refresh');
  await advance();
  expect(requests).toEqual([home, base, home, base]);
  expect(host.textContent).toContain('Today');
});

it('ignores a late append and replaces a still-fresh second page on explicit refresh', async () => {
  const late = pendingResponse();
  const list = vi.fn().mockReturnValueOnce(json(first, 59)).mockReturnValueOnce(json(second))
    .mockReturnValueOnce(late.promise).mockReturnValueOnce(json({ ...first, next: 'newcursor' }))
    .mockReturnValueOnce(json({ ...second, products: [sampleApp('new', '新版')] }));
  await mount(url => url === home ? json(appHome) : list());
  await advance();
  await press('Load more');
  await press('Load more');
  await search('paper');
  await act(async () => late.resolve(json({ ...first, products: [sampleApp('late', '迟到')] })));
  expect(cards()).toEqual([]);
  await navigate('/account/apps?lang=en');
  expect(cards()).toEqual(['studio.garden', 'studio.paper']);
  await advance(1_000);
  await press('Refresh');
  await advance();
  expect(cards()).toEqual(['studio.garden', 'studio.new']);
  expect(requests).toEqual([home, base, base + '?after=cursor', base + '?after=third', home, base, base + '?after=newcursor']);
});

it('refreshes an expired second page with the new cursor without losing the expanded view', async () => {
  const list = vi.fn().mockReturnValueOnce(json(first)).mockReturnValueOnce(json(second, 59))
    .mockReturnValueOnce(json({ ...first, next: 'refreshed' })).mockReturnValueOnce(json(second));
  await mount(url => url === home ? json(appHome) : list());
  await advance();
  await press('Load more');
  const shortcuts = () => [...host.querySelectorAll<HTMLAnchorElement>('.sf-discovery-results .sf-discovery-launch')]
    .map(anchor => anchor.hostname);
  expect(shortcuts()).toEqual(['garden.nimi.xyz', 'paper.nimi.xyz']);
  await advance(1_001);
  expect(shortcuts()).toEqual(['garden.nimi.xyz']);
  await press('Refresh');
  await advance();
  expect(cards()).toEqual(['studio.garden', 'studio.paper']);
  expect(shortcuts()).toEqual(['garden.nimi.xyz', 'paper.nimi.xyz']);
  expect(requests).toEqual([home, base, base + '?after=cursor', home, base, base + '?after=refreshed']);
});

it('requires the current source revision on refresh and again before resuming a paused source', async () => {
  manager.primary = { bindingId: 'pc' };
  manager.connected = true;
  manager.connection = { closed: false };
  manager.presence = 'recently_online';
  const source = {
    appId: 'studio.garden', clientId: 'garden.web', kind: 'web', role: 'app',
    origin: 'https://garden.nimi.xyz', redirectUri: 'https://garden.nimi.xyz/', sourceRevision: 2,
  };
  manager.access.sources = [{ ...source, state: RemoteSourceAccessState.PAUSED, sourceRevision: '2' }];
  manager.refreshAccess.mockResolvedValue(manager.access);
  verify.mockResolvedValueOnce({ ...source, sourceRevision: 1 })
    .mockResolvedValueOnce(source).mockResolvedValueOnce({ ...source, sourceRevision: 3 })
    .mockResolvedValueOnce({ ...source, sourceRevision: 3 });
  await mount(() => json(detail), '/account/apps/garden?lang=en');
  expect(detailLaunch()).toBeNull();
  expect(host.textContent).not.toContain('Resume access');
  await press('Refresh');
  expect(verify).toHaveBeenCalledTimes(2);
  expect(detailLaunch()).toBeNull();
  await press('Resume access');
  expect(verify).toHaveBeenCalledTimes(4);
  expect(host.textContent).toContain('Source updated');
  expect(host.textContent).toContain('Review and confirm this source');
  expect(host.textContent).not.toContain('Resume access');
  expect(manager.pauseSource).not.toHaveBeenCalled();
});

it('resumes using the freshly matched source and access record without nesting manager actions', async () => {
  manager.primary = { bindingId: 'pc' };
  manager.connected = true;
  manager.connection = { closed: false };
  manager.presence = 'recently_online';
  const source = {
    appId: 'studio.garden', clientId: 'garden.web', kind: 'web', role: 'app',
    origin: 'https://garden.nimi.xyz', redirectUri: 'https://garden.nimi.xyz/', sourceRevision: 2,
  };
  const paused = { ...source, state: RemoteSourceAccessState.PAUSED, sourceRevision: '2' };
  manager.access.sources = [paused];
  manager.refreshAccess.mockResolvedValueOnce(manager.access).mockResolvedValueOnce({
    bindingId: 'pc', sources: [{ ...paused, sourceRevision: '3' }],
  });
  verify.mockResolvedValueOnce(source).mockResolvedValueOnce({ ...source, sourceRevision: 3 })
    .mockResolvedValueOnce({ ...source, sourceRevision: 3 });
  await mount(() => json(detail), '/account/apps/garden?lang=en');
  await press('Resume access');
  expect(manager.pauseSource).toHaveBeenCalledExactlyOnceWith(manager.connection, source.clientId, false);
  expect(manager.action).toHaveBeenCalledOnce();
  expect(manager.refreshAccess).toHaveBeenCalledTimes(2);
  expect(manager.refreshPrimary).not.toHaveBeenCalled();
});

it('distinguishes initial failure from an empty list and leaves retry available', async () => {
  const list = vi.fn().mockReturnValueOnce(new Response(null, { status: 503 })).mockReturnValueOnce(json(first));
  await mount(url => url === home ? json(appHome) : list());
  await advance();
  expect(host.textContent).toContain('The app catalog could not be loaded');
  expect(host.textContent).not.toContain('No public apps yet');
  await press('Try again');
  expect(host.querySelector('[data-sf-skeleton]')).toBeTruthy();
  await advance();
  expect(cards()).toEqual(['studio.garden']);
});

it('keeps the selected carrier when search starts immediately after the platform click', async () => {
  await mount(url => json(url === home ? appHome : discoveryPage));
  await advance();
  const web = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(el => el.textContent === 'Web')!;
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    web.click();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Actual');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(params().get('carrier')).toBe('hosted-web');
  expect(params().get('q')).toBe('Actual');
  expect(web.getAttribute('aria-checked')).toBe('true');
  await advance(160);
  const request = new URL(requests.at(-1)!, 'https://nimi.ai');
  expect(Object.fromEntries(request.searchParams)).toEqual({ q: 'Actual', carrier: 'hosted-web' });
});

it('keeps an incomplete 200 detail read separate from a network failure and retries the original slug', async () => {
  const read = vi.fn().mockReturnValueOnce(json({ ...detail, revision: undefined })).mockReturnValueOnce(json(detail));
  await mount(read, '/account/apps/garden?lang=en');
  expect(host.textContent).toContain('The app details do not match the current catalog');
  expect(detailLaunch()).toBeNull();
  await press('Try again');
  expect(detailLaunch()?.href).toBe('https://garden.nimi.xyz/?nimi_launch=1&lang=en');
  expect(requests).toEqual([base + '/garden', base + '/garden']);
});

it('reserves the genre control while a catalog search starts before categories arrive', async () => {
  const categories = pendingResponse();
  await mount(url => url === home ? categories.promise : json(discoveryPage));
  const web = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(el => el.textContent === 'Web')!;
  expect(host.querySelector('.sf-discovery-genre[data-sf-skeleton]')).toBeTruthy();
  await act(async () => web.click());
  await search('Actual');
  await act(async () => categories.resolve(json(appHome)));
  expect(host.querySelector('.sf-discovery-genre [role=combobox]')).toBeTruthy();
  expect(web.getAttribute('aria-checked')).toBe('true');
  expect(params().get('carrier')).toBe('hosted-web');
  expect(params().get('q')).toBe('Actual');
});
