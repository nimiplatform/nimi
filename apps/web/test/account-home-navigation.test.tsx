import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, Link, RouterProvider, useBlocker, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { assertHomeNavigation } from '../../../packages/home-shell-ui/test/navigation-cases.js';
import { AccountDraftDialog, AccountFrame } from '../src/auth/account-center-layout.js';
import { initializeWebAccountI18n } from '../src/auth/i18n.js';
import { readStorefrontFilters } from '../src/shared/catalog-query.js';
import { useWebLocaleSync } from '../src/shared/use-page-locale.js';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function mountFrame(initial: string, width = 1440, dirty = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media === '(max-width: 767px)' && width < 768,
    media, addEventListener() {}, removeEventListener() {},
  }));
  await initializeWebAccountI18n();
  function Workspace() {
    useWebLocaleSync();
    const location = useLocation();
    const navigate = useNavigate();
    const blocker = useBlocker(dirty && location.pathname === '/account/profile');
    return (
      <AccountFrame user={{ id: 'reader', displayName: 'Reader' }} working={false} onSignOut={() => {}} hostActive pendingReceivedCount={2}>
        <AccountDraftDialog blocker={blocker} />
        {location.pathname === '/account/explore' && (
          <button data-view-key="spotlight-art:garden" type="button"
            onClick={() => navigate('/account/explore/worlds/garden?lang=en')}>Garden</button>
        )}
        {location.pathname === '/account/explore/worlds/garden' && !location.search.includes('view=reader') && (
          <>
            <button data-view-key="reader-story" type="button">Read</button>
            <Link to="/account/explore/characters/worldCharacter/garden/lin?lang=en" data-view-key="person:lin">Lin</Link>
          </>
        )}
        {location.pathname.startsWith('/account/explore/characters/') && (
          <Link to="/account/explore/worlds/garden?lang=en">World</Link>
        )}
        {location.pathname === '/account/apps' && (
          <>
            <Link data-view-key="recent:garden" to="/account/apps/garden?lang=zh">最近访问</Link>
            <Link data-view-key="catalog:garden" to="/account/apps/garden?lang=zh">花园</Link>
          </>
        )}
      </AccountFrame>
    );
  }
  const router = createMemoryRouter([{ path: '/account/*', element: <Workspace /> }], { initialEntries: [initial] });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(<RouterProvider router={router} />));
  const click = async (selector: string) => {
    const control = host.querySelector<HTMLElement>(selector);
    expect(control, selector).toBeTruthy();
    await act(async () => control!.click());
  };
  const select = (id: string) => click(`[data-home-destination="${id}"]`);
  return {
    host, router, click, select,
    dispose: () => {
      act(() => root.unmount());
      router.dispose();
      host.remove();
    },
  };
}

it.each([[390, 'mobile-tabs'], [768, 'desktop-rail'], [1440, 'desktop-rail']] as const)(
  'keeps the original localized URL, rail order and account tasks at %ipx',
  async (width, layout) => {
    const { host, router, click, select, dispose } = await mountFrame('/account/apps/garden?lang=en', width);
    try {
      expect(router.state.location.pathname).toBe('/account/apps/garden');
      assertHomeNavigation(host, layout, 'en', 'apps');
      expect(host.querySelector('header input[type=search]')).toBeNull();
      expect(host.querySelector('#account-content')?.getAttribute('tabindex')).toBe('-1');
      for (const [id, path] of [
        ['home', '/account'], ['explore', '/account/explore'], ['apps', '/account/apps'], ['connections', '/account/runtime'],
      ] as const) {
        await select(id);
        expect(router.state.location.pathname + router.state.location.search).toBe(path + '?lang=en');
        assertHomeNavigation(host, layout, 'en', id);
        const width = id === 'apps' ? 'wide' : 'default';
        expect(host.querySelector('[data-stage-width]')?.getAttribute('data-stage-width')).toBe(width);
      }
      expect(host.querySelector('.ac-friend-alert-pill')?.getAttribute('href')).toBe('/account/friends?view=received&lang=en');
      const trigger = '[data-testid="home-shell-account-trigger"]';
      expect(host.querySelectorAll(trigger)).toHaveLength(1);
      await click(trigger);
      const menu = host.querySelector('[role="menu"]')!;
      for (const section of ['profile', 'friends', 'privacy', 'security', 'sessions', 'data', 'download']) {
        expect(menu.querySelector(`a[href="/account/${section}?lang=en"]`)).toBeTruthy();
      }
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      expect(document.activeElement).toBe(host.querySelector(trigger));
      await click(trigger);
      await click('[role="menu"] a[href="/account/privacy?lang=en"]');
      assertHomeNavigation(host, layout, 'en', null);
      expect(host.querySelector(trigger)?.getAttribute('aria-current')).toBe('page');
      expect(host.querySelector('.home-settings-sidebar [aria-current="page"]')?.getAttribute('href')).toBe('/account/privacy?lang=en');
      await click('.home-settings-sidebar a[href="/account/download?lang=en"]');
      assertHomeNavigation(host, layout, 'en', null);
      expect(router.state.location.pathname).toBe('/account/download');
      const currentDownload = layout === 'mobile-tabs' ? trigger : '[data-home-destination="download"]';
      expect(host.querySelector(currentDownload)?.getAttribute('aria-current')).toBe('page');
      await act(async () => router.navigate('/account/connect?lang=en'));
      expect(host.querySelector('nav')).toBeNull();
      expect(host.querySelector(trigger)).toBeNull();
    } finally {
      dispose();
    }
  },
);

