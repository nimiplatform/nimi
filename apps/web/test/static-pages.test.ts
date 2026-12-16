import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HOME_PAGE_INITIAL_DEMO, StaticPage } from '../src/pages/static-page.js';
import { HeroDemoSessionProvider } from '../src/landing/components/hero-demo-session.js';
import { HeroDemoView } from '../src/landing/components/hero-demo.js';
import { createCoreHeroDemo } from '../src/landing/content/core-hero-demo.js';
import { PlatformPage } from '../src/pages/platform-page.js';
import { PlatformCapabilityPreview } from '../src/pages/platform-capability-preview.js';
import {
  getCapabilityRouteDetails,
  PlatformCapabilityRouteCounts,
} from '../src/pages/platform-capability-routes.js';
import type { CapabilityId } from '../src/pages/platform-capability-samples.js';
import {
  buildLaunchpadContentKey,
  DevelopersPage,
  resolveScopedCopyStatus,
} from '../src/pages/developers-page.js';
import {
  DEVELOPERS_CODE_EXAMPLES,
  LAUNCHPAD_PROMPTS,
} from '../src/pages/developers-copy.js';
import { DownloadPageView, PUBLIC_PAGE_CONTENT } from '../src/pages/release-pages.js';
import { PublicNotFoundPage } from '../src/pages/public-site-shell.js';
import { getStoryCopy } from '../src/landing/content/story-copy.js';
import { resolveLandingLinks, resolveLocalizedLinks } from '../src/landing/config/landing-links.js';

function renderRoute(path: string, routePath: string, element: ReactElement): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [path] },
      createElement(
        Routes,
        {},
        createElement(Route, { path: routePath, element }),
      ),
    ),
  );
}

test('apps routes render the v2 storefront shell directly for list and detail paths', () => {
  for (const locale of ['zh', 'en'] as const) {
    const listHtml = renderRoute(`/apps?lang=${locale}`, '/apps', createElement(StaticPage, { kind: 'apps' }));
    assert.ok(listHtml.includes('public-storefront-shell'));
    assert.match(listHtml, locale === 'zh' ? /探索应用/ : /Explore Apps/);
    assert.doesNotMatch(listHtml, /Install now|立即安装/i);

    const detailHtml = renderRoute(`/apps/shijing?lang=${locale}`, '/apps/:slug', createElement(StaticPage, { kind: 'apps' }));
    assert.ok(detailHtml.includes('public-storefront-shell'));
    assert.match(detailHtml, locale === 'zh' ? /正在读取应用详情/ : /Loading app details/);
  }
});

test('home page exposes the worlds anchor and download link without release disclaimer copy', () => {
  const html = renderRoute('/home', '/home', createElement(StaticPage, { kind: 'home' }));
  assert.match(html, /id="worlds"/);
  assert.match(html, /Beta/);
  assert.doesNotMatch(html, /no Stable release|尚无 Stable 正式版/);
  assert.doesNotMatch(html, /development installation|开发实例/);
  assert.match(html, /href="\/download\?lang=(en|zh)"/);
});

test('home page opens companion discovery with the sample catalog in both locales', async () => {
  for (const locale of ['zh', 'en'] as const) {
    const demo = createCoreHeroDemo(locale);
    const { prelude } = await prerender(
      createElement(HeroDemoSessionProvider, {
        demo,
        initialSurface: HOME_PAGE_INITIAL_DEMO.surface,
        initialTarget: HOME_PAGE_INITIAL_DEMO.target,
        children: createElement(HeroDemoView, { expanded: true }),
      }),
    );
    const html = await new Response(prelude).text();
    const activeTab = html.match(/<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*>([\s\S]*?)<\/button>/)?.[1];
    assert.ok(activeTab?.includes(locale === 'zh' ? '发现伙伴' : 'Discover companions'), locale);
    assert.ok(html.includes(locale === 'zh' ? '随机邂逅一位' : 'Meet at random'), locale);
    assert.ok(html.includes(locale === 'zh' ? '18 位人物' : '18 characters'), locale);
    assert.ok(!html.includes('demo-explore-partner-directory'), locale);
  }
});

