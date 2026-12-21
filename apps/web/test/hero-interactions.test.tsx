// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { HeroDemoView } from '../src/landing/components/hero-demo.js';
import { HeroDemoSessionProvider } from '../src/landing/components/hero-demo-session.js';
import { StoryHome } from '../src/landing/components/story/story-home.js';
import { StoryPage } from '../src/landing/components/story/story-page.js';
import { StoryWorlds } from '../src/landing/components/story/story-worlds.js';
import { resolveLandingLinks } from '../src/landing/config/landing-links.js';
import { getStoryCopy } from '../src/landing/content/story-copy.js';
import { createCoreHeroDemo } from '../src/landing/content/core-hero-demo.js';

// Record when each module is evaluated, keeping the real components and session.
const loaded = vi.hoisted(() => [] as string[]);
vi.mock(import('../src/landing/components/demo-chat.js'), async original => {
  loaded.push('chat');
  return original();
});
vi.mock(import('../src/landing/components/demo-chat-agent-center.js'), async original => {
  loaded.push('center');
  return original();
});

it('loads chat and Agent Center separately while preserving focus and Home history', { timeout: 20_000 }, async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const demo = createCoreHeroDemo('en');
  const click = (selector: string) => {
    const button = host.querySelector<HTMLButtonElement>(selector);
    expect(button, selector).toBeTruthy();
    act(() => button!.click());
  };
  try {
    act(() => root.render(<HeroDemoSessionProvider demo={demo}><HeroDemoView /></HeroDemoSessionProvider>));
    await act(() => vi.dynamicImportSettled());
    const input = host.querySelector<HTMLTextAreaElement>('.demo-home-composer textarea')!;
    expect(input).toBeTruthy();
    expect(loaded).toEqual([]);

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Hello from Home');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    click('.demo-home-composer button[type="submit"]');
    expect(host.querySelector('.demo-window-content[aria-busy="true"]')?.contains(input)).toBe(true);
    await act(() => vi.dynamicImportSettled());
    expect(loaded).toEqual(['chat']);
    expect(host.querySelector('.demo-window-content[aria-busy]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('.demo-chat-root textarea'));
    expect(host.textContent).toContain('Hello from Home');

    click('button[aria-label="Agent Center"]');
    await act(() => vi.dynamicImportSettled());
    expect(loaded).toEqual(['chat', 'center']);
    expect(host.querySelector('.demo-chat-agent-center[aria-label="Agent Center"]')).toBeTruthy();
    click('#agent-center-tab-advanced');
    expect(host.querySelector('#agent-center-panel-advanced')?.textContent).toContain('3 transcript, 1 memory');

    click(`.hero-demo-titlebar button[aria-label="${demo.home.back}"]`);
    expect(host.querySelector('.demo-home-composer textarea')).toBeTruthy();
    click('.hero-demo-titlebar button[aria-label="Forward"]');
    expect(host.querySelector('[data-demo-chat-mode="agent"]')).toBeTruthy();
    expect(host.textContent).toContain('Hello from Home');
    expect(host.querySelector('.demo-chat-agent-center')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('keeps discovery controls accessible when an already loaded Home moves into its dialog again', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const demo = createCoreHeroDemo('en');
  const copy = getStoryCopy('en');
  async function render(expanded: boolean) {
    act(() => root.render(
      <HeroDemoSessionProvider demo={demo} initialSurface="apps">
        <StoryHome t={key => copy[key]} layout="hero" expanded={expanded} onExpanded={() => {}} />
      </HeroDemoSessionProvider>,
    ));
    await act(() => vi.dynamicImportSettled());
  }
  try {
    await render(false);
    await render(true);
    const panel = document.querySelector('[data-testid="story-home-dialog"]')!;
    const next = panel.querySelector<HTMLButtonElement>('button[aria-label="Next feature"]')!;
    expect(next.closest('[aria-hidden="true"]')).toBeNull();
    expect(panel.querySelector('input[type="search"]')!.closest('[aria-hidden="true"]')).toBeNull();
    act(() => next.click());
    expect(panel.querySelector('.sf-discovery-feature h2')?.textContent).toBe('Storybook');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('offers a Zhiyu handoff only for the active companion in expanded Home', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const demo = createCoreHeroDemo('en');
  const home = '[data-testid="story-home-dialog"]';
  const handoff = () => document.querySelector(`${home} .story-modal-handoff-btn`);
  const click = async (selector: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector);
    expect(button, selector).toBeTruthy();
    act(() => button!.click());
    await act(() => vi.dynamicImportSettled());
  };
  try {
    act(() => root.render(
      <MemoryRouter>
        <HeroDemoSessionProvider demo={demo}>
          <StoryPage locale="en" links={resolveLandingLinks()} onLocale={() => {}} />
        </HeroDemoSessionProvider>
      </MemoryRouter>,
    ));
    await act(() => vi.dynamicImportSettled());
    await click('#home-demo .story-runtime-pills button');
    await click(`${home} .demo-rail-button[data-section="chat"]`);
    expect(document.querySelector(`${home} [data-demo-chat-mode="ai"]`)).toBeTruthy();
    expect(handoff()).toBeNull();
    await click(`${home} button[aria-label="Conversation history"]`);
    await click(`${home} .demo-chat-history-row:last-child`);
    expect(document.querySelector(`${home} .demo-chat-history-row:last-child[aria-pressed="true"]`)).toBeTruthy();
    expect(handoff()).toBeNull();
    await click(`${home} button[aria-label="Switch to friends"]`);
    await click(`${home} .demo-chat-peer`);
    expect(document.querySelector(`${home} [data-demo-chat-mode="human"] textarea`)).toBeTruthy();
    expect(handoff()).toBeNull();

    await click(`${home} button[aria-label="Switch to AI companions"]`);
    const partner = demo.chat.agents[1]!;
    await click(`${home} .demo-chat-peer[aria-label="${partner.name}"]`);
    await click(`${home} .story-modal-handoff-btn`);
    const preview = '[data-testid="demo-app-preview"]';
    expect(document.querySelector(`${preview} [data-zhiyu-local-agent-candidate-active="true"]`)
      ?.getAttribute('data-zhiyu-agent-handle')).toBe(partner.id);
    await click(`${preview} .story-modal-handoff-btn`);
    expect(document.querySelector(`${home} .demo-chat-peer[aria-pressed="true"]`)?.getAttribute('aria-label')).toBe(partner.name);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('includes saved companion worlds outside the public gallery without enlarging its default catalog', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const demo = createCoreHeroDemo('zh');
  const click = async (selector: string, text?: string) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>(selector)]
      .find(item => !text || item.textContent.includes(text));
    expect(button, text ?? selector).toBeTruthy();
    act(() => button!.click());
    await act(() => vi.dynamicImportSettled());
  };
  try {
    act(() => root.render(<HeroDemoSessionProvider demo={demo}><HeroDemoView /></HeroDemoSessionProvider>));
    await click('.demo-home-target');
    await click('.demo-home-manage');
    await click('.demo-explore-partner-directory-row', '禾罐');
    await click('.demo-explore-world-link', '瓷炭院');
    await click('.demo-explore-bookmark');
    await click('.demo-explore-detail-scroll > button');
    expect(host.querySelector('.demo-world-atlas-count')?.textContent).toBe('36 个世界');
    expect(host.querySelector('.demo-world-atlas')?.textContent).not.toContain('瓷炭院');
    await click('.demo-world-atlas-filters button', '我的收藏');
    await click('.demo-world-album-link', '瓷炭院');
    expect(host.querySelector('.demo-explore-bookmark')?.getAttribute('aria-pressed')).toBe('true');
    await click('.demo-explore-bookmark');
    await click('.demo-explore-detail-scroll > button');
    expect(host.querySelector('.demo-empty')?.textContent).toBe('没有符合条件的世界');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('changes the world cover, introduction, voice choices and detail destination together', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const copy = getStoryCopy('zh');
  const open = vi.fn();
  try {
    act(() => root.render(<StoryWorlds locale="zh" t={key => copy[key]} onOpenWorld={open} />));
    act(() => host.querySelector<HTMLButtonElement>('.story-app-showcase-arrow--next')!.click());
    expect(host.querySelector('.story-world-print.is-front img')?.getAttribute('src')).toContain('changan-demon-ward-cover.webp');
    expect(host.querySelector('.story-world-intro')?.textContent).toContain('暮鼓一响鬼市开');
    expect(Array.from(host.querySelectorAll('.story-world-preview-people strong'), el => el.textContent))
      .toEqual(['展朱砂', '辛小鹞']);
    act(() => host.querySelector<HTMLButtonElement>('.story-world-caption .story-button')!.click());
    expect(open).toHaveBeenCalledWith('changan-demon-ward');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('keeps companion filters on return and opens the character picked at random', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const demo = createCoreHeroDemo('zh');
  const click = (label: string) => {
    const button = Array.from(host.querySelectorAll('button')).find(item =>
      (item.getAttribute('aria-label') ?? item.textContent.trim()) === label);
    expect(button, label).toBeTruthy();
    act(() => button!.click());
  };
  const posters = () => Array.from(host.querySelectorAll('.demo-discovery-caption strong'), item => item.textContent);
  try {
    act(() => root.render(
      <HeroDemoSessionProvider demo={demo} initialSurface="explore" initialTarget="characters">
        <HeroDemoView expanded />
      </HeroDemoSessionProvider>,
    ));
    await act(() => vi.dynamicImportSettled());
    expect(posters().slice(0, 4)).toEqual(['叶小满', '闻溪', '甄明珠', '托马索·巴罗维耶']);
    click('心动邂逅');
    expect(posters()).toEqual(['叶小满', '萧拾舟']);
    click('认识萧拾舟');
    expect(host.querySelector('h1')?.textContent).toBe('萧拾舟');
    act(() => host.querySelector<HTMLButtonElement>('.demo-explore-detail-scroll > button')!.click());
    expect(posters()).toEqual(['叶小满', '萧拾舟']);
    click('重置筛选');
    const all = posters();
    click('随机邂逅一位');
    const first = host.querySelector('.is-picked strong')?.textContent;
    expect(all).toContain(first);
    click('换一位');
    const next = host.querySelector('.is-picked strong')?.textContent;
    expect(all).toContain(next);
    expect(next).not.toBe(first);
    click('认识 TA');
    expect(host.querySelector('h1')?.textContent).toBe(next);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
