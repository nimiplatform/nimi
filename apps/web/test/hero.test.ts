import { renderAppPreview } from './helpers/render-app-preview.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ReactNode } from 'react';
import { HeroDemoSessionProvider } from '../src/landing/components/hero-demo-session.js';
import type { HeroDemo, HeroDemoSurface } from '../src/landing/content/landing-content.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import { HeroDemoView } from '../src/landing/components/hero-demo.js';
import { HeroDemoStatic } from '../src/landing/components/hero-demo-static.js';
import { DemoAppsSurface } from '../src/landing/components/demo-apps.js';
import { DemoZhiyuPreview } from '../src/landing/components/demo-zhiyu-preview.js';
import { loadLandingContent } from '../src/landing/content/landing-content.js';

async function renderDemo(
  demo: HeroDemo,
  surface: HeroDemoSurface = 'home',
  children: ReactNode = createElement(HeroDemoView),
) {
  const { prelude } = await prerender(
    createElement(HeroDemoSessionProvider, { demo, initialSurface: surface, children }),
  );
  return new Response(prelude).text();
}

test('Home preview opens the current overview and keeps chat as a separate workspace', async () => {
  for (const locale of ['en', 'zh'] as const) {
    const {
      hero: { demo },
    } = await loadLandingContent(locale);
    // The overview is immediately usable without waiting for a workspace.
    const html = renderToStaticMarkup(
      createElement(HeroDemoSessionProvider, { demo, children: createElement(HeroDemoView) }),
    );
    assert.ok(html.includes(demo.home.greeting));
    assert.ok(html.includes(`aria-label="${demo.home.promptLabel}"`));
    assert.ok(html.includes(`aria-label="${demo.home.quickJump}"`));
    assert.ok(html.includes(demo.home.choosePartner));
    assert.ok(html.includes(demo.home.frequentApps));
    assert.ok(html.includes(demo.home.workReceiver));
    assert.ok(html.includes('data-hero-guide-target="open-zhiyu"'));
    assert.ok(html.includes(`+${demo.apps.items.length - 7}`));
    assert.ok(html.includes(demo.home.messages));
    assert.ok(html.includes(demo.home.badge));
    assert.ok(html.includes(demo.home.engineReady));
    assert.ok(html.includes(demo.home.activity));
    assert.ok(!html.includes(demo.home.messagesSeed[0]!.title));
    assert.ok(!html.includes('data-canonical-transcript-root'));
    for (const surface of ['home', 'cloud', 'integrations', 'downloads', 'messages'] as const) {
      assert.ok(html.includes(demo.nav[surface]));
    }
    const chat = await renderDemo(demo, 'chat');
    assert.ok(chat.includes('data-canonical-transcript-root'));
    assert.ok(chat.includes(demo.chat.greeting));
    assert.ok(chat.includes(`placeholder="${demo.chat.inputPlaceholder}"`));
    assert.ok(chat.includes(`aria-label="${demo.chat.sendLabel}"`));
    for (const agent of demo.chat.agents) assert.ok(chat.includes(`aria-label="${agent.name}"`));
  }
});

test('hero and expanded windows render the same destination from their shared session', async () => {
  const {
    hero: { demo },
  } = await loadLandingContent('zh');
  for (const surface of ['home', 'chat', 'apps'] as const) {
    const html = await renderDemo(demo, surface, [
      createElement(HeroDemoView, { key: 'hero' }),
      createElement(HeroDemoView, { key: 'expanded', expanded: true }),
    ]);
    const expected =
      surface === 'home' ? demo.home.greeting : surface === 'chat' ? demo.chat.greeting : '探索应用';
    assert.equal(html.split(expected).length - 1, 2);
    const absent = surface === 'home' ? demo.chat.greeting : demo.home.greeting;
    assert.ok(!html.includes(absent));
  }
});