test('home page renders StoryWorlds gallery and LocalAgent architecture in both locales without Han leakage in English', () => {
  for (const locale of ['zh', 'en'] as const) {
    const html = renderRoute(`/home?lang=${locale}`, '/home', createElement(StaticPage, { kind: 'home' }));
    const worlds = html.match(/<section[^>]*class="story-section story-worlds"[\s\S]*?<\/section>/)?.[0];
    assert.ok(worlds);
    assert.ok(worlds.includes(locale === 'zh' ? '南天门外包部：西游后五百年' : 'South Gate Contractors: Five Centuries After the Journey'));
    assert.ok(worlds.includes(locale === 'zh' ? '猪八戒' : 'Zhu Bajie'));
    assert.ok(worlds.includes(locale === 'zh' ? '招财金蟾' : 'Golden Toad'));
    assert.ok(worlds.includes('01 / 36'));
    assert.ok(worlds.includes('/demo/explore/discovery/tianting-outsourcing-cover.webp'));
    assert.ok(worlds.includes('story-world-print'));
    assert.equal(worlds.match(/story-app-showcase-arrow story-app-showcase-arrow--(?:previous|next)/g)?.length, 2);
    assert.ok(!worlds.includes('story-gallery-controls'));

    const localAgent = html.match(/<section id="local-agent"[\s\S]*?<\/section>/)?.[0];
    assert.ok(localAgent);
    for (const mechanism of ['utopia', 'memory', 'continuity'] as const) {
      assert.ok(localAgent.includes(`data-agent-mechanism="${mechanism}"`), mechanism);
    }
    assert.ok(localAgent.includes('Utopia'));
    assert.doesNotMatch(localAgent, /agentHandle|Machine Loadout|Atomic Job Capture/);

    if (locale === 'en') {
      assert.doesNotMatch(worlds, /\p{Script=Han}/u);
      assert.doesNotMatch(localAgent, /\p{Script=Han}/u);
      assert.doesNotMatch(html, /\p{Script=Han}/u);
    }
  }
});

