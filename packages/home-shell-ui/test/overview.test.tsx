import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from '@nimiplatform/kit/ui';
import { expect, it, vi } from 'vitest';
import { HomeApplicationDock, HomeDestinationSearch, HomeOverview, HomeStatusStrip } from '../src/overview.js';

it('preserves the active task across Quick Jump and keeps dock management separate from launching', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const launch = vi.fn();
  const details = vi.fn();
  const connections = vi.fn();
  const key = (target: EventTarget, value: string, options?: KeyboardEventInit) =>
    act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, ...options })); });
  try {
    await act(async () => root.render(
      <TooltipProvider>
        <HomeOverview date="Sunday" greeting="Good morning"
          jump={{
            shortcut: 'Ctrl+K',
            labels: { title: 'Jump', description: 'Choose a destination', placeholder: 'Search', clear: 'Clear', empty: 'Empty',
              groups: { apps: 'Apps', pages: 'Pages', partners: 'Partners', capabilities: 'Capabilities' } },
            items: [
              { id: 'garden', group: 'apps', label: 'Garden', keywords: 'garden', icon: null, onSelect: details },
              { id: 'remote', group: 'pages', label: 'Connections', keywords: 'pc', icon: null, onSelect: connections },
            ],
          }}
          task={<HomeDestinationSearch label="Search" scopes={[
            { id: 'apps', label: 'Apps', prompt: 'Find an App', icon: null, maxLength: 50, search: vi.fn() },
            { id: 'worlds', label: 'Worlds', prompt: 'Find a world', icon: null, maxLength: 50, search: vi.fn() },
          ]} />}
          dock={<HomeApplicationDock title="Apps" manageLabel="Details" allLabel="All" onOpenAll={vi.fn()}
            items={[{ id: 'garden', name: 'Garden', label: 'Open Garden', artwork: null, manage: details,
              action: { onActivate: launch } }]} />}
          status={<HomeStatusStrip label="Device" items={[{ id: 'pc', label: 'My PC', onSelect: connections }]} />}
        />
      </TooltipProvider>,
    ));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-pressed="false"]')!.click());
    await key(window, 'k', { ctrlKey: true, isComposing: true });
    expect(document.querySelector('[role="combobox"]')).toBeNull();
    await key(window, 'k', { ctrlKey: true });
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    await key(input, 'ArrowDown', { isComposing: true });
    await key(input, 'Enter', { isComposing: true });
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)?.textContent).toBe('Garden');
    expect(details).not.toHaveBeenCalled();
    expect(connections).not.toHaveBeenCalled();
    await key(input, 'ArrowDown');
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)?.textContent).toBe('Connections');
    await key(input, 'Enter');
    expect(connections).toHaveBeenCalledTimes(1);
    expect(host.querySelector('input[type="search"]')?.getAttribute('aria-label')).toBe('Find a world');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Garden · Details"]')!.click());
    expect(details).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Open Garden"]')!.click());
    expect(launch).toHaveBeenCalledTimes(1);
    await act(async () => host.querySelector<HTMLButtonElement>('footer button')!.click());
    expect(connections).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    vi.unstubAllGlobals();
  }
});
