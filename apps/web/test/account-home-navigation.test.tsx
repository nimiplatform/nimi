import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { AccountFrame } from '../src/auth/account-center-layout.js';
import { initializeWebAccountI18n } from '../src/auth/i18n.js';
import { readStorefrontFilters } from '../src/shared/catalog-query.js';

it.each([
  ['zh', '  字幕 & C++  ', '字幕 & C++'],
  ['en', '   ', undefined],
] as const)('submitting a Home search opens the localized catalog with the original query (%s)', async (lang, query, expected) => {
  await initializeWebAccountI18n();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const router = createMemoryRouter([
    {
      path: '/account',
      element: (
        <AccountFrame user={{ displayName: 'Reader' }} working={false} onSignOut={() => {}}
          hostStatus={{ displayName: null, state: 'online' }}>
          <div />
        </AccountFrame>
      ),
    },
    { path: '/account/apps', element: <div /> },
  ], { initialEntries: [`/account?lang=${lang}`] });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<RouterProvider router={router} />));
    const pc = host.querySelector('[data-testid="home-shell-pc-status"]');
    expect(pc?.textContent).toContain(lang === 'zh' ? '我的主电脑' : 'My PC');
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = query;
    await act(async () => search.form!.querySelector('button')!.click());
    expect(router.state.location.pathname).toBe('/account/apps');
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get('lang')).toBe(lang);
    expect(readStorefrontFilters(params).q).toBe(expected);
  } finally {
    act(() => root.unmount());
    router.dispose();
    host.remove();
    vi.unstubAllGlobals();
  }
});