test('platform page renders three-domain boundaries, visual architecture map, selected capability routes, and sovereign ledger without content-check form or vendor claims', () => {
  for (const locale of ['zh', 'en'] as const) {
    const html = renderRoute(`/platform?lang=${locale}`, '/platform', createElement(PlatformPage));
    assert.ok(html.includes('class="public-arch-diagram platform-blueprint-stage"'));
    assert.ok(html.includes('class="platform-stack-schematic"'));
    assert.ok(html.includes('class="platform-legacy-schematic"'));
    assert.ok(html.includes('class="platform-scrolly-inversion is-full-cinema"'));
    assert.ok(html.includes('class="platform-capability-atlas platform-sensory-console"'));
    assert.ok(html.includes('class="platform-domain-sim-panel platform-mind-workbench"'));
    for (const pillar of ['context', 'projection', 'memory', 'delegation', 'utopia']) {
      assert.ok(html.includes(`data-mind-pillar="${pillar}"`), pillar);
    }
    assert.ok(html.includes('class="platform-projection-hub"'));
    assert.ok(html.includes('class="platform-trust-ledger platform-sovereign-console"'));
    assert.ok(html.includes('class="public-domain-grid platform-horizon-grid"'));
    for (const domain of ['runtime', 'cognition', 'realm']) {
      assert.ok(html.includes(`data-domain="${domain}"`), domain);
    }
    assert.ok(html.includes('class="platform-integration-broker-stage"'));
    for (const channel of ['weixin', 'qq', 'telegram', 'feishu', 'onebot', 'mcp', 'nimi-app']) {
      assert.ok(html.includes(`data-integration="${channel}"`), channel);
    }
    const renderedCapButtons = [...html.matchAll(/data-capability="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(renderedCapButtons.length, 20, 'all 20 standard AI capabilities render together in the panoramic atlas');
    assert.match(html, /data-capability="text.generate" class="is-active" aria-pressed="true" aria-controls="platform-capability-sample"/);
    assert.match(html, /data-capability="text.embed" aria-pressed="false"/);
    assert.match(html, /data-capability="music.transcribe" aria-pressed="false"/);
    assert.match(html, /data-capability="video.upscale" aria-pressed="false"/);
    assert.match(html, /data-sample="text.generate"/);
    assert.match(html, locale === 'zh' ? /亮橙色陶瓷马克杯/ : /The main object is a bright orange ceramic mug/);
    assert.match(html, /class="public-capability-route-counts">[\s\S]*?<strong>\d+<\/strong>[\s\S]*?<strong>\d+<\/strong>/);
    assert.ok(html.includes(locale === 'zh' ? '本地模型' : 'Local models'));
    assert.ok(html.includes(locale === 'zh' ? '云端服务' : 'Cloud services'));
    assert.doesNotMatch(html, /story-content-check|content-check-demo-note|security-draft/);
    assert.doesNotMatch(html, /CapabilityContract|Machine Loadout|Atomic Job Capture/);
    assert.doesNotMatch(html, /world\.generate|agent\.autonomy|memory\.manage/);
    assert.doesNotMatch(html, /\b(OpenAI|Anthropic|Claude|Gemini|DeepSeek|Ollama)\b/i);
    assert.ok(
      html.includes(locale === 'zh' ? 'href="https://docs.nimi.ai/zh/platform/protocol"' : 'href="https://docs.nimi.ai/platform/protocol"'),
      `protocol link should point to docs (${locale})`,
    );
    if (locale === 'en') {
      assert.doesNotMatch(html, /\p{Script=Han}/u);
      assert.doesNotMatch(html, /：/u);
    }
  }
});

test('all twenty capability previews render rich interactive stages, valid media assets, and observations', () => {
  const results: Record<CapabilityId, { zh: string; en: string }> = {
    'text.generate': { zh: '亮橙色陶瓷马克杯', en: 'bright orange ceramic mug' },
    'text.embed': { zh: '0.7590', en: '0.7590' },
    'text.decide': { zh: '74.2%', en: '74.2%' },
    'text.annotate': { zh: '64 docs', en: '64 docs' },
    'image.generate': { zh: '1024 × 1024', en: '1024 × 1024' },
    'image.upscale': { zh: '4096 × 4096', en: '4096 × 4096' },
    'image.face_swap': { zh: 'PNG', en: 'PNG' },
    'video.generate': { zh: '512 × 288', en: '512 × 288' },
    'video.upscale': { zh: '300 frames', en: '300 frames' },
    'video.face_swap': { zh: '1280 × 720 RGB8', en: '1280 × 720 RGB8' },
    'vision.locate': { zh: '0.655', en: '0.655' },
    'realtime.interact': { zh: 'TTFB 190 ms', en: 'TTFB 190 ms' },
    'audio.synthesize': { zh: '24 kHz WAV', en: '24 kHz WAV' },
    'audio.transcribe': { zh: '00:04.1', en: '00:04.1' },
    'voice.create': { zh: '走到看见松树的地方', en: 'When you reach the pines' },
    'audio.speaker.embed': { zh: '≤ 30 s', en: '≤ 30 s' },
    'audio.separate': { zh: '2 / 4', en: '2 / 4' },
    'audio.voice.convert': { zh: '600 s', en: '600 s' },
    'music.generate': { zh: '44.1 kHz Stereo', en: '44.1 kHz Stereo' },
    'music.transcribe': { zh: 'MIDI', en: 'MIDI' },
  };

  const publicRoot = path.resolve(import.meta.dirname, '..', 'public');

  for (const capability of Object.keys(results) as CapabilityId[]) {
    for (const locale of ['zh', 'en'] as const) {
      const html = renderToStaticMarkup(createElement(PlatformCapabilityPreview, { capability, locale }));
      assert.ok(html.includes(results[capability][locale]), `${capability} (${locale})`);
      assert.ok(html.includes('platform-lab-hero-stage'), `Rich stage missing for ${capability}`);
      assert.doesNotMatch(
        html,
        /原图未收录|原始视频未收录|原始音频未收录|Original image unavailable|Original video unavailable|Original audio unavailable/,
      );
      assert.doesNotMatch(html, /voice_custom_01|space_id|3\.44 s/);
      assert.ok(!html.includes(`${capability}()`), `Unexpected pseudo-call label ${capability}()`);
      assert.ok(!html.includes('platform-lab-code'), `Unexpected platform-lab-code badge for ${capability}`);
      if (locale === 'en') {
        assert.doesNotMatch(html, /\p{Script=Han}/u, `Unexpected Han character in English preview for ${capability}`);
      }
      for (const match of html.matchAll(/(?:src|poster)="(\/(?:platform\/capabilities|demo)\/[^"]+)"/g)) {
        const assetPath = match[1];
        assert.ok(assetPath && fs.existsSync(path.join(publicRoot, assetPath)), `Missing asset on disk: ${assetPath ?? ''}`);
      }
    }
  }

  const speech = renderToStaticMarkup(createElement(PlatformCapabilityPreview, { capability: 'audio.synthesize', locale: 'zh' }));
  assert.ok(speech.includes('昨夜雨疏风骤，浓睡不消残酒。'));
  assert.doesNotMatch(speech, /<audio\b/);

  const speaker = renderToStaticMarkup(createElement(PlatformCapabilityPreview, { capability: 'audio.speaker.embed', locale: 'en' }));
  assert.match(speaker, /Apps can compare embeddings in the same space/);
  assert.doesNotMatch(speaker, /Cluster match|speaker distance|Speaker ID/i);

  const music = renderToStaticMarkup(createElement(PlatformCapabilityPreview, { capability: 'music.generate', locale: 'zh' }));
  assert.match(music, /文本提示/);
  assert.doesNotMatch(music, /旋律续写|继续往下编/u);

  const voiceCreateZh = renderToStaticMarkup(createElement(PlatformCapabilityPreview, { capability: 'voice.create', locale: 'zh' }));
  assert.doesNotMatch(voiceCreateZh, /green notebook|The next train leaves at 10/i);

  const transcribeZh = renderToStaticMarkup(createElement(PlatformCapabilityPreview, { capability: 'audio.transcribe', locale: 'zh' }));
  assert.ok(transcribeZh.includes('新厦门，今晚九点后东北风转强，'));
  assert.ok(transcribeZh.includes('四十七层的阳台会有六级阵风。'));
  assert.ok(transcribeZh.includes('番茄，记得收进来。'));
  assert.ok(transcribeZh.includes('00:10.1'));

  const realtimeZh = renderToStaticMarkup(createElement(PlatformCapabilityPreview, { capability: 'realtime.interact', locale: 'zh' }));
  assert.ok(realtimeZh.includes('借光，劳驾往旁边侧半步，别挡了照在方凳上的天光。'));
  assert.doesNotMatch(realtimeZh, /green notebook|ten o’clock train/i);

  const realtimeEn = renderToStaticMarkup(createElement(PlatformCapabilityPreview, { capability: 'realtime.interact', locale: 'en' }));
  assert.ok(realtimeEn.includes('step half a pace aside'));
  assert.doesNotMatch(realtimeEn, /\p{Script=Han}/u);

  // Verify every Phase 2 audio file referenced by interactive handlers exists on disk
  for (const audioFile of [
    '/demo/explore/heguan-voice.mp3',
    '/demo/zhiyu/chao-voice.mp3',
    '/platform/capabilities/separate-vocals.mp3',
    '/platform/capabilities/separate-drums.mp3',
    '/platform/capabilities/separate-bass.mp3',
    '/platform/capabilities/separate-backing.mp3',
    '/platform/capabilities/music-generate-cue.mp3',
    '/platform/capabilities/music-transcribe-piano.mp3',
    '/platform/capabilities/music-transcribe-midi.mp3',
    '/platform/capabilities/voice-convert-orig.mp3',
    '/platform/capabilities/voice-convert-0st.mp3',
    '/platform/capabilities/voice-convert-up2.mp3',
    '/platform/capabilities/voice-convert-dn2.mp3',
    '/platform/capabilities/voice-create-ref.mp3',
    '/platform/capabilities/voice-create-cloned.mp3',
  ]) {
    assert.ok(fs.existsSync(path.join(publicRoot, audioFile)), `Missing audio asset: ${audioFile}`);
  }
});

test('developers page renders 4176 scroll-narrative personal backend flow, verified docs prompts, proof cards, and 4-tab launchpad', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
  const docsAiZh = fs.readFileSync(path.join(repoRoot, 'docs/zh/start/develop-with-ai.md'), 'utf8');
  const docsAiEn = fs.readFileSync(path.join(repoRoot, 'docs/start/develop-with-ai.md'), 'utf8');

  // Prompts displayed on /developers must match docs/{zh/,}start/develop-with-ai.md verbatim
  for (const key of ['audit', 'adapt', 'create'] as const) {
    assert.ok(docsAiZh.includes(LAUNCHPAD_PROMPTS.zh[key]), `zh ${key} prompt matches docs/zh/start/develop-with-ai.md verbatim`);
    assert.ok(docsAiEn.includes(LAUNCHPAD_PROMPTS.en[key]), `en ${key} prompt matches docs/start/develop-with-ai.md verbatim`);
  }

  // Code examples must use real App Shell & SDK APIs with zero placeholders
  for (const [name, snippet] of Object.entries(DEVELOPERS_CODE_EXAMPLES)) {
    assert.ok(snippet.includes('waitForNimiShell'), `${name} imports waitForNimiShell`);
    assert.ok(snippet.includes("shell.openCenter({ section: 'account' })"), `${name} opens Nimi Center cleanly when signed out`);
    assert.doesNotMatch(snippet, /promptSignIn/);
  }

  for (const locale of ['zh', 'en'] as const) {
    const html = renderRoute(`/developers?lang=${locale}`, '/developers', createElement(DevelopersPage));
    const docsPrefix = locale === 'zh' ? 'https://docs.nimi.ai/zh' : 'https://docs.nimi.ai';

    // Chapter 1 & Beat 1: Hero + DualWindowDemo
    assert.ok(html.includes('dev-story-hero'));
    assert.ok(html.includes('dev-dw-shell'));
    assert.ok(html.includes('reader.nimi.xyz'));
    assert.ok(html.includes('data-window="user-a"'));
    assert.ok(html.includes('data-window="user-b"'));
    assert.ok(html.includes('data-dual-a-summarize'));
    assert.ok(html.includes('data-dual-b-action'));
    assert.ok(!html.includes('public-dev-highlights-strip'));

    // Beat 2: #architecture 2D Coexistence Matrix (defaults to 100K -> 1,000,000 daily runs)
    assert.ok(html.includes('id="architecture"'));
    assert.ok(html.includes('data-scene="matrix-2d"'));
    assert.ok(html.includes('data-axis="horizontal"'));
    assert.ok(html.includes('data-axis="vertical"'));
    assert.ok(html.includes('data-daily-runs="1000000"'));
    assert.ok(!html.includes('id="shifts"'));
    assert.ok(!html.includes('data-shift='));
    assert.doesNotMatch(html, /\b(?:16|44|78|100)%/);

    // Beat 3: #scene-orbit Evolving Reader Orbit + output preview
    assert.ok(html.includes('id="scene-orbit"'));
    assert.ok(html.includes('data-scene="reader-orbit"'));
    assert.ok(html.includes('data-orbit-output'));

    // Chapter 3 & 4: Callout + Split-Z code frame with copy button
    assert.ok(html.includes('id="scene-callout"'));
    assert.ok(html.includes('id="scene-splitz"'));
    assert.ok(html.includes('summarize-notes.ts'));
    assert.ok(html.includes('data-splitz-copy'));

    // Chapter 5: #proof (4 real GitHub proof cards + honest boundaries)
    assert.ok(html.includes('id="proof"'));
    for (const proofId of ['readest', 'pdfmathtranslate', 'harness', 'remote-runtime-web'] as const) {
      assert.ok(html.includes(`data-proof="${proofId}"`), `${proofId} (${locale})`);
    }
    assert.ok(html.includes('https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts'));
    assert.ok(html.includes('https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts'));
    assert.ok(html.includes('https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts'));
    assert.ok(html.includes('https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web'));
    assert.doesNotMatch(html, /parentos-icon\.png|storybook-icon\.png/);
    assert.ok(html.includes('{slug}.nimi.xyz'));
    assert.ok(html.includes('guest-preview'));
    assert.ok(html.includes('auth-required'));
    assert.ok(html.includes('local_only'));

    // Chapter 6: Marquee with manifest-accurate names
    assert.ok(html.includes('id="scene-marquee"'));
    assert.ok(html.includes(locale === 'zh' ? '织羽' : 'Zhiyu'));
    assert.ok(html.includes('Nimi Avatar'));

    // Chapter 7: #start-with-ai (4-tab AI-first launchpad + toolchain index + SPA links)
    assert.ok(html.includes('id="start-with-ai"'));
    assert.ok(html.includes('id="surfaces"'));
    for (const tabId of ['audit', 'adapt', 'create', 'code'] as const) {
      assert.ok(html.includes(`data-launchpad-tab="${tabId}"`), `${tabId} (${locale})`);
    }
    assert.ok(html.includes(`${docsPrefix}/start/develop-with-ai`));
    assert.ok(html.includes(`${docsPrefix}/agent`));
    assert.doesNotMatch(html, /createNimiLocalAppStandardShellSurface|@nimiplatform\/kit\/shell\/renderer\/bridge/);
    assert.ok(html.includes('@nimiplatform/app-tools'));
    assert.ok(html.includes('@nimiplatform/app-shell'));
    assert.ok(html.includes('@nimiplatform/sdk'));
    assert.ok(html.includes('@nimiplatform/sdk-adapter-vercel-ai'));
    assert.ok(html.includes('@nimiplatform/kit'));
    assert.ok(html.includes('href="https://github.com/nimiplatform/nimi/tree/main/.nimi/spec"'));
    assert.match(html, new RegExp(`href="/platform\\?lang=${locale}#capabilities"`));
    assert.match(html, new RegExp(`href="/apps\\?lang=${locale}#apps-catalog"`));
    assert.doesNotMatch(html, /Mastra/i);

    if (locale === 'en') {
      assert.doesNotMatch(html, /\p{Script=Han}/u);
      assert.doesNotMatch(html, /B\/S backend|AI growth bills|Code glance|As your users grow|Developer backend &amp; ops pressure/i);
    }

    const platformHtml = renderRoute(`/platform?lang=${locale}`, '/platform', createElement(PlatformPage));
    assert.match(platformHtml, new RegExp(`href="/developers\\?lang=${locale}"`));
  }

  // Copy status must scope strictly to active (locale, tab, codeFlavor) key
  const auditZh = buildLaunchpadContentKey('zh', 'audit', 'sdk');
  const adaptZh = buildLaunchpadContentKey('zh', 'adapt', 'sdk');
  const codeSdkZh = buildLaunchpadContentKey('zh', 'code', 'sdk');
  const codeVercelZh = buildLaunchpadContentKey('zh', 'code', 'vercel');
  const auditEn = buildLaunchpadContentKey('en', 'audit', 'sdk');
  assert.equal(resolveScopedCopyStatus('copied', auditZh, auditZh), 'copied');
  assert.equal(resolveScopedCopyStatus('copied', auditZh, adaptZh), 'idle');
  assert.equal(resolveScopedCopyStatus('copied', codeSdkZh, codeVercelZh), 'idle');
  assert.equal(resolveScopedCopyStatus('copied', auditZh, auditEn), 'idle');
  assert.equal(resolveScopedCopyStatus('copied', null, auditZh), 'idle');
});

