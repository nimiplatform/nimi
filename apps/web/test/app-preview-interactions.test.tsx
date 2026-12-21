// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DemoHomeComposer } from '../src/landing/components/demo-home-composer.js';
import { DemoAppsSurface } from '../src/landing/components/demo-apps.js';
import { HeroDemoView } from '../src/landing/components/hero-demo.js';
import { HeroDemoSessionProvider } from '../src/landing/components/hero-demo-session.js';
import { createCoreHeroDemo } from '../src/landing/content/core-hero-demo.js';
import { AppPreviewLocaleProvider } from '../src/landing/i18n/app-preview-locale.js';
import { createPreviewTranslate } from '../src/landing/i18n/preview-messages.js';
import { appPreviewMessagesEn } from '../src/landing/content/app-preview-messages.en.js';
import { createRemainingAppPreviewContent } from '../src/landing/content/landing-content.remaining-apps.js';
import {
  createJevSearchPreviewContent,
  createJevUltrafastPreviewContent,
  createMoneyPrinterPreviewContent,
  createOpenwhisprPreviewContent,
  createVideoLingoPreviewContent,
  createVoiceStudioPreviewContent,
} from '../src/landing/content/landing-content.third-party.js';
import { DemoJevSearchPreview } from '../src/landing/components/demo-jev-search-preview.js';
import { DemoJevUltrafastPreview } from '../src/landing/components/demo-jev-ultrafast-preview.js';
import { DemoMoneyPrinterPreview } from '../src/landing/components/demo-moneyprinter-preview.js';
import { DemoOpenwhisprPreview } from '../src/landing/components/demo-openwhispr-preview.js';
import { DemoVideoLingoPreview } from '../src/landing/components/demo-videolingo-preview.js';
import { DemoVoiceStudioPreview } from '../src/landing/components/demo-voicestudio-preview.js';
import { DemoDeepTutorPreview } from '../src/landing/components/demo-deeptutor-preview.js';
import { DemoOpenMontagePreview } from '../src/landing/components/demo-openmontage-preview.js';
import { DemoSillyTavernPreview } from '../src/landing/components/demo-sillytavern-preview.js';
import { DemoVanePreview } from '../src/landing/components/demo-vane-preview.js';
import { DemoDrawioPreview } from '../src/landing/components/demo-drawio-preview.js';
import { DemoOpenNotebookPreview } from '../src/landing/components/demo-open-notebook-preview.js';
import { DemoShijingPreview } from '../src/landing/components/demo-shijing-preview.js';
import { createShijingPreviewContent } from '../src/landing/content/landing-content.shijing.js';
import { loadWorkspacePreview } from '../src/landing/components/workspace-previews/index.js';
import { DemoPresentonPreview } from '../src/landing/components/demo-presenton-preview.js';

const t = createPreviewTranslate(appPreviewMessagesEn);
const apps = createRemainingAppPreviewContent(t);
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn());
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  const requests = fetch;
  vi.unstubAllGlobals();
  expect(requests).not.toHaveBeenCalled();
});

function mount(child: ReactNode) {
  act(() => root.render(
    <AppPreviewLocaleProvider locale="en" messages={appPreviewMessagesEn}>
      {child}
    </AppPreviewLocaleProvider>,
  ));
}

function click(label: string) {
  const button = [...host.querySelectorAll('button')].find((node) =>
    node.getAttribute('aria-label') === label || node.textContent?.trim() === label,
  );
  expect(button, label).toBeDefined();
  act(() => button!.click());
}

