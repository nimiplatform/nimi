import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import type { JsonObject } from '@nimiplatform/sdk/types';
import type { NimiRealmResourceUploadApi, RealmModel } from '@nimiplatform/sdk/realm';
import { toHumanProfileData } from '../src/shell/renderer/features/profile/profile-model.js';

const publicSettings = {
  profileVisibility: 'PUBLIC', friendRequestVisibility: 'PUBLIC', friendListVisibility: 'PUBLIC',
  onlineStatusVisibility: 'PUBLIC', dmVisibility: 'PUBLIC',
};

test('public profile editor', async (t) => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  class Observer { observe() {} unobserve() {} disconnect() {} }
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    Element: dom.window.Element,
    HTMLFormElement: dom.window.HTMLFormElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    getComputedStyle: dom.window.getComputedStyle,
    ResizeObserver: Observer,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { createRoot } = await import('react-dom/client');
  const { NimiThemeProvider } = await import('@nimiplatform/kit/ui');
  const { initI18n, changeLocale, productionDesktopI18n } = await import('../src/shell/renderer/i18n/index.js');
  const { DesktopI18nResourceProvider } = await import('../src/shell/renderer/i18n/i18n-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { PublicProfileEditor } = await import('../src/shell/renderer/features/profile/public-profile-editor.js');
  await initI18n();
  await changeLocale('en');
  const store = createAppStore();
  await store.navigation.push({ id: 'settings', settingsSection: 'profile' });
  const profile = toHumanProfileData({
    id: 'alice',
    handle: 'alice',
    displayName: 'Alice',
    bio: 'Saved bio',
    city: 'Paris',
    countryCode: 'FR',
    languages: ['en', 'zh'],
    tags: ['design'],
  });
  const updates: JsonObject[] = [];
  let fail = true;
  const root = createRoot(dom.window.document.getElementById('root')!);
  const render = (content: React.ReactNode) => root.render(<NimiThemeProvider scheme="dark">{content}</NimiThemeProvider>);
  const button = (text: string) => [...dom.window.document.querySelectorAll('button')]
    .find((element) => element.textContent?.trim() === text) as HTMLButtonElement | undefined;
  const buttonInDialog = (text: string) => [...dom.window.document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find((element) => element.textContent?.trim() === text);
  const bio = () => dom.window.document.querySelector('textarea')!;
  const typeBio = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(bio(), value);
      bio().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  try {
    await t.test('the draft requires explicit save, shows localized preview, and survives failure and controlled departure', async () => {
      const copied: string[] = [];
      let webHandoffCount = 0;
      await act(async () => {
        render(
          <AppStoreProvider store={store}>
            <DesktopI18nResourceProvider resource={productionDesktopI18n}>
              <DesktopMotionProvider>
                <PublicProfileEditor
                  profile={profile}
                  profileVisibility="FRIENDS"
                  onCopyHandle={async (handle) => { copied.push(handle); }}
                  onManageUsernameInWeb={async () => { webHandoffCount += 1; }}
                  onUploadAvatar={async () => { throw new Error('Upload not exercised'); }}
                  onSave={async (patch) => {
                    updates.push(patch);
                    if (fail) throw new Error('Could not save');
                    return { ...profile, bio: String(patch.bio ?? profile.bio) };
                  }}
                />
              </DesktopMotionProvider>
            </DesktopI18nResourceProvider>
          </AppStoreProvider>,
        );
      });

      // Clean state: no dirty bar, read-only handle display (not an <input>)
      assert.equal(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'), null);
      assert.equal(dom.window.document.querySelector('[data-testid="profile-readonly-handle"]')?.textContent, '@alice');
      assert.equal([...dom.window.document.querySelectorAll('input')].some((input) => input.value === '@alice'), false);

      // Copy handle & Web account handoff work cleanly without polluting draft
      const copyHandleButton = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="profile-copy-username"]')!;
      assert.ok(copyHandleButton, 'copy username button must exist');
      assert.equal(copyHandleButton.textContent?.trim(), '', 'copy username button must be icon-only without visible text');
      assert.equal(copyHandleButton.getAttribute('aria-label'), 'Copy username');
      await act(async () => { copyHandleButton.click(); });
      assert.deepEqual(copied, ['@alice']);
      assert.equal(copyHandleButton.getAttribute('aria-label'), 'Username copied');
      await act(async () => { button('Change in Web account')!.click(); });
      assert.equal(webHandoffCount, 1);

      // Edit bio -> no autosave, dirty bar appears with exact field summary
      await typeBio('Unsaved draft');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 750)); });
      assert.equal(updates.length, 0, 'public changes must not autosave');
      assert.ok(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'));

      // Draft preview shows localized country ("France") and localized languages without hardcoded Chinese punctuation
      await act(async () => { button('Preview')!.click(); });
      const previewText = dom.window.document.querySelector('[data-testid="profile-draft-preview"]')!.textContent!;
      assert.match(previewText, /Unsaved draft/);
      assert.match(previewText, /Paris, France/);
      assert.doesNotMatch(previewText, /、/);
      const previewCopy = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="profile-draft-preview"] [data-testid="profile-copy-username"]')!;
      assert.equal(previewCopy.textContent, '');
      await act(async () => { previewCopy.click(); });
      assert.deepEqual(copied, ['@alice', '@alice']);
      await act(async () => { button('Continue editing')!.click(); });
      assert.equal(bio().value, 'Unsaved draft');

      // Failed save preserves unsaved input and exposes error
      await act(async () => { button('Save profile')!.click(); });
      assert.deepEqual(updates, [{ bio: 'Unsaved draft' }]);
      assert.equal(bio().value, 'Unsaved draft');
      assert.match(dom.window.document.body.textContent!, /Could not save/);

      // Controlled departure guards unsaved changes
      let leave!: ReturnType<typeof store.navigation.push>;
      await act(async () => {
        leave = store.navigation.push({ id: 'home' });
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      assert.equal(updates.length, 1, 'navigation must not publish the draft automatically');
      assert.ok(button('Save and leave'));
      const continueButtons = [...dom.window.document.querySelectorAll('button')]
        .filter((element) => element.textContent?.trim() === 'Continue editing');
      await act(async () => { continueButtons.at(-1)!.click(); await leave; });
      assert.equal(store.navigation.getSnapshot().current.destination.id, 'settings');
      assert.equal(bio().value, 'Unsaved draft');

      // Successful save hides dirty bar; discard returns to latest saved owner profile
      fail = false;
      await act(async () => { button('Save profile')!.click(); });
      assert.equal(updates.length, 2);
      assert.equal(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'), null);

      // Chip tag input adds via Enter and updates dirty patch cleanly
      const tagInput = dom.window.document.querySelector<HTMLInputElement>('[data-testid="profile-tags-field-input"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(tagInput, 'worldbuilder');
        tagInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await act(async () => {
        tagInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      assert.match(dom.window.document.querySelector('[data-testid="profile-tags-field"]')!.textContent!, /worldbuilder/);

      await act(async () => { button('Discard changes')!.click(); });
      assert.match(dom.window.document.querySelector('[data-testid="profile-tags-field"]')!.textContent!, /worldbuilder/, 'discard requires confirmation before reverting');
      const confirmDiscard = buttonInDialog('Discard changes');
      assert.ok(confirmDiscard);
      await act(async () => { confirmDiscard.click(); });
      assert.equal(bio().value, 'Unsaved draft', 'discard returns to the latest saved owner profile');
      assert.doesNotMatch(dom.window.document.querySelector('[data-testid="profile-tags-field"]')!.textContent!, /worldbuilder/);
    });

    await t.test('uncommitted chips block navigation, survive correction and never allow a partial save', async () => {
      const input = dom.window.document.querySelector<HTMLInputElement>('[data-testid="profile-tags-field-input"]')!;
      const enter = (text: string) => act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, text);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      const calls = updates.length;
      let leave!: ReturnType<typeof store.navigation.push>;
      await enter('travel');
      await act(async () => { leave = store.navigation.push({ id: 'home' }); });
      assert.ok(buttonInDialog('Save and leave'));
      await act(async () => { buttonInDialog('Continue editing')!.click(); await leave; });
      assert.equal(input.value, 'travel');
      await typeBio('Edited bio');
      const overLimit = 'x'.repeat(65);
      await enter(overLimit);
      assert.equal(button('Save profile')!.disabled, true);
      await act(async () => { leave = store.navigation.push({ id: 'home' }); });
      assert.ok(buttonInDialog('Discard and leave'));
      assert.equal(buttonInDialog('Save and leave'), undefined);
      await act(async () => { buttonInDialog('Continue editing')!.click(); await leave; });
      assert.equal(input.value, overLimit);
      assert.equal(updates.length, calls);
      await enter('travel');
      await act(async () => { button('Save profile')!.click(); });
      assert.deepEqual(updates.at(-1), { bio: 'Edited bio', tags: ['design', 'travel'] });
      assert.equal(input.value, '');
    });

    await t.test('avatar colors preview locally and only the final choice uploads on explicit save', async () => {
      const renderedPresets: Array<{ name: string; paletteId: string; scheme?: string }> = [];
      const uploadedFiles: File[] = [];
      const savedPatches: JsonObject[] = [];
      const photo = 'button[aria-label="Change Photo"]';
      const photoImage = () => dom.window.document.querySelector<HTMLImageElement>(`${photo} img`);
      const mesh = (selector: string) => dom.window.document.querySelector(`${selector} [data-nimi-avatar-mesh]`)?.getAttribute('data-nimi-avatar-mesh');
      const preset = (id: string) => dom.window.document.querySelector<HTMLButtonElement>(`[data-testid="profile-avatar-preset-${id}"]`)!;
      await act(async () => {
        render(
          <AppStoreProvider store={store}>
            <DesktopI18nResourceProvider resource={productionDesktopI18n}>
              <DesktopMotionProvider>
                <PublicProfileEditor
                  profile={profile}
                  onRenderAvatarPreset={async (options) => {
                    renderedPresets.push(options);
                    return new File(['png-bytes'], `nimi-avatar-${options.paletteId}.png`, { type: 'image/png' });
                  }}
                  onUploadAvatar={async (file) => {
                    uploadedFiles.push(file);
                    if (file.name === 'nimi-avatar-rose.png') throw new Error('Upload unavailable');
                    return {
                      avatarUrl: `https://cdn.nimi.test/${file.name}`,
                      avatarResourceId: `res-${file.name}`,
                      avatarMedia: null,
                      cancel: async () => assert.fail('a saved or retryable preset must not be canceled'),
                    };
                  }}
                  onSave={async (patch) => {
                    savedPatches.push(patch);
                    if (savedPatches.length === 1) throw new Error('Could not save profile');
                    const resourceId = String(patch.avatarResourceId);
                    const url = `https://cdn.nimi.test/${resourceId}`;
                    return {
                      ...profile,
                      avatarUrl: url,
                      avatarResourceId: resourceId,
                      avatarMedia: {
                        resourceId, contentVersion: 'a'.repeat(64), publicationGeneration: 1, policyVersion: 'v1',
                        expiresAt: null, originalUrl: null, previewUrl: null, video: null,
                        images: [{ purpose: 'avatar', families: [{
                          mimeType: 'image/webp', sources: [{ url, width: 80, height: 80, mimeType: 'image/webp' }],
                        }] }],
                      },
                    };
                  }}
                />
              </DesktopMotionProvider>
            </DesktopI18nResourceProvider>
          </AppStoreProvider>,
        );
      });

      const originalColor = mesh(photo);
      assert.ok(originalColor, 'default avatar fallback must emit Scheme A mesh attribute');

      const presetButtons = dom.window.document.querySelectorAll('[data-testid="profile-avatar-preset-picker"] button');
      assert.equal(presetButtons.length, 8, 'must expose all 8 curated Scheme A default presets');

      await act(async () => { preset('rose').click(); });
      assert.equal(mesh(photo), 'rose');
      assert.equal(mesh('[data-testid="profile-live-preview"]'), 'rose');
      await act(async () => { button('Discard changes')!.click(); });
      await act(async () => { buttonInDialog('Discard changes')!.click(); });
      assert.equal(mesh(photo), originalColor);
      assert.equal(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'), null);

      await act(async () => { preset('sage').click(); });
      await act(async () => { preset('mint').click(); });
      assert.equal(preset('sage').getAttribute('aria-pressed'), 'false');
      assert.equal(preset('mint').getAttribute('aria-pressed'), 'true');
      assert.equal(mesh(photo), 'mint');
      assert.ok(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'));
      await act(async () => { button('Preview')!.click(); });
      assert.equal(mesh('[data-testid="profile-draft-preview"]'), 'mint');
      await act(async () => { button('Continue editing')!.click(); });
      assert.equal(mesh(photo), 'mint');
      assert.equal(renderedPresets.length, 0);
      assert.equal(uploadedFiles.length, 0);
      assert.equal(savedPatches.length, 0);

      await act(async () => { button('Save profile')!.click(); });
      assert.deepEqual(renderedPresets, [{ name: 'Alice', paletteId: 'mint', scheme: 'dark' }]);
      assert.equal(uploadedFiles.length, 1);
      assert.equal(uploadedFiles[0]!.name, 'nimi-avatar-mint.png');
      assert.match(dom.window.document.body.textContent!, /Could not save profile/);
      assert.equal(mesh(photo), 'mint');
      assert.equal(preset('mint').getAttribute('aria-pressed'), 'true');
      assert.ok(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'));

      await act(async () => { button('Save profile')!.click(); });
      assert.equal(uploadedFiles.length, 1, 'retry should reuse the uploaded image');
      const expectedPatch = { avatarResourceId: 'res-nimi-avatar-mint.png' };
      assert.deepEqual(savedPatches, [expectedPatch, expectedPatch]);
      assert.equal(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'), null);
      assert.match(photoImage()!.src, /mint/);
      await act(async () => { preset('mint').click(); });
      assert.equal(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'), null);

      await act(async () => { preset('rose').click(); });
      assert.equal(photoImage(), null, 'the saved delivery must not cover the new color');
      assert.equal(mesh(photo), 'rose');
      await act(async () => { button('Save profile')!.click(); });
      assert.equal(savedPatches.length, 2, 'failed upload must not submit the old photo');
      assert.match(dom.window.document.body.textContent!, /Upload unavailable/);
      assert.equal(mesh(photo), 'rose');
      await act(async () => { button('Discard changes')!.click(); });
      await act(async () => { buttonInDialog('Discard changes')!.click(); });
      assert.match(photoImage()!.src, /mint/);
      await act(async () => { photoImage()!.dispatchEvent(new dom.window.Event('error')); });
      await act(async () => { photoImage()!.dispatchEvent(new dom.window.Event('error')); });
      assert.equal(photoImage(), null);
      assert.equal(mesh(photo), 'mint', 'unavailable media keeps the saved preset color');

      await act(async () => { button('Remove photo')!.click(); });
      assert.equal(preset('mint').getAttribute('aria-pressed'), 'true', 'photo removal requires confirmation');
      await act(async () => { buttonInDialog('Remove photo')!.click(); });
      assert.equal(preset('mint').getAttribute('aria-pressed'), 'false');
      assert.equal(mesh(photo), originalColor);
      assert.ok(dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'));
    });

    await t.test('returning from Web account handoff refreshes profile handle without losing draft edits', async () => {
      const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
      const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
      const { RealmSocialDataProvider } = await import('../src/shell/renderer/features/social/data/realm-social-data-context.js');
      const { currentUserProfileQueryKey } = await import('../src/shell/renderer/features/profile/current-user-profile.js');
      const { ProfilePage } = await import('../src/shell/renderer/features/settings/settings-account-panel.js');
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
      store.setState({
        bootstrapReady: true,
        runtimeDefaults: { realm: { realmBaseUrl: 'https://realm.test' } } as never,
      });
      const project = (id: string) => store.getState().applyRuntimeAccountProjection({
        status: 'authenticated',
        user: { id, realmEnvironmentId: 'realm' },
        sequence: '1',
        reasonCode: 0,
        accountReasonCode: 0,
        authorizationRevision: id,
      });
      let currentHandle = 'alice';
      const openedPages: string[] = [];
      let focusListener: ((focused: boolean) => void) | null = null;
      queryClient.setQueryData(
        currentUserProfileQueryKey('https://realm.test', 'realm', 'alice', 'alice'),
        { id: 'alice', handle: 'alice', displayName: 'Alice', bio: 'Initial bio' },
      );
      const bindings = {
        app: {
          commands: {
            writeClipboardText: async () => {},
            openAccountManagement: async (page: string) => { openedPages.push(page); },
          },
          events: {
            subscribeWindowFocus: (listener: (focused: boolean) => void) => {
              focusListener = listener;
              return () => { focusListener = null; };
            },
            subscribeDocumentVisibility: () => () => {},
          },
        },
        sdk: {
          realm: () => ({
            account: { getMySettings: async () => publicSettings },
            resources: { createImageDirectUpload: async () => { throw Error('unexpected prepare'); } },
          }),
        },
      };
      const socialResource = {
        loadCurrentUser: async () => ({ id: 'alice', handle: currentHandle, displayName: 'Alice', bio: 'Initial bio' }),
        updateUserProfile: async () => { throw new Error('not called'); },
      };
      project('alice');
      await act(async () => {
        render(
          <AppStoreProvider store={store}>
            <DesktopI18nResourceProvider resource={productionDesktopI18n}>
              <DesktopMotionProvider>
                <DesktopRendererBindingProvider bindings={bindings as never}>
                  <QueryClientProvider client={queryClient}>
                    <RealmSocialDataProvider resource={socialResource as never}>
                      <ProfilePage />
                    </RealmSocialDataProvider>
                  </QueryClientProvider>
                </DesktopRendererBindingProvider>
              </DesktopMotionProvider>
            </DesktopI18nResourceProvider>
          </AppStoreProvider>,
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await typeBio('Local unsaved bio');
      await act(async () => { button('Change in Web account')!.click(); });
      assert.deepEqual(openedPages, ['profile']);

      // Simulate user changing handle on Web and switching focus back to Desktop
      currentHandle = 'alice_new';
      await act(async () => {
        focusListener?.(true);
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      assert.equal(dom.window.document.querySelector('[data-testid="profile-readonly-handle"]')?.textContent, '@alice_new');
      assert.equal(bio().value, 'Local unsaved bio', 'handle sync must not overwrite unsaved bio draft');
      await act(async () => {
        root.render(null);
        store.setState({ bootstrapReady: false, runtimeDefaults: null });
      });
      queryClient.clear();
    });

    await t.test('switching accounts during avatar hashing stops the settings upload before Realm preparation', async () => {
      const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
      const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
      const { RealmSocialDataProvider } = await import('../src/shell/renderer/features/social/data/realm-social-data-context.js');
      const { currentUserProfileQueryKey } = await import('../src/shell/renderer/features/profile/current-user-profile.js');
      const { ProfilePage } = await import('../src/shell/renderer/features/settings/settings-account-panel.js');
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
      const project = (id: string) => store.getState().applyRuntimeAccountProjection({
        status: 'authenticated',
        user: { id, realmEnvironmentId: 'realm' },
        sequence: '1',
        reasonCode: 0,
        accountReasonCode: 0,
        authorizationRevision: id,
      });
      for (const id of ['alice', 'bob']) {
        queryClient.setQueryData(currentUserProfileQueryKey('', 'realm', id, id), { id, handle: id, displayName: id });
      }
      let prepareCalls = 0;
      const bindings = {
        sdk: {
          realm: () => ({
            account: { getMySettings: async () => publicSettings },
            resources: {
              createImageDirectUpload: async () => {
                prepareCalls++;
                throw Error('unexpected prepare');
              },
            },
          }),
        },
      };
      project('alice');
      await act(async () => {
        render(
          <AppStoreProvider store={store}>
            <DesktopI18nResourceProvider resource={productionDesktopI18n}>
              <DesktopMotionProvider>
                <DesktopRendererBindingProvider bindings={bindings as never}>
                  <QueryClientProvider client={queryClient}>
                    <RealmSocialDataProvider resource={{} as never}>
                      <ProfilePage />
                    </RealmSocialDataProvider>
                  </QueryClientProvider>
                </DesktopRendererBindingProvider>
              </DesktopMotionProvider>
            </DesktopI18nResourceProvider>
          </AppStoreProvider>,
        );
      });
      let release!: (bytes: ArrayBuffer) => void;
      const file = new File(['image'], 'avatar.png', { type: 'image/png' });
      const chunk = new Promise<ArrayBuffer>((resolve) => { release = resolve; });
      let reading = false;
      Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer() { reading = true; return chunk; } }) });
      const input = dom.window.document.querySelector<HTMLInputElement>('input[type=file]')!;
      Object.defineProperty(input, 'files', { value: [file] });
      await act(async () => { input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
      assert.ok(reading);
      await act(async () => { project('bob'); release(new ArrayBuffer(file.size)); });
      assert.equal(prepareCalls, 0);
      await act(async () => { root.render(null); });
      queryClient.clear();
    });

    await t.test('profile uploads follow privacy edits and cancel only the exact unclaimed avatar on explicit abandonment', async (ctx) => {
      const { PrivacyPage } = await import('../src/shell/renderer/features/settings/settings-privacy-page.js');
      const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
      const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
      const { RealmSocialDataProvider } = await import('../src/shell/renderer/features/social/data/realm-social-data-context.js');
      const { currentUserProfileQueryKey } = await import('../src/shell/renderer/features/profile/current-user-profile.js');
      const { ProfilePage } = await import('../src/shell/renderer/features/settings/settings-account-panel.js');
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
      store.setState({
        bootstrapReady: true,
        runtimeDefaults: { realm: { realmBaseUrl: 'https://realm.test' } } as never,
      });
      store.getState().applyRuntimeAccountProjection({
        status: 'authenticated',
        user: { id: 'alice', realmEnvironmentId: 'realm' },
        sequence: '1',
        reasonCode: 0,
        accountReasonCode: 0,
        authorizationRevision: 'alice',
      });
      const owner = { id: 'alice', handle: 'alice', displayName: 'Alice',
        avatarResourceId: 'baseline', avatarUrl: 'https://img.example/baseline.png' };
      await store.navigation.push({ id: 'settings', settingsSection: 'profile' });
      queryClient.setQueryData(currentUserProfileQueryKey('https://realm.test', 'realm', 'alice', 'alice'), owner);
      const preparedBodies: RealmModel<'CreateMediaDirectUploadDto'>[] = [];
      const canceled: Array<{ path: { resourceId: string }; body: { requestId: string } }> = [];
      const saves: JsonObject[] = [];
      let unconfirmed = false;
      const receipt = (id: string, canceled = false): RealmModel<'ResourceUploadReceiptDto'> => {
        const request = preparedBodies[Number(id.slice(1)) - 1]!;
        const url = 'https://img.example/' + id + '.webp';
        return {
          id, controllerId: 'alice', controllerKind: 'ACCOUNT', worldId: null, sourceRef: null,
          resourceType: 'IMAGE', deliveryAccess: request.deliveryAccess!, width: 80, height: 80, durationSec: null,
          hashSha256: request.hashSha256, mimeType: request.mimeType, sizeBytes: request.sizeBytes,
          status: canceled ? 'DELETED' : 'READY', publicationGeneration: 1,
          deliveryStatus: {
            state: canceled ? 'REVOKING' : 'READY', failureCode: null, revocationNotBefore: null,
            upload: { state: canceled ? 'CANCELED' : 'COMMITTED', requestId: request.requestId,
              expectedHash: request.hashSha256, expectedMime: request.mimeType, expectedSize: request.sizeBytes,
              expiresAt: '2031-01-01T00:00:00.000Z' },
          },
          delivery: canceled ? null : {
            resourceId: id, contentVersion: request.hashSha256, publicationGeneration: 1, policyVersion: 'v1',
            expiresAt: null, originalUrl: null, previewUrl: null, video: null, images: [
              { purpose: 'avatar', families: [{ mimeType: 'image/webp',
                sources: [{ url, width: 80, height: 80, mimeType: 'image/webp' }] }] },
            ],
          },
        };
      };
      const resources: Pick<NimiRealmResourceUploadApi['resources'], 'createImageDirectUpload' | 'finalizeResource' | 'cancelResourceUpload'> = {
        async createImageDirectUpload({ body }) {
          if (body.label === 'failed.png') throw new Error('Upload unavailable');
          preparedBodies.push(body);
          return {
            resourceId: 'r' + preparedBodies.length, requestId: body.requestId, deliveryAccess: body.deliveryAccess!,
            resourceType: 'IMAGE', status: 'PENDING', uploadUrl: 'https://upload.example/avatar',
            transport: { method: 'PUT', bodyKind: 'BINARY', contentType: body.mimeType },
          };
        },
        async finalizeResource({ path }) { return receipt(path.resourceId); },
        async cancelResourceUpload(request, options) {
          assert.equal(options?.signal?.aborted, false);
          canceled.push(request);
          return receipt(request.path.resourceId, !unconfirmed);
        },
      };
      ctx.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
        assert.equal(url, 'https://upload.example/avatar');
        assert.equal(options.method, 'PUT');
        return new Response(null, { status: 200 });
      });
      let settings = publicSettings;
      let unavailable = false;
      let autosave: ((result: { ok: true }) => void) | undefined;
      const bindings = {
        clock: {
          schedule: (_delay: number, listener: typeof autosave) => {
            autosave = listener;
            return () => { autosave = undefined; };
          },
        },
        sdk: {
          realm: () => ({
            account: {
              getMySettings: async () => {
                if (unavailable) throw new Error('Privacy unavailable');
                return settings;
              },
              updateMySettings: async ({ body }: { body: Partial<typeof settings> }) => {
                settings = { ...settings, ...body };
                return settings;
              },
            },
            resources,
          }),
        },
      };
      const socialResource = {
        loadCurrentUser: async () => owner,
        updateUserProfile: async (patch: JsonObject) => {
          saves.push(patch);
          if (saves.length === 1) throw new Error('Profile conflict');
          return { ...owner, avatarResourceId: patch.avatarResourceId, avatarUrl: 'https://img.example/saved.png' };
        },
      };
      const renderPage = async (page: React.ReactNode) => act(async () => {
        render(
          <AppStoreProvider store={store}>
            <DesktopI18nResourceProvider resource={productionDesktopI18n}>
              <DesktopMotionProvider>
                <DesktopRendererBindingProvider bindings={bindings as never}>
                  <QueryClientProvider client={queryClient}>
                    <RealmSocialDataProvider resource={socialResource as never}>
                      {page}
                    </RealmSocialDataProvider>
                  </QueryClientProvider>
                </DesktopRendererBindingProvider>
              </DesktopMotionProvider>
            </DesktopI18nResourceProvider>
          </AppStoreProvider>,
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await renderPage(<ProfilePage />);
      const select = async (name: string) => {
        const input = dom.window.document.querySelector<HTMLInputElement>('input[type=file]')!;
        const file = new File(['png-bytes'], name, { type: 'image/png' });
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        await act(async () => {
          input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 40));
        });
      };
      const confirm = async (text: string) => {
        await act(async () => { button(text)!.click(); });
        await act(async () => { buttonInDialog(text)!.click(); });
      };
      const intent = (n: number) => ({ path: { resourceId: 'r' + n }, body: { requestId: preparedBodies[n - 1]!.requestId } });
      await select('nimi-avatar-rose.png');
      assert.equal(preparedBodies.length, 1);
      assert.equal(preparedBodies[0]!.deliveryAccess, 'PUBLIC');
      assert.deepEqual(preparedBodies[0]!.destination, { kind: 'profile', objectId: 'alice', purpose: 'avatar' });
      assert.equal(preparedBodies[0]!.label, 'nimi-avatar-rose.png');
      await select('failed.png');
      assert.deepEqual(canceled, []);
      await select('replacement.png');
      assert.deepEqual(canceled, [intent(1)]);
      await confirm('Discard changes');
      assert.deepEqual(canceled, [intent(1), intent(2)]);
      await renderPage(<PrivacyPage />);
      const strict = [...dom.window.document.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
        .find((button) => button.textContent === 'Strict')!;
      await act(async () => { strict.click(); });
      await act(async () => { autosave!({ ok: true }); });
      assert.equal(settings.profileVisibility, 'FRIENDS');
      await renderPage(<ProfilePage />);
      unavailable = true;
      await select('private-without-receipt.png');
      assert.equal(preparedBodies.length, 2, 'failed privacy refresh must not reuse an earlier PUBLIC choice');
      unavailable = false;
      await select('to-remove.png');
      assert.equal(preparedBodies[2]!.deliveryAccess, 'SIGNED');
      await confirm('Remove photo');
      await confirm('Discard changes');
      assert.deepEqual(canceled, [intent(1), intent(2), intent(3)]);
      await select('to-save.png');
      await act(async () => { button('Save profile')!.click(); });
      assert.match(dom.window.document.body.textContent!, /Profile conflict/);
      await act(async () => { button('Save profile')!.click(); });
      assert.deepEqual(saves, [{ avatarResourceId: 'r4' }, { avatarResourceId: 'r4' }]);
      await confirm('Remove photo');
      await confirm('Discard changes');
      assert.deepEqual(canceled, [intent(1), intent(2), intent(3)]);
      await select('unconfirmed.png');
      unconfirmed = true;
      await confirm('Discard changes');
      assert.match(dom.window.document.body.textContent!, /Cancellation did not complete/);
      unconfirmed = false;
      await select('before-leaving.png');
      let leave!: ReturnType<typeof store.navigation.push>;
      await act(async () => { leave = store.navigation.push({ id: 'home' }); });
      await act(async () => { buttonInDialog('Discard and leave')!.click(); await leave; });
      assert.equal(store.navigation.getSnapshot().current.destination.id, 'home');
      assert.deepEqual(canceled, [intent(1), intent(2), intent(3), intent(5), intent(6)]);
      await act(async () => { await store.navigation.push({ id: 'settings', settingsSection: 'profile' }); });
      await select('unconfirmed-on-leave.png');
      unconfirmed = true;
      await act(async () => { leave = store.navigation.push({ id: 'home' }); });
      await act(async () => { buttonInDialog('Discard and leave')!.click(); await leave; });
      assert.equal(store.navigation.getSnapshot().current.destination.id, 'settings');
      assert.ok(!dom.window.document.querySelector('[role="dialog"][aria-modal="true"]'));
      assert.ok(!dom.window.document.querySelector('[data-testid="profile-dirty-bar"]'));
      assert.match(dom.window.document.getElementById('root')!.textContent!, /Cancellation did not complete/);
      await act(async () => { await store.navigation.push({ id: 'home' }); });
      assert.equal(store.navigation.getSnapshot().current.destination.id, 'home');
      assert.deepEqual(canceled, [intent(1), intent(2), intent(3), intent(5), intent(6), intent(7)]);
      unconfirmed = false;
      await act(async () => { await store.navigation.push({ id: 'settings', settingsSection: 'profile' }); });
      await select('old-authorization.png');
      queryClient.setQueryData(currentUserProfileQueryKey('https://realm.test', 'realm', 'alice', 'new-authorization'), owner);
      await act(async () => {
        store.getState().applyRuntimeAccountProjection({
          status: 'authenticated', user: { id: 'alice', realmEnvironmentId: 'realm' }, sequence: '2',
          reasonCode: 0, accountReasonCode: 0, authorizationRevision: 'new-authorization',
        });
      });
      await confirm('Discard changes');
      assert.equal(canceled.length, 6, 'a new authorization cannot cancel an older upload');
      await act(async () => {
        root.render(null);
        store.setState({ bootstrapReady: false, runtimeDefaults: null });
      });
      queryClient.clear();
    });
  } finally {
    await act(async () => { root.unmount(); await new Promise((resolve) => setTimeout(resolve, 40)); });
    store.navigation.dispose();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