test('unknown wildcard route renders PublicNotFoundPage without exposing router developer errors', () => {
  for (const locale of ['zh', 'en'] as const) {
    const html = renderRoute(`/does-not-exist?lang=${locale}`, '*', createElement(PublicNotFoundPage));
    assert.match(html, /404/);
    assert.match(html, /href="\/\?lang=(en|zh)"/);
    assert.match(html, /href="\/apps\?lang=(en|zh)"/);
    assert.doesNotMatch(html, /Unexpected Application Error|Hey developer/i);
  }
});

test('capability route counts expose local model counts and hover popovers for local models and cloud services', () => {
  const visionLocate = getCapabilityRouteDetails('vision.locate');
  assert.equal(visionLocate.localModels.length, 3);
  assert.deepEqual(
    visionLocate.localModels.map((model) => model.label),
    ['LocateAnything 3B', 'Grounding DINO Tiny', 'Grounding DINO Base'],
  );
  assert.equal(visionLocate.cloudServices.length, 0);

  const textGenerate = getCapabilityRouteDetails('text.generate');
  assert.deepEqual(
    textGenerate.localModels.map((model) => model.label),
    ['Gemma 4 E2B IT', 'Domyn-Edge-SFT', 'Raon-1-mini-preview'],
  );
  assert.ok(textGenerate.cloudServices.length >= 20);
  assert.ok(textGenerate.cloudServices.some((service) => service.label === 'OpenAI'));

  const textDecide = getCapabilityRouteDetails('text.decide');
  assert.equal(textDecide.localModels.length, 3);
  assert.deepEqual(textDecide.cloudServices.map((service) => service.label), ['Gemini', 'TypeSafe']);

  const realtime = getCapabilityRouteDetails('realtime.interact');
  assert.equal(realtime.localModels.length, 0);
  assert.ok(realtime.cloudServices.length >= 4);

  for (const locale of ['zh', 'en'] as const) {
    const localPopover = renderToStaticMarkup(
      createElement(PlatformCapabilityRouteCounts, { capability: 'vision.locate', locale, initialOpen: 'local' }),
    );
    assert.ok(localPopover.includes('LocateAnything 3B'));
    assert.ok(localPopover.includes('Grounding DINO Tiny'));
    assert.ok(localPopover.includes('Grounding DINO Base'));
    assert.ok(localPopover.includes(locale === 'zh' ? '可用本地模型' : 'Available local models'));

    const remoteEmptyPopover = renderToStaticMarkup(
      createElement(PlatformCapabilityRouteCounts, { capability: 'vision.locate', locale, initialOpen: 'remote' }),
    );
    assert.ok(remoteEmptyPopover.includes(locale === 'zh' ? '可用云端服务' : 'Available cloud services'));
    assert.ok(remoteEmptyPopover.includes('public-capability-route-popover-empty'));

    const remoteListPopover = renderToStaticMarkup(
      createElement(PlatformCapabilityRouteCounts, { capability: 'text.generate', locale, initialOpen: 'remote' }),
    );
    assert.ok(remoteListPopover.includes('OpenAI'));
    assert.ok(remoteListPopover.includes('DeepSeek'));

    if (locale === 'en') {
      assert.doesNotMatch(localPopover, /\p{Script=Han}/u);
      assert.doesNotMatch(remoteEmptyPopover, /\p{Script=Han}/u);
      assert.doesNotMatch(remoteListPopover, /\p{Script=Han}/u);
    }
  }
});