it('opens a demo from the entire card and keeps the localized detail gallery separate', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.useFakeTimers();
  const launch = vi.fn();
  const render = (locale: 'en' | 'zh', initialAppId?: string) => {
    const demo = createCoreHeroDemo(locale);
    act(() => root.render(<DemoAppsSurface key={initialAppId} initialAppId={initialAppId}
      apps={demo.apps} preview={demo.appPreview} onLaunch={launch} />));
  };
  const source = (selector: string) => host.querySelector(selector)?.getAttribute('src');
  try {
    render('zh');
    expect(host.querySelectorAll('.sf-discovery-thumbs img')).toHaveLength(3);
    const card = host.querySelector('[data-app-id="nimi.parentos"]')!;
    const button = card.querySelector<HTMLButtonElement>('.sf-discovery-open')!;
    expect(card.querySelector('img')?.dataset.src).toMatch(/nimi\.parentos\/cover\.webp$/);
    expect(host.querySelector('.sf-discovery-sample')).toBeNull();
    act(() => button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    act(() => vi.advanceTimersByTime(500));
    expect(source('.sf-discovery-sample img')).toMatch(/show-paper-boat\.zh\.webp$/);
    act(() => vi.advanceTimersByTime(3000));
    expect(source('.sf-discovery-sample img')).toMatch(/show-two-marks\.zh\.webp$/);
    act(() => vi.advanceTimersByTime(3000));
    expect(source('.sf-discovery-sample img')).toMatch(/show-paper-bridge\.zh\.webp$/);
    act(() => vi.advanceTimersByTime(3000));
    expect(source('.sf-discovery-sample img')).toMatch(/show-paper-boat\.zh\.webp$/);
    act(() => button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
    expect(host.querySelector('.sf-discovery-sample')).toBeNull();
    act(() => button.click());
    expect(launch).toHaveBeenCalledWith('nimi.parentos', 'discovery');

    render('zh', 'nimi.parentos');
    expect(host.querySelector('header h3')?.textContent).toBe('ParentOS 成长底稿');
    expect(host.querySelector('header [role="tablist"]')).toBeNull();
    const action = host.querySelector('header [data-tour-anchor="launch"]');
    expect(action?.textContent).toContain('打开预览');
    const overview = host.querySelector<HTMLElement>('.demo-app-intro')!;
    expect(host.querySelector('[role="tab"][aria-controls="' + overview.id + '"]')?.textContent).toContain('概览');
    expect(source('.sf-promo img')).toMatch(/nimi\.parentos\/hero\.webp$/);
    expect(host.querySelector<HTMLImageElement>('.sf-promo img')?.style.objectFit).toBe('contain');
    expect(source('.sf-stage img')).toMatch(/show-paper-boat\.zh\.webp$/);
    click('下一张');
    expect(host.querySelector('.sf-summary .sf-caption')?.textContent).toContain('两道铅笔印');
    expect(host.querySelector('.sf-experience .sf-caption')).toBeNull();
    expect(host.querySelector('.sf-stage [aria-label="下一张"]')).toBeTruthy();
    click('Nimi Access');
    expect(overview.hidden).toBe(true);
    expect(host.querySelector('.sf-stage')).toBeNull();
    expect(host.querySelector('.demo-app-access')).toBeTruthy();
    click('AI 模型');
    expect(overview.hidden).toBe(true);
    expect(host.querySelector('.demo-app-access')).toBeNull();
    expect(host.querySelector('header [data-tour-anchor="launch"]')).toBe(action);
    click('概览');
    expect(overview.hidden).toBe(false);
    expect(source('.sf-stage img')).toMatch(/show-two-marks\.zh\.webp$/);
    expect(source('.sf-promo img')).toMatch(/nimi\.parentos\/hero\.webp$/);
    render('en', 'nimi.parentos');
    expect(source('.sf-stage img')).toMatch(/show-two-marks\.webp$/);
    expect(host.textContent).toContain('Two pencil marks');
    expect(launch).toHaveBeenCalledTimes(1);
    click('Open preview');
    expect(launch).toHaveBeenNthCalledWith(2, 'nimi.parentos');
    click('Back to Explore apps');
    expect(host.textContent).toContain('Stories & worlds');
    render('en', 'nimi.harness');
    expect(source('.sf-promo img')).toMatch(/nimi\.harness\/cover\.webp$/);
    expect(source('.sf-experience img')).toMatch(/app-previews\/en\/nimi\.harness\.webp$/);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the info menu inside Home, loads highlights and returns to a filterable catalog', async ({ onTestFinished }) => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const demo = createCoreHeroDemo('zh');
  const launch = vi.fn();
  act(() => root.render(<DemoAppsSurface apps={demo.apps} preview={demo.appPreview} onLaunch={launch}
    initialAppId="io.github.nimiplatform.open-design" />));
  click('更多信息');
  expect(host.querySelector('[data-demo-nested-dialog] a')?.getAttribute('href')).toBe('/demo/third-party-NOTICES.txt');
  click('更多信息');
  const about = host.querySelector<HTMLDetailsElement>('.demo-app-intro details')!;
  expect(about.textContent).not.toContain('带走设计文件');
  await act(async () => {
    about.open = true;
    about.dispatchEvent(new Event('toggle'));
  });
  await act(() => vi.dynamicImportSettled());
  expect(about.textContent).toContain('带走设计文件');
  click('返回探索应用');
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  onTestFinished(() => { HTMLElement.prototype.scrollIntoView = scroll; });
  click('应用分类');
  const categories = document.querySelector('[role="listbox"]')!;
  expect(categories.getAttribute('data-nimi-select-layer')).toBe('dialog');
  const creative = [...categories.querySelectorAll<HTMLElement>('[role="option"]')]
    .find(option => option.textContent === '创作与设计');
  expect(creative).toBeDefined();
  await act(async () => { creative!.click(); });
  expect(host.querySelector('[data-app-id="io.github.nimiplatform.open-design"]')).toBeTruthy();
  expect(host.querySelector('[data-app-id="nimi.parentos"]')).toBeNull();
  expect(host.querySelector('[data-app-id="langcore-live2d-studio"]')?.textContent).toContain('独立项目演示');
  click('Web');
  expect(host.querySelector('[data-app-id="langcore-live2d-studio"]')).toBeNull();
  expect(host.querySelector('[data-app-id="io.github.nimiplatform.next-ai-draw-io"]')).toBeTruthy();
  expect(host.querySelector('.sf-discovery-feature')).toBeNull();
  expect(launch).not.toHaveBeenCalled();
});

function choose(selector: string, value: string) {
  const select = host.querySelector<HTMLSelectElement>(selector)!;
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function searchApps(value: string) {
  const search = host.querySelector<HTMLInputElement>('.sf-discovery-search input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return search;
}

it('limits English task search to the current topic, resets the catalog and supports keyboard launch', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const demo = createCoreHeroDemo('en');
  const launch = vi.fn();
  act(() => root.render(<DemoAppsSurface apps={demo.apps} preview={demo.appPreview} onLaunch={launch} />));
  expect(host.querySelector('.demo-apps-overview')?.textContent).not.toMatch(/[\u3400-\u9fff]/u);
  const catalog = host.querySelector<HTMLElement>('.demo-apps-overview')!;
  catalog.scrollTop = 850;
  click('View all · Stories & worlds');
  expect(catalog.scrollTop).toBe(0);
  searchApps('flowchart');
  expect(host.querySelector('.sf-discovery-results')?.textContent).toContain('Stories & worlds');
  expect(host.textContent).toContain('No matching apps');
  click('Clear filters');
  const search = searchApps('editable flowchart');
  expect(host.querySelectorAll('.sf-discovery-results .sf-discovery-app')).toHaveLength(1);
  act(() => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })); });
  expect(launch).not.toHaveBeenCalled();
  act(() => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(launch).toHaveBeenCalledWith('io.github.nimiplatform.next-ai-draw-io', 'discovery');
});

