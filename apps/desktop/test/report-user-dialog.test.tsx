import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

test('report dialog sends only a selected message reference and preserves the real submission receipt', async t => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  class Observer { observe() {} unobserve() {} disconnect() {} }
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement, HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement, HTMLFormElement: dom.window.HTMLFormElement, Element: dom.window.Element,
    Node: dom.window.Node, NodeFilter: dom.window.NodeFilter, DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
    getComputedStyle: dom.window.getComputedStyle, ResizeObserver: Observer, IntersectionObserver: Observer,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { ReportUserDialog } = await import('../src/shell/renderer/features/relationship/report-user-dialog.js');
  await initI18n(); await changeLocale('en');
  const store = createAppStore();
  store.setState({ auth: { status: 'authenticated', sequence: '1', reasonCode: 0, accountReasonCode: 0, authorizationRevision: 'one', user: { id: 'account-a' } } });
  const submissions: unknown[] = [];
  const clipboard: string[] = [];
  const bindings = { sdk: { realm: () => ({ generated: { reportControllerCreateReport: async (request: unknown) => {
    submissions.push(request);
    return { id: 'real-receipt', reporterId: 'account-a', reason: 'OTHER', targetUserId: 'account-b', status: 'PENDING', createdAt: '2026-10-30T10:00:00Z' };
  } } }) }, app: { commands: { writeClipboardText: async (value: string) => { clipboard.push(value); } } } } as never;
  const root = createRoot(dom.window.document.getElementById('root')!);
  const button = (text: string) => [...dom.window.document.querySelectorAll('button')].find(element => element.textContent === text)!;
  try {
    await act(async () => root.render(<AppStoreProvider store={store}><DesktopRendererBindingProvider bindings={bindings}><DesktopMotionProvider>
      <ReportUserDialog target={{ id: 'account-b', displayName: 'B' }} message={{ chatId: 'chat-1', messageId: 'message-1', previewText: 'Client preview is not evidence authority' }} onClose={() => {}} />
    </DesktopMotionProvider></DesktopRendererBindingProvider></AppStoreProvider>));
    assert.match(dom.window.document.body.textContent!, /Client preview/);
    await act(async () => {
      const area = dom.window.document.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'My explanation');
      area.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => { dom.window.document.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    assert.deepEqual(submissions, [{ path: {}, body: { targetType: 'USER', targetId: 'account-b', reason: 'OTHER', description: 'My explanation', messageEvidence: { chatId: 'chat-1', messageId: 'message-1' } } }]);
    assert.match(dom.window.document.body.textContent!, /real-receipt/);
    assert.match(dom.window.document.body.textContent!, /not a moderation decision/);
    assert.equal(button('Submit report'), undefined);
    await act(async () => button('Copy report ID').click());
    assert.deepEqual(clipboard, ['real-receipt']);
    await t.test('the transcript removes a recalled report preview without losing the description', async () => {
      const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
      const { RealmHumanChatDataProvider } = await import('../src/shell/renderer/features/chat/data/realm-human-chat-data-context.js');
      const { useHumanCanonicalTranscriptProps } = await import('../src/shell/renderer/features/chat/chat-human-canonical-components.js');
      const { ChatUploadPlaceholderProvider } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-context.js');
      const { createChatUploadPlaceholderStore } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-store.js');
      const queries = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
      const uploads = createChatUploadPlaceholderStore(Date.now);
      const chatId = 'chat-1';
      const key = ['messages', chatId, '', 'account-a'];
      const message = { id: 'message-2', chatId, senderId: 'account-b', type: 'TEXT', text: 'sensitive text',
        payload: { content: 'sensitive text' }, createdAt: '2026-01-01T00:00:00Z', isRead: true };
      queries.setQueryData(key, { pages: [{ items: [message] }], pageParams: [null] });
      function Transcript() {
        const props = useHumanCanonicalTranscriptProps({
          selectedChatId: chatId, selectedChat: { id: chatId, otherUser: { id: 'account-b', displayName: 'B' } } as never,
        });
        return <><article>{props.renderMessageAccessory?.(props.messages[0]!, {
          groupIndex: 0, indexInGroup: 0, groupSize: 1, position: 'single',
          isCurrentUser: false, isFocusedAssistantGroup: false, displayContext: 'transcript',
        })}</article>{props.footerContent}</>;
      }
      await act(async () => root.render(<AppStoreProvider store={store}><DesktopRendererBindingProvider bindings={bindings}><DesktopMotionProvider>
        <QueryClientProvider client={queries}><ChatUploadPlaceholderProvider store={uploads}>
          <RealmHumanChatDataProvider resource={{} as never}><Transcript /></RealmHumanChatDataProvider>
        </ChatUploadPlaceholderProvider></QueryClientProvider>
      </DesktopMotionProvider></DesktopRendererBindingProvider></AppStoreProvider>));
      const doc = dom.window.document;
      await act(async () => doc.querySelector<HTMLButtonElement>('article button')!.click());
      await act(async () => doc.querySelector<HTMLElement>('[role="menuitem"]')!.click());
      assert.equal(doc.querySelector('blockquote')?.textContent, 'sensitive text');
      await act(async () => {
        const area = doc.querySelector('textarea')!;
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Please investigate');
        area.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await act(async () => {
        queries.setQueryData(key, { pages: [{ items: [{ ...message, type: 'RECALL', text: null, payload: null }] }], pageParams: [null] });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      assert.doesNotMatch(doc.body.textContent!, /sensitive text/);
      assert.match(doc.body.textContent!, /Message recalled/);
      assert.equal(doc.querySelector('textarea')?.value, 'Please investigate');
      await act(async () => { doc.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
      assert.deepEqual(submissions[1], { path: {}, body: {
        targetType: 'USER', targetId: 'account-b', reason: 'OTHER', description: 'Please investigate',
      } });
      uploads.dispose();
      queries.clear();
    });
  } finally {
    await act(async () => { root.unmount(); await new Promise(resolve => setTimeout(resolve, 40)); }); store.navigation.dispose(); dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
  }
});