test('public landing page hero headings omit trailing periods and match overview display scale', () => {
  for (const locale of ['zh', 'en'] as const) {
    const overviewTitle = getStoryCopy(locale)['hero.title'];
    assert.doesNotMatch(overviewTitle, /[。.]$/u, `overview hero.title (${locale})`);

    const renderedPages = [
      ['home', renderRoute(`/home?lang=${locale}`, '/home', createElement(StaticPage, { kind: 'home' }))],
      ['apps', renderRoute(`/apps?lang=${locale}`, '/apps', createElement(StaticPage, { kind: 'apps' }))],
      ['platform', renderRoute(`/platform?lang=${locale}`, '/platform', createElement(PlatformPage))],
      ['developers', renderRoute(`/developers?lang=${locale}`, '/developers', createElement(DevelopersPage))],
      ['download', renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(DownloadPageView, { locale, onLocaleChange: () => {} })))],
    ] as const;

    for (const [name, html] of renderedPages) {
      const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1]?.replace(/<[^>]+>/g, '').trim() ?? '';
      assert.ok(h1.length > 0, `${name} renders an h1 (${locale})`);
      assert.doesNotMatch(h1, /[。.]$/u, `${name} hero h1 has no trailing period (${locale}): ${h1}`);
    }

    assert.doesNotMatch(PUBLIC_PAGE_CONTENT[locale].policy.title, /[。.]$/u, `code-signing title (${locale})`);
  }

  const storyCss = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'landing', 'story.css'), 'utf8');
  const siteCss = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'site.css'), 'utf8');
  assert.match(storyCss, /\.story-site \.story-hero-copy h1\s*\{[^}]*font-size:\s*clamp\(38px,\s*4\.4vw,\s*60px\)/);
  assert.match(siteCss, /\.public-site-shell \.public-hero-header h1,\s*\.story-site\.release-page-shell \.download-hero-copy h1,\s*\.story-site\.release-page-shell \.release-hero h1\s*\{[^}]*font-size:\s*clamp\(38px,\s*4\.4vw,\s*60px\)/);
  assert.doesNotMatch(siteCss, /\.public-platform-page \.public-platform-vision-header h1\s*\{[^}]*font-size:/);
});

test('download page exposes the Nimi Home Web bridge to /account/apps with canonical copy', () => {
  const downloadHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(DownloadPageView, { locale: 'zh', onLocaleChange: () => {}, initialPlatform: 'macos' }),
    ),
  );
  assert.match(downloadHtml, /href="\/account\/apps\?lang=zh"/);
  assert.match(downloadHtml, /进入 Nimi Home/);
  assert.doesNotMatch(downloadHtml, /下载 Nimi Home/);
});