it('plays featured scenes, visits permissions and returns to the same game and search results', { timeout: 20_000 }, async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const demo = createCoreHeroDemo('zh');
  const settle = () => act(() => vi.dynamicImportSettled());
  const dialog = () => document.querySelector<HTMLElement>('[data-testid="demo-app-preview"]')!;
  const pressInPreview = (label: string) => {
    const button = [...dialog().querySelectorAll('button')].find(node =>
      node.getAttribute('aria-label') === label || node.textContent?.trim() === label);
    expect(button, label).toBeDefined();
    act(() => button!.click());
  };
  try {
    act(() => root.render(
      <HeroDemoSessionProvider demo={demo} initialSurface="apps"><HeroDemoView /></HeroDemoSessionProvider>,
    ));
    await settle();
    click('下一款精选');
    click('试读第一幕');
    await settle();
    const scene = () => dialog().querySelector('.sb-story-paper h1')?.textContent;
    expect(scene()).toBe('开往昨天');
    act(() => dialog().querySelector<HTMLButtonElement>('.sb-choice-btn')!.click());
    expect(scene()).toBe('没有收件人的信');
    pressInPreview('应用详情');
    await settle();
    expect(dialog().querySelector('[data-demo-app-id]')).toHaveProperty('hidden', true);
    pressInPreview('Nimi Access');
    expect(dialog().querySelector('.demo-app-access')?.textContent).toContain('runtime.consume');
    pressInPreview('AI 模型');
    expect(dialog().querySelector('.demo-setting-row')?.textContent).toContain('text.generate');
    pressInPreview('打开预览');
    expect(dialog().querySelector('[data-demo-app-id]')).toHaveProperty('hidden', false);
    expect(scene()).toBe('没有收件人的信');
    pressInPreview('关闭');
    expect(dialog()).toBeNull();
    expect(host.querySelector('.sf-discovery-feature h2')?.textContent).toBe('Storybook');

    click('查看全部 · 故事与世界');
    click('列表视图');
    const search = searchApps('早餐桌');
    expect(host.querySelectorAll('.sf-discovery-list .sf-discovery-app')).toHaveLength(1);
    click('奇物局 · 打开预览');
    await settle();
    expect(dialog().querySelector('.case-heading h1')?.textContent).toBe('橘子少了一瓣');
    pressInPreview('调查杯子');
    expect(dialog().querySelector('.case-panel')?.textContent).toContain('一早就装满了咖啡');
    pressInPreview('应用详情');
    await settle();
    pressInPreview('返回探索应用');
    expect(dialog()).toBeNull();
    expect(search.value).toBe('早餐桌');
    expect(host.querySelectorAll('.sf-discovery-list .sf-discovery-app')).toHaveLength(1);
    click('清除筛选');
    expect(host.querySelectorAll('.sf-discovery-results .sf-discovery-app')).toHaveLength(demo.apps.items.length);
  } finally {
    HTMLElement.prototype.scrollIntoView = scroll;
  }
});

