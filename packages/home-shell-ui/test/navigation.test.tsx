import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HomeShellFrame, type HomeShellNavItem } from '../src/shell-frame.js';
import { assertHomeNavigation } from './navigation-cases.js';

it('moves one set of controls across the compact breakpoint without remounting an active task', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const changes = new EventTarget();
  let width = 1440;
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: width <= Number(/max-width:\s*(\d+)px/.exec(media)?.[1]),
    addEventListener: changes.addEventListener.bind(changes),
    removeEventListener: changes.removeEventListener.bind(changes),
  }));
  const select = vi.fn();
  function item(label: string): HomeShellNavItem {
    return {
      label,
      render: props => <button type="button" {...props} onClick={() => select(label)} />,
    };
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <HomeShellFrame
        navLabel="Nimi Home"
        logoSrc="/logo.svg"
        navigation={{
          apps: { ...item('Apps'), active: true },
          home: item('Home'),
          connections: item('Connections & access'),
          explore: item('Explore'),
          contacts: { ...item('Contacts'), icon: 'C', badge: 'Unread chats' },
        }}
        utilities={<button type="button">Account</button>}
      >
        <input aria-label="App name" />
      </HomeShellFrame>,
    ));
    const input = host.querySelector('input')!;
    input.value = 'Garden';
    input.focus();
    for (width of [1440, 390, 768]) {
      await act(async () => { changes.dispatchEvent(new Event('change')); });
      const nav = assertHomeNavigation(host, width < 768 ? 'mobile-tabs' : 'desktop-rail', 'en', 'apps');
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('Garden');
      expect(nav.querySelectorAll('[data-home-destination="contacts"]')).toHaveLength(1);
      expect(nav.querySelector('[data-home-destination="contacts"]')?.getAttribute('aria-label')).toContain('Unread chats');
      expect(nav.textContent).toContain('Account');
      await act(async () => nav.querySelector<HTMLButtonElement>('[data-home-destination="home"]')!.click());
    }
    expect(select.mock.calls).toEqual([['Home'], ['Home'], ['Home']]);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
