import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { storefrontFiltersSchema } from '../src/core.js';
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

it('returns the directory category and clears it without altering other filters', async ({ onTestFinished }) => {
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  onTestFinished(() => { HTMLElement.prototype.scrollIntoView = scroll; });
  const onChange = vi.fn();
  const taxonomy = { genres: [{ id: 'creative-studio', slug: 'creative-studio', label: { en: 'Creative studio' },
    description: {}, icon_token: 'pencil', display_order: 1 }], tags: [] };
  const render = (value: string) => act(() => root.render(
    <AppDiscoveryFilters language="en" taxonomy={taxonomy}
      filters={{ genre: value, after: 'cursor', q: 'design' }} onFilters={onChange} />,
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
  expect(trigger.textContent).toBe('All genres');
  await choose('Creative studio');
  expect(onChange).toHaveBeenCalledWith({ genre: 'creative-studio', q: 'design' });
  render('creative-studio');
  expect(trigger.textContent).toBe('Creative studio');
  await choose('All genres');
  expect(onChange).toHaveBeenLastCalledWith({ genre: undefined, q: 'design' });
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

it('keeps native detail links separate from an explicit launch in the feature, grid, shelf and list', () => {
  const launch = vi.fn((event: React.MouseEvent<HTMLAnchorElement>) => event.preventDefault());
  const item = { ...app('Garden'), detailHref: '/apps/garden', quickOpen: {
    href: 'https://garden.nimi.xyz/', label: 'Launch', onClick: launch,
  } };
  const shelfItem = { ...app('Paper'), detailHref: '/apps/paper' };
  mount({ apps: [item], features: [{ app: item, description: 'Visit the garden' }],
    shelves: [{ id: 'today', title: 'Today', items: [item, shelfItem] }] });
  const shelfLink = host.querySelector<HTMLAnchorElement>('.sf-discovery-strip .sf-discovery-open')!;
  expect(shelfLink.getAttribute('href')).toBe('/apps/paper');
  act(() => shelfLink.click());
  expect(shelfItem.onOpen).toHaveBeenCalledTimes(1);
  const detail = () => host.querySelector<HTMLAnchorElement>('.sf-discovery-results a.sf-discovery-open')!;
  const anchors = [...host.querySelectorAll<HTMLAnchorElement>('[href="/apps/garden"]')];
  expect(anchors).toHaveLength(3);
  for (const anchor of anchors) {
    let prevented = true;
    const intercept = (event: MouseEvent) => { prevented = event.defaultPrevented; event.preventDefault(); };
    document.addEventListener('click', intercept, { once: true });
    act(() => { anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); });
    expect(prevented).toBe(false);
  }
  expect(item.onOpen).not.toHaveBeenCalled();
  act(() => detail().click());
  expect(item.onOpen).toHaveBeenCalledTimes(1);
  expect(launch).not.toHaveBeenCalled();
  press('List view');
  const button = host.querySelector<HTMLAnchorElement>('.sf-discovery-list a.sf-discovery-launch')!;
  expect(button.target).toBe('_blank');
  expect(button.href).toBe('https://garden.nimi.xyz/');
  act(() => button.click());
  expect(launch).toHaveBeenCalledTimes(1);
  expect(item.onOpen).toHaveBeenCalledTimes(1);
  mount({ apps: [{ ...item, quickOpen: undefined, status: 'Check availability' }] });
  expect(host.querySelector('.sf-discovery-launch')).toBeNull();
  expect(detail().getAttribute('href')).toBe('/apps/garden');
});

it('bounds a pasted search without splitting surrogate pairs or carrying the previous cursor', () => {
  const onFilters = vi.fn();
  act(() => root.render(<AppDiscoveryFilters language="zh" filters={{ genre: 'creation', after: 'cursor' }}
    search advanced onFilters={onFilters} />));
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(search.maxLength).toBe(160);
  const query = '图'.repeat(search.maxLength);
  const enter = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  enter(query);
  expect(onFilters).toHaveBeenCalledWith({ genre: 'creation', q: query });
  expect(storefrontFiltersSchema.safeParse(onFilters.mock.calls[0]![0]).success).toBe(true);
  expect(storefrontFiltersSchema.safeParse({ q: query + '画' }).success).toBe(false);
  enter(query + '画');
  expect(onFilters).toHaveBeenLastCalledWith({ genre: 'creation', q: query });
  const prefix = query.slice(1);
  enter(prefix + '🔎');
  expect(onFilters).toHaveBeenLastCalledWith({ genre: 'creation', q: prefix });
});

it('merges typing with a platform change before the host has committed its new filters', () => {
  const onFilters = vi.fn();
  function render(filters: { after?: string; genre?: string }) {
    act(() => root.render(<AppDiscoveryFilters language="zh" filters={filters} search onFilters={onFilters} />));
  }
  render({ after: 'cursor', genre: 'lifestyle' });
  press('网页可用');
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  type('Actual');
  expect(onFilters).toHaveBeenLastCalledWith({ genre: 'lifestyle', carrier: 'hosted-web', q: 'Actual' });
  render({});
  type('Garden');
  expect(onFilters).toHaveBeenLastCalledWith({ q: 'Garden' });
});