it('Jev Search matches each saved topic, filters by age and sorts by date', () => {
  const content = createJevSearchPreviewContent(t);
  mount(<DemoJevSearchPreview content={content} />);
  click(content.examples[1]);
  const titles = () => [...host.querySelectorAll('li h2')].map((heading) => heading.textContent);
  expect(titles()).toEqual([content.results[3].title, content.results[4].title]);
  choose('.jev-filter-row label:last-of-type select', 'date');
  expect(titles()[0]).toBe(content.results[4].title);
  choose('.jev-filter-row select', '7');
  expect(titles()).toEqual([content.results[4].title]);
});

it('Jev Ultrafast discards a pending action when stopped and restarts the practice page', () => {
  mount(<DemoJevUltrafastPreview content={createJevUltrafastPreviewContent(t)} />);
  click('Start');
  click('Choose next');
  click('Stop');
  expect(host.textContent).toContain('Pending choice discarded');
  expect(host.querySelector<HTMLButtonElement>('.ju-viewport button')?.disabled).toBe(true);
  click('Start');
  click('Run automatically');
  expect(host.querySelector('.ju-viewport h2')?.textContent).toBe(t('jevUltrafast.reading.link'));
});

it('MoneyPrinterTurbo can stop at a script before any video output', () => {
  const content = createMoneyPrinterPreviewContent(t);
  mount(<DemoMoneyPrinterPreview content={content} />);
  choose('.mpt-editor section:last-child select', '0');
  click('Preview Script');
  expect(host.querySelector('.mpt-artifacts')?.textContent).toContain(content.script);
  expect(host.textContent).not.toContain('final.mp4');
});