it('keeps a single active profile link and lets keyboard users traverse the account menu', async () => {
  const { host, click, dispose } = await mountFrame('/account/profile?lang=en');
  try {
    await click('[data-testid="home-shell-account-trigger"]');
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    const items = menu.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(document.activeElement).toBe(items[0]);
    for (const [key, index] of [['End', items.length - 1], ['ArrowDown', 0], ['ArrowDown', 1], ['Home', 0]] as const) {
      await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
      expect(document.activeElement).toBe(items[index]);
    }
  } finally {
    dispose();
  }
});

it('restores query, scroll and keyboard focus across detail, history and catalog switches', async () => {
  const query = new URLSearchParams({ lang: 'zh', carrier: 'hosted-web', after: 'cursor', q: '字幕 & C++' });
  const { host, router, select, dispose } = await mountFrame('/account/apps?' + query);
  const viewport = host.querySelector<HTMLElement>('.home-stage-scroll-viewport')!;
  const params = () => new URLSearchParams(router.state.location.search);
  const scroll = (value: number) => {
    viewport.scrollTop = value;
    viewport.dispatchEvent(new Event('scroll'));
  };
  try {
    assertHomeNavigation(host, 'desktop-rail', 'zh', 'apps');
    const link = () => viewport.querySelector<HTMLAnchorElement>('a[data-view-key="catalog:garden"]')!;
    scroll(430);
    await act(async () => {
      link().focus();
      link().click();
    });
    expect(viewport.scrollTop).toBe(0);
    await act(async () => router.navigate(-1));
    expect(viewport.scrollTop).toBe(430);
    expect(document.activeElement).toBe(link());
    await act(async () => router.navigate(1));
    expect(router.state.location.pathname).toBe('/account/apps/garden');
    expect(viewport.scrollTop).toBe(0);
    await act(async () => router.navigate('/account/explore?lang=zh&tab=characters&q=叶小满&worldQ=九楼&topicId=night&worldId=mars'));
    expect(viewport.scrollTop).toBe(0);
    scroll(310);
    await select('apps');
    expect(readStorefrontFilters(params())).toEqual({ carrier: 'hosted-web', after: 'cursor', q: '字幕 & C++' });
    expect(viewport.scrollTop).toBe(430);
    await select('explore');
    expect(Object.fromEntries(params())).toEqual({
      lang: 'zh', tab: 'characters', q: '叶小满', worldQ: '九楼', topicId: 'night', worldId: 'mars',
    });
    expect(viewport.scrollTop).toBe(310);
    await select('explore');
    expect(params().get('q')).toBe('叶小满');
    await act(async () => router.navigate('/account/explore?lang=zh&characterQ=叶小满&q=九楼'));
    expect(viewport.scrollTop).toBe(0);
    scroll(170);
    await act(async () => router.navigate('/account/explore?lang=zh&tab=characters&q=春雨&worldQ=九楼'));
    expect(viewport.scrollTop).toBe(0);
    await act(async () => router.navigate('/account/explore?lang=zh&characterQ=春雨&q=九楼'));
    expect(viewport.scrollTop).toBe(170);
    await select('home');
    await select('explore');
    expect(Object.fromEntries(params())).toEqual({ lang: 'zh', characterQ: '春雨', q: '九楼' });
  } finally {
    dispose();
  }
});

it('isolates fresh world visits from Back and returns focus to the cover and character links', async () => {
  const { host, router, dispose } = await mountFrame('/account/explore?lang=en');
  const viewport = () => host.querySelector<HTMLElement>('.home-stage-scroll-viewport')!;
  const visit = async (selector: string, top: number) => {
    const control = viewport().querySelector<HTMLElement>(selector)!;
    viewport().scrollTop = top;
    await act(async () => { control.focus(); control.click(); });
  };
  const back = async () => act(async () => { await router.navigate(-1); });
  try {
    await visit('button', 20);
    await visit('a', 620);
    await visit('a', 35);
    expect(router.state.location.pathname).toBe('/account/explore/worlds/garden');
    expect(viewport().scrollTop).toBe(0);
    await back();
    expect(document.activeElement?.textContent).toBe('World');
    await back();
    expect(viewport().scrollTop).toBe(620);
    expect(document.activeElement?.textContent).toBe('Lin');
    await back();
    expect(viewport().scrollTop).toBe(20);
    expect(document.activeElement?.textContent).toBe('Garden');
  } finally {
    dispose();
  }
});

it('restores the world viewport and the invoking control after the reader unmounts', async () => {
  const { host, router, dispose } = await mountFrame('/account/explore/worlds/garden?lang=en');
  const viewport = () => host.querySelector<HTMLElement>('.home-stage-scroll-viewport');
  const reader = () => host.querySelector<HTMLButtonElement>('[data-view-key="reader-story"]');
  try {
    viewport()!.scrollTop = 2350;
    reader()!.focus();
    await act(async () => router.navigate('?lang=en&view=reader'));
    expect(viewport()).toBeNull();
    await act(async () => router.navigate(-1));
    expect(viewport()?.scrollTop).toBe(2350);
    expect(document.activeElement).toBe(reader());
  } finally {
    dispose();
  }
});

it('keeps unsaved account edits until the user confirms departure through the logo', async () => {
  const { router, select, dispose } = await mountFrame('/account/profile?lang=en', 390, true);
  const choose = async (text: string) => {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain('Discard unsaved changes?');
    const button = Array.from(dialog!.querySelectorAll('button')).find(item => item.textContent === text);
    await act(async () => button!.click());
  };
  try {
    await select('home');
    expect(router.state.location.pathname).toBe('/account/profile');
    await choose('Keep editing');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(router.state.location.pathname).toBe('/account/profile');
    await select('home');
    await choose('Discard changes');
    expect(router.state.location.pathname).toBe('/account');
  } finally {
    dispose();
  }
});
