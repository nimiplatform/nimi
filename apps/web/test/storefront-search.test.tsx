import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { PublicStorefrontPage } from '../src/pages/storefront/public-storefront-page.js';

it('keeps consecutive keystrokes in sync with the catalog URL before the next paint', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const router = createMemoryRouter([{
    path: '/apps',
    element: <PublicStorefrontPage locale="en" onLocaleChange={() => {}} initialHome={{
      schema_version: 2, revision: 'a'.repeat(64), taxonomy: { genres: [], tags: [] },
      hero_spotlight: [], shelves: [],
    }} />,
  }], { initialEntries: ['/apps?lang=en&os=windows&after=cursor'] });
  try {
    await act(async () => root.render(<RouterProvider router={router} />));
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      for (const char of 'Atlas') {
        setValue.call(input, input.value + char);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    expect(input.value).toBe('Atlas');
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
      lang: 'en', os: 'windows', q: 'Atlas',
    });
    expect(router.state.historyAction).toBe('REPLACE');
  } finally {
    act(() => root.unmount());
    router.dispose();
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