it('OpenWhispr opens a notes skill with its prompt ready to review', () => {
  const content = createOpenwhisprPreviewContent(t);
  mount(<DemoOpenwhisprPreview content={content} />);
  click('Integrations');
  click('Organize notes');
  expect(host.querySelector<HTMLInputElement>('.ow-composer input')?.value).toBe(content.chatPrompt);
  expect(host.textContent).not.toContain(content.chatReply);
});

it('VideoLingo keeps subtitle edits in the project they belong to', () => {
  const content = createVideoLingoPreviewContent(t);
  mount(<DemoVideoLingoPreview content={content} />);
  const cue = () => host.querySelector<HTMLTextAreaElement>('.vl-demo-subtitle textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(cue(), 'Edited');
    cue().dispatchEvent(new Event('input', { bubbles: true }));
  });
  choose('.vl-demo-library select', t('videoLingo.demoLibrary.cityWalkSampleProject'));
  expect(cue().value).toBe(content.citySubtitles[0].target);
  choose('.vl-demo-library select', content.project);
  expect(cue().value).toBe('Edited');
});

it('VoiceStudio offers timed transcript preview and carries the text into Dub', () => {
  const content = createVoiceStudioPreviewContent(t);
  mount(<DemoVoiceStudioPreview content={content} />);
  click('Transcribe');
  click(t('voiceStudio.transcription.upload'));
  choose('.vs-story select', 'srt');
  expect(host.querySelector('pre')?.textContent).toContain('--> 00:00:09,000');
  click(t('voiceStudio.transcription.dub'));
  expect(host.querySelector('textarea')?.value).toBe(content.script);
});

it('DeepTutor saves the selected math lesson to the notebook', () => {
  mount(<DemoDeepTutorPreview content={apps.deeptutor} />);
  click(t('deeptutor.home.solveProblem'));
  click(t('deeptutor.main.openSavedLesson'));
  click(t('deeptutor.main.saveExampleToNotebook'));
  expect(host.textContent).toContain('2x');
});

it('OpenMontage opens the talking-head sample and previews VTT cues', () => {
  mount(<DemoOpenMontagePreview content={apps.openmontage} />);
  click('New production');
  click('Talking head');
  expect(host.textContent).toContain('harbor.mp4');
  choose('.om-brief select', 'middle');
  choose('.om-brief label:last-child select', '1.25');
  act(() => host.querySelectorAll<HTMLButtonElement>('.tp-steps button')[5]!.click());
  choose('.om-captions select', 'VTT');
  expect(host.querySelector('pre')?.textContent).toContain('WEBVTT');
  expect(host.querySelector('pre')?.textContent).toContain('00:00:00.000 --> 00:00:06.400');
});

it('SillyTavern keeps the original reply when trying an alternative in a branch', () => {
  mount(<DemoSillyTavernPreview content={apps.sillytavern} />);
  click(t('sillytavern.demoChat.sendExampleMessage'));
  click('Create branch');
  act(() => host.querySelector<HTMLButtonElement>('.st-demo-actions button')!.click());
  expect(host.textContent).toContain(t('sillytavern.demoChat.miraAlt'));
  click('Back to original chat');
  expect(host.textContent).toContain(t('sillytavern.workspace.thenLetUsBeginWithASmall'));
});

it('Vane opens the passage cited by a research answer', () => {
  mount(<DemoVanePreview content={apps.vane} />);
  click(t('vane.main.exploreASavedResearchExample'));
  click('Read source 2');
  expect(host.textContent).toContain(t('vane.workspace.aUsefulWalkingNetworkLinksEverydayDestinations'));
});

it('Draw.io undoes a fill change on the selected shape', () => {
  mount(<DemoDrawioPreview content={apps.drawio} />);
  const color = () => host.querySelector('g[aria-pressed="true"] rect')?.getAttribute('fill');
  const original = color();
  choose('.dio-node-tools select', '#fff2d7');
  expect(color()).toBe('#fff2d7');
  click(t('drawio.header.undoDiagramEdit'));
  expect(color()).toBe(original);
});

