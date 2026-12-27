import assert from 'node:assert/strict';
import test from 'node:test';
import { changeLocale, i18n, initI18n } from '../src/shell/renderer/i18n/index.js';
import {
  isTechnicalErrorText,
  toDesktopErrorFeedback,
  toDesktopUserFacingError,
} from '../src/shell/renderer/ui/feedback/user-facing-error.js';
import { renderDesktopOmni } from './home-omni-render.js';

test.before(async () => {
  await initI18n();
  await changeLocale('en');
});

test('isTechnicalErrorText flags raw RPC, reasonCode, stack, and transport strings', () => {
  assert.equal(isTechnicalErrorText('rpc error: code = NotFound desc = AI_CONFIG_NOT_FOUND'), true);
  assert.equal(isTechnicalErrorText('Load failed: down (reasonCode=RUNTIME_UNAVAILABLE, traceId=t-1)'), true);
  assert.equal(isTechnicalErrorText('AI_CONFIG_NOT_FOUND'), true);
  assert.equal(isTechnicalErrorText('Could not load (SQLITE_BUSY)'), true);
  assert.equal(isTechnicalErrorText('Unable to start (AGENT_BUSY)'), true);
  assert.equal(isTechnicalErrorText('connect ECONNREFUSED 127.0.0.1:46371'), true);
  assert.equal(isTechnicalErrorText('TypeError: fetch failed'), true);
  assert.equal(isTechnicalErrorText('runtime_logout_rejected'), true);
  assert.equal(isTechnicalErrorText('请先选择一位伙伴。'), false);
  assert.equal(isTechnicalErrorText('Please choose a model first.'), false);
});

test('toDesktopUserFacingError converts raw gRPC/network failures and keeps technicalDetail separate', async () => {
  try {
    await changeLocale('zh');
    const missingConfig = toDesktopErrorFeedback(
      new Error('rpc error: code = NotFound desc = AI_CONFIG_NOT_FOUND'),
      '暂时无法完成操作。',
      i18n.t,
    );
    assert.equal(missingConfig.kind, 'error');
    assert.match(missingConfig.message, /尚未配置可用模型/u);
    assert.doesNotMatch(missingConfig.message, /rpc error|AI_CONFIG_NOT_FOUND/u);
    assert.match(missingConfig.technicalDetail ?? '', /AI_CONFIG_NOT_FOUND/u);
    const wrapped = toDesktopUserFacingError(
      { reasonCode: 'RUNTIME_CALL_FAILED', message: 'Could not run (AI_CONFIG_NOT_FOUND)' },
      '暂时无法完成操作。',
      i18n.t,
    );
    assert.equal(wrapped.message, missingConfig.message);

    const networkErr = toDesktopUserFacingError(
      new Error('dial tcp 127.0.0.1:46371: connect: ECONNREFUSED'),
      '保存失败。',
      i18n.t,
    );
    assert.match(networkErr.message, /网络连接失败/u);
    assert.doesNotMatch(networkErr.message, /ECONNREFUSED|127\.0\.0\.1/u);
    assert.match(networkErr.technicalDetail ?? '', /ECONNREFUSED/u);

    const localized = toDesktopUserFacingError(
      new Error('请先填写显示名称。'),
      '保存失败。',
      i18n.t,
      { allowLocalizedErrorMessage: true },
    );
    assert.equal(localized.message, '请先填写显示名称。');
  } finally {
    await changeLocale('en');
  }
});

test('Home explains a missing partner model in Chinese and opens its configuration', async t => {
  const onOpenModelSwitch = t.mock.fn();
  const personal = {
    inventory: async () => ({
      pinnedAgentBinding: 'binding',
      partners: [{ agentBinding: 'binding', agentHandle: 'wenxi', displayName: '闻溪', lifecycleStatus: 'active', avatarUrl: null }],
    }),
    ask: async () => ({ workSessionRef: 'ws_inbox_qa', turnRef: 'turn-1', afterSeq: '0', lastSeq: '1' }),
    async *watchInbox() {
      yield { turnRef: 'turn-1', seq: '2', type: 'turn_error', reasonCode: 'AI_CONFIG_NOT_FOUND' };
    },
  };
  const { type, send, byId, button, click } = await renderDesktopOmni(t, {
    locale: 'zh', personal, props: { onOpenModelSwitch },
  });
  await type('帮我整理行程');
  await send();
  const message = byId('home-omni-light-qa-error').textContent!;
  assert.match(message, /尚未为这位伙伴配置可用模型/u);
  assert.doesNotMatch(message, /rpc error|NotFound|AI_CONFIG_NOT_FOUND/iu);
  await click(button('去配置模型'));
  assert.equal(onOpenModelSwitch.mock.callCount(), 1);
});
