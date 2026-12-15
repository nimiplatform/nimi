// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DemoAppPreview } from '../src/landing/components/demo-app-preview.js';
import { createCoreHeroDemo } from '../src/landing/content/core-hero-demo.js';
import { withDiscoveryPartners } from '../src/landing/content/local-agent-demo-data.js';
import type { PreviewScreen } from '../src/landing/content/demo-navigation.js';

const loaded = vi.hoisted(() => new Set<string>());
vi.mock(import('../src/landing/content/app-preview-copy/parentos.en.js'), async original => {
  loaded.add('parentos.en');
  return original();
});
vi.mock(import('../src/landing/content/app-preview-copy/parentos.zh.js'), async original => {
  loaded.add('parentos.zh');
  return original();
});
vi.mock(import('../src/landing/content/app-preview-copy/shijing.en.js'), async original => {
  loaded.add('shijing.en');
  return original();
});
vi.mock(import('../src/landing/content/app-preview-copy/storybook.zh.js'), () => {
  throw new Error('Unavailable translation chunk');
});

const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function open(appId: string, locale: 'zh' | 'en', screen: PreviewScreen = 'home') {
  const demo = createCoreHeroDemo(locale);
  act(() => root.render(
    <DemoAppPreview inline chromeless guiding opened={{ appId, screen }}
      apps={demo.apps} preview={demo.appPreview} onClose={() => {}} />,
  ));
}

it('opens only the requested dictionary, keeps the guided route, and switches locale', async () => {
  expect(loaded.size).toBe(0);
  open('nimi.parentos', 'en', 'journal');
  expect(host.querySelector('[aria-busy="true"]')).toBeTruthy();
  await act(() => vi.dynamicImportSettled());
  expect(loaded).toEqual(new Set(['parentos.en']));
  expect(host.querySelector('[data-parentos-route="journal"] nav [aria-label="Journal"]')).toBeTruthy();

  open('nimi.parentos', 'en');
  expect(host.querySelector('[data-parentos-route="timeline"]')).toBeTruthy();
  open('nimi.parentos', 'zh');
  expect(host.querySelector('[data-parentos-route]')).toBeNull();
  await act(() => vi.dynamicImportSettled());
  expect(loaded).toEqual(new Set(['parentos.en', 'parentos.zh']));
  expect(host.querySelector('[lang="zh-CN"] nav [aria-label="成长随记"]')).toBeTruthy();
});

it('shows an unavailable preview when its copy fails, then opens a different app', async () => {
  open('nimi.storybook', 'zh');
  await act(() => vi.dynamicImportSettled());
  expect(host.textContent).toContain(createCoreHeroDemo('zh').apps.previewUnavailableTitle);
  open('io.github.nimiplatform.next-ai-draw-io', 'zh');
  await act(() => vi.dynamicImportSettled());
  expect(host.querySelector('[data-demo-remaining-app="io.github.nimiplatform.next-ai-draw-io"]')).toBeTruthy();
});

it('keeps the current research question when the companion list changes elsewhere in Home', async () => {
  const demo = createCoreHeroDemo('en');
  const render = async (preview: typeof demo.appPreview) => {
    act(() => root.render(
      <DemoAppPreview inline chromeless guiding={false} opened={{ appId: 'nimiplatform.vane', screen: 'home' }}
        apps={demo.apps} preview={preview} onClose={() => {}} />,
    ));
    await act(() => vi.dynamicImportSettled());
  };
  await render(demo.appPreview);
  const question = host.querySelector('textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(question, 'My research question');
    question.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await render(withDiscoveryPartners(demo).appPreview);
  expect(host.querySelector('textarea')?.value).toBe('My research question');
});