it('Open Notebook excludes all sources, restores context and opens a citation', () => {
  mount(<DemoOpenNotebookPreview content={apps.notebook} />);
  choose('.nb-sources select', 'exclude');
  expect(host.querySelector<HTMLButtonElement>('.nb-chat button[type="submit"]')?.disabled).toBe(true);
  choose('.nb-sources select', 'insights');
  click(t('openNotebook.chat.showSampleNotebookAnswer'));
  click('Open citation 1');
  expect(host.querySelector('.nb-source p')?.textContent).toBe(t('openNotebook.workspace.communityGardensCanProvidePlacesToMeet'));
});

it('Presenton Standard opens the requested sample slide count and restores the previous deck', () => {
  mount(<DemoPresentonPreview content={apps.presenton} />);
  click('Create new presentation');
  choose('.pn-create select', 'standard');
  choose('.pn-create .tp-fields label:last-child select', '2');
  expect(host.textContent).toContain('Review outline');
  click('Open sample on canvas');
  expect(host.querySelectorAll('.pn-slides > button')).toHaveLength(2);
  click('Previous presentation');
  expect(host.querySelectorAll('.pn-slides > button')).toHaveLength(3);
});

it('ShiJing opens the relationship reading and starts an editable record', () => {
  const content = createShijingPreviewContent(t);
  mount(<DemoShijingPreview content={content} initialTab="hejing" />);
  act(() => host.querySelector<HTMLButtonElement>('.shijing-intake-hero__action')!.click());
  expect(host.textContent).toContain(t('shijing.hejing.overview'));
  click(t('shijing.hejing.record'));
  expect(host.querySelector('form textarea')).not.toBeNull();
  expect(host.querySelector<HTMLButtonElement>('form button[type=submit]')?.disabled).toBe(true);
});

it('Harness applies a reviewed edit only to its sample file and can restore the snapshot', async () => {
  const Harness = await loadWorkspacePreview('nimi.harness');
  mount(<Harness />);
  const file = () => host.querySelector('aside pre')!.textContent;
  const before = file();
  click('Allow once');
  expect(file()).toContain('Field notes');
  click('Restore snapshot');
  expect(file()).toBe(before);
});

it('Readest keeps a highlighted passage on its page during navigation', async () => {
  const Readest = await loadWorkspacePreview('io.github.nimiplatform.readest');
  mount(<Readest />);
  click('Highlight last passage');
  const passage = host.querySelector('mark')!.textContent;
  click('Next');
  expect(host.querySelector('mark')).toBeNull();
  click('Previous');
  expect(host.querySelector('mark')!.textContent).toBe(passage);
});

it('Home keeps the draft when switching partners and submits only to the selected partner', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const demo = createCoreHeroDemo('en');
  const openChat = vi.fn();
  const first = demo.chat.agents[0]!;
  const second = demo.chat.agents[1]!;
  mount(
    <HeroDemoSessionProvider demo={demo}>
      <DemoHomeComposer demo={demo} partnerId={first.id} onOpenChat={openChat} onAllPartners={vi.fn()} />
    </HeroDemoSessionProvider>,
  );
  const input = host.querySelector('textarea')!;
  const send = host.querySelector<HTMLButtonElement>('button[type=submit]')!;
  expect(send.disabled).toBe(true);
  expect(host.textContent).not.toContain(second.name);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '  A short note  ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { host.querySelector<HTMLButtonElement>('.demo-home-target')!.click(); });
  const menu = document.querySelector('[role=dialog]')!;
  expect(menu.textContent).toContain(demo.home.managePartners);
  const option = [...menu.querySelectorAll('button')].find(button => button.textContent === second.name)!;
  await act(async () => { option.click(); });
  expect(input.placeholder).toContain(second.name);
  expect(input.value).toBe('  A short note  ');
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })); });
  expect(openChat).not.toHaveBeenCalled();
  act(() => send.click());
  expect(openChat).toHaveBeenCalledExactlyOnceWith(second.id, 'A short note');
});