test('apps surface presents one discovery catalog and the zhiyu preview mounts kit chat components', async () => {
  const content = await loadLandingContent('zh');
  const demo = content.hero.demo;

  const appsHtml = renderToStaticMarkup(
    createElement(DemoAppsSurface, { apps: demo.apps, preview: demo.appPreview, onLaunch: () => {} }),
  );
  assert.ok(appsHtml.includes(demo.apps.searchPlaceholder));
  assert.ok(appsHtml.includes(`${demo.apps.items.length}${demo.apps.countSuffix}`));
  assert.ok(appsHtml.includes('织羽'));
  assert.ok(appsHtml.includes(demo.apps.launchLabel));
  assert.ok(appsHtml.includes(demo.apps.previewBadge));
  assert.ok(appsHtml.includes('认识伙伴'));
  assert.ok(appsHtml.includes('在分支故事中选择自己的结局'));
  assert.ok(!appsHtml.includes('<aside'));
  assert.ok(!appsHtml.includes('data-testid="demo-app-preview"'));

  const zhiyu = demo.appPreview.zhiyu;
  const zhiyuHtml = renderAppPreview(createElement(HeroDemoSessionProvider, { demo, children: createElement(DemoZhiyuPreview, { content: zhiyu }) }));
  assert.ok(zhiyuHtml.includes('data-demo-zhiyu-root="true"'));
  assert.ok(zhiyuHtml.includes('class="zhiyu-agent-chat"'));
  assert.ok(zhiyuHtml.includes('data-zhiyu-region="presence"'));
  assert.ok(zhiyuHtml.includes('data-zhiyu-region="conversation"'));
  assert.ok(zhiyuHtml.includes('data-canonical-transcript-root'));
  assert.ok(zhiyuHtml.includes('data-canonical-composer-root'));
  assert.ok(zhiyuHtml.includes('先选择本地伙伴'));
  assert.ok(zhiyuHtml.includes(`aria-label="${zhiyu.copy.sendLabel}"`));
  assert.ok(zhiyuHtml.includes(`aria-label="${zhiyu.copy.attachLabel}"`));
  assert.ok(zhiyuHtml.includes('data-zhiyu-composer-tool="avatar"'));
  assert.ok(zhiyuHtml.includes('data-zhiyu-composer-tool="proactive"'));
  assert.ok(zhiyuHtml.includes('data-zhiyu-composer-agent-center-state="closed"'));
  assert.ok(zhiyuHtml.includes(`aria-label="${zhiyu.copy.agentCenterLabel}"`));
  for (const partner of zhiyu.partners) {
    assert.ok(zhiyuHtml.includes(`aria-label="${zhiyu.copy.selectPartnerAriaPrefix}${partner.name}"`));
  }
  assert.ok(zhiyuHtml.includes('选择一位本地伙伴，开始对话'));
  assert.ok(zhiyuHtml.includes('data-zhiyu-side-panel-state="closed"'));
  assert.ok(!zhiyuHtml.includes('data-zhiyu-region="agent-panel"'));

  const singleHeaderZhiyuHtml = renderAppPreview(
    createElement(HeroDemoSessionProvider, {
      demo,
      children: createElement(DemoZhiyuPreview, {
        content: zhiyu,
        windowHeader: { title: '织羽 · 伙伴对话', iconSrc: '/demo/zhiyu-icon.png' },
      }),
    }),
  );
  assert.ok(singleHeaderZhiyuHtml.includes('class="hero-demo-titlebar demo-home-titlebar"'));
  assert.ok(!singleHeaderZhiyuHtml.includes('class="demo-zhiyu-chrome"'));

  const dockedHomeOverrideHtml = await renderDemo(
    demo,
    'chat',
    createElement(HeroDemoView, { surfaceOverride: 'home', expanded: true }),
  );
  assert.ok(dockedHomeOverrideHtml.includes(demo.home.greeting));
  assert.ok(!dockedHomeOverrideHtml.includes('data-canonical-transcript-root'));
});

test('hero continuity switcher defaults to the Nimi Home overview surface', async () => {
  const {
    hero: { demo },
  } = await loadLandingContent('zh');
  const html = await renderDemo(
    demo,
    'home',
    createElement(HeroDemoView, {
      expanded: true,
      continuitySwitcher: {
        partnerId: demo.chat.agents[0]!.id,
        zhiyuWindowTitle: '织羽',
        ariaLabel: '切换演示窗口',
        quickSendLabel: '一键试发一句',
        viewSyncedLabel: '已发送 · 切到 Nimi Home 看接续',
        sampleText: '测试消息',
        sampleReply: '测试回复',
        tabZhiyu: '织羽 · 伴侣',
        tabHomeChat: 'Nimi Home · 接着聊',
        tabHomeOverview: 'Nimi Home · 总览',
        formatSyncedBadge: (count) => `已同步 ${count} 条`,
      },
    }),
  );
  assert.ok(html.includes(demo.home.greeting));
  assert.ok(html.includes('data-testid="hero-continuity-bar"'));
  assert.match(
    html,
    /<button[^>]*class="story-continuity-tab is-active"[^>]*aria-pressed="true"[^>]*>[\s\S]*?Nimi Home · 总览<\/span><\/button>/,
  );
  assert.ok(!html.includes('data-demo-zhiyu-root="true"'));
});

test('explore initial surface renders the Worlds atlas and explore loading fallback', async () => {
  for (const locale of ['zh', 'en'] as const) {
    const {
      hero: { demo },
    } = await loadLandingContent(locale);
    const liveHtml = await renderDemo(demo, 'explore');
    assert.ok(liveHtml.includes('demo-world-atlas'));
    assert.ok(liveHtml.includes('demo-explore-tabs'));
    assert.ok(!liveHtml.includes(demo.home.greeting));

    const staticHtml = renderToStaticMarkup(
      createElement(HeroDemoStatic, { demo, surface: 'explore', expanded: true }),
    );
    assert.ok(staticHtml.includes(demo.nav.explore));
    assert.ok(staticHtml.includes(demo.home.explore));
    assert.ok(!staticHtml.includes(demo.home.greeting));
  }
});
