import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppDiscovery, AppDiscoveryFilters, type DiscoveryApp, type AppDiscoveryProps } from '../src/index.js';

const host = document.createElement('div');
let root: Root;
let reveal: (image: HTMLImageElement) => void;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>[],
      observer: Pick<IntersectionObserver, 'unobserve'>) => void) {
      reveal = image => callback([{ target: image, isIntersecting: true }], this);
    }
    observe() {}
    unobserve() {}
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function image(name: string) {
  return {
    alt: { en: name },
    default: { url: '/' + name + '.webp', media_type: 'image/webp' as const, width: 960, height: 540,
      variants: { w480: '/' + name + '-small.webp' } },
  };
}

function app(name: string): DiscoveryApp {
  return { id: name, name, icon: <img alt="" src={'/icon-' + name} />, cover: image(name),
    summary: 'Use ' + name, actionLabel: 'Open', onOpen: vi.fn(),
    samples: [image(name + '-first'), image(name + '-second')] };
}

function mount(props: Partial<AppDiscoveryProps>) {
  act(() => root.render(<AppDiscovery language="en" apps={[]} features={[]} shelves={[]} filtered={false}
    onClear={vi.fn()} {...props} />));
}

function press(label: string) {
  const button = [...host.querySelectorAll('button')].find(item =>
    item.getAttribute('aria-label') === label || item.textContent?.trim() === label);
  expect(button, label).toBeDefined();
  act(() => button!.click());
}

it('returns the original category value and an empty string for all categories', async ({ onTestFinished }) => {
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  onTestFinished(() => { HTMLElement.prototype.scrollIntoView = scroll; });
  const onChange = vi.fn();
  const options = [{ value: '', label: 'All categories' }, { value: 'creative-studio', label: 'Creative studio' }];
  const render = (value: string) => act(() => root.render(
    <AppDiscoveryFilters language="en" genre={{ value, options, onChange }}
      platform={{ value: 'all', options: [{ value: 'all', label: 'All' }], onChange: vi.fn() }} />,
  ));
  render('');
  const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="App category"]')!;
  async function choose(label: string) {
    await act(async () => { trigger.click(); });
    const list = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    const option = [...list.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(item => item.textContent === label);
    expect(option, label).toBeDefined();
    await act(async () => { option!.click(); });
  }
  expect(trigger.textContent).toBe('All categories');
  await choose('Creative studio');
  expect(onChange).toHaveBeenCalledWith('creative-studio');
  render('creative-studio');
  expect(trigger.textContent).toBe('Creative studio');
  await choose('All categories');
  expect(onChange).toHaveBeenLastCalledWith('');
});

it('uses the selected layout while loading without hiding real apps or announcing empty results', () => {
  const props = { loadingLabel: 'Loading apps', empty: <p>Empty catalog</p> };
  mount(props);
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Loading apps');
  expect(host.textContent).not.toContain('Empty catalog');
  expect(host.querySelector('.sf-discovery-grid [tabindex], .sf-discovery-grid button')).toBeNull();
  press('List view');
  mount({ ...props, filtered: true });
  expect(host.querySelector('.sf-discovery-list .sf-placeholder')).toBeTruthy();
  expect(host.textContent).not.toContain('No matching apps');
  mount({ ...props, apps: [app('A')] });
  expect(host.querySelector('.sf-discovery-list [data-app-id="A"]')).toBeTruthy();
  expect(host.textContent).not.toContain('Loading apps');
  mount({ empty: props.empty });
  expect(host.textContent).toBe('Empty catalog');
});

it('switches the full catalog layout in place and keeps the selection while filtering', () => {
  const apps = [app('A'), app('B')];
  mount({ apps });
  expect(host.querySelector('h3')?.textContent).toBe('All apps 2');
  press('List view');
  expect(host.querySelectorAll('.sf-discovery-list article')).toHaveLength(2);
  expect(host.textContent).not.toContain('Back to explore');
  mount({ apps: apps.slice(0, 1), filtered: true });
  expect(host.querySelectorAll('.sf-discovery-list article')).toHaveLength(1);
  press('Grid view');
  mount({ apps });
  expect(host.querySelectorAll('.sf-discovery-grid article')).toHaveLength(2);
});

it('keeps media selection separate from opening an app and only reports the visible feature', () => {
  const a = app('A'), b = app('B');
  const onFeatureChange = vi.fn();
  const props = { apps: [a, b], features: [a, b].map(item => ({ app: item, description: item.summary })),
    shelves: [{ id: 'pick', title: 'Picks', items: [a, b] }], onFeatureChange };
  mount(props);
  const src = () => host.querySelector('.sf-discovery-art > img')?.getAttribute('src');
  expect(src()).toBe('/A.webp');
  expect(host.querySelector('.sf-discovery-strip')?.textContent).toBe('BUse B');
  press('A-second');
  expect(src()).toBe('/A-second.webp');
  expect(a.onOpen).not.toHaveBeenCalled();
  const next = host.querySelector<HTMLButtonElement>('[aria-label="Next feature"]')!;
  act(() => next.focus());
  press('Next feature');
  expect(document.activeElement).toBe(next);
  expect(src()).toBe('/B.webp');
  act(() => next.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(src()).toBe('/A.webp');
  press('Previous feature');
  expect(src()).toBe('/B.webp');
  press('Open');
  expect(b.onOpen).toHaveBeenCalledTimes(1);
  press('View all · Picks');
  expect(host.querySelector('.sf-discovery-feature')).toBeNull();
  expect(host.querySelectorAll('.sf-discovery-results article')).toHaveLength(2);
  press('List view');
  expect(host.querySelector('img[src="/icon-A"]')).toBeTruthy();
  press('Back to explore');
  expect(src()).toBe('/B.webp');
  mount({ ...props, filtered: true, apps: [] });
  expect(host.textContent).toContain('No matching apps');
  expect(onFeatureChange.mock.calls.flat()).toEqual(['A', 'B', 'A', 'B', null, 'B', null]);
});

it('defers both cover sources, keeps retry distinct from launch, and does not cycle with reduced motion', () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const a = app('Alpha');
  mount({ apps: [a] });
  const cover = host.querySelector<HTMLImageElement>('.sf-discovery-cover > img')!;
  expect(cover.hasAttribute('src')).toBe(false);
  expect(cover.hasAttribute('srcset')).toBe(false);
  reveal(cover);
  expect(cover.getAttribute('srcset')).toContain('/Alpha-small.webp 480w');
  act(() => cover.dispatchEvent(new Event('error')));
  press('Reload image');
  const retry = host.querySelector<HTMLImageElement>('.sf-discovery-cover > img')!;
  reveal(retry);
  expect(retry.getAttribute('src')).toContain('retry=1');
  expect(a.onOpen).not.toHaveBeenCalled();
  const target = host.querySelector<HTMLButtonElement>('.sf-discovery-open')!;
  act(() => target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
  act(() => vi.advanceTimersByTime(6500));
  expect(host.querySelector('.sf-discovery-sample img')?.getAttribute('src')).toBe('/Alpha-first-small.webp');
  act(() => target.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
  expect(host.querySelector('.sf-discovery-sample')).toBeNull();
  press('Alpha · Open');
  expect(a.onOpen).toHaveBeenCalledTimes(1);
});
