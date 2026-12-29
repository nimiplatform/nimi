import { act, StrictMode, useCallback, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, MemoryRouter, RouterProvider, useBlocker } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { AccountProfile } from '../src/auth/account-profile.js';
import { AccountPrivacy } from '../src/auth/account-privacy.js';
import { AccountSecurityControls } from '../src/auth/account-security-controls.js';
import { AccountFriends } from '../src/auth/account-friends.js';

const api = vi.hoisted(() => ({
  renderPreset: vi.fn(),
  upload: vi.fn(),
  cancelResourceUpload: vi.fn().mockResolvedValue({}),
  updateMe: vi.fn(),
  getMyHandleChangeEligibility: vi.fn(),
  getMySettings: vi.fn(),
  updateMySettings: vi.fn(),
  listMyAccountSessions: vi.fn(),
  revokeMyAccountSession: vi.fn(),
  terminateCurrentAccount: vi.fn(),
  friends: vi.fn(),
  requests: vi.fn(),
  blocked: vi.fn(),
  addFriendByHandle: vi.fn(),
}));

vi.mock('@nimiplatform/kit/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@nimiplatform/kit/ui')>(),
  renderAvatarMeshPresetFile: api.renderPreset,
}));
vi.mock('@nimiplatform/sdk/realm', async (importOriginal) => ({
  ...await importOriginal<typeof import('@nimiplatform/sdk/realm')>(),
  uploadNimiRealmResourceFile: api.upload,
  loadNimiRealmFriendListPage: api.friends,
  fetchNimiRealmPendingFriendRequests: api.requests,
  loadNimiRealmBlockedUserPage: api.blocked,
}));
vi.mock('../src/auth/browser-realm.js', async load => ({
  ...await load<typeof import('../src/auth/browser-realm.js')>(),
  createWebAccountRealm: () => ({
    account: api,
    resources: api,
    generated: api,
    social: api,
  }),
  createWebBrowserRealm: () => ({ generated: api }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }),
}));

let root: ReturnType<typeof createRoot>;
const renderErrors: unknown[] = [];
const host = document.createElement('div');
const settings = {
  profileVisibility: 'PUBLIC',
  friendRequestVisibility: 'PUBLIC',
  friendListVisibility: 'FRIENDS',
  onlineStatusVisibility: 'PUBLIC',
  dmVisibility: 'PUBLIC',
  socialVisibility: 'PRIVATE',
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  document.body.append(host);
  root = createRoot(host, { onCaughtError: error => { renderErrors.push(error); } });
  api.getMySettings.mockResolvedValue(settings);
  api.getMyHandleChangeEligibility.mockResolvedValue({ canChange: false });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  expect(renderErrors.splice(0)).toEqual([]);
});

async function mount(content: ReactNode) {
  await act(async () => root.render(
    <NimiThemeProvider scheme="dark" density="compact">
      <TooltipProvider>
        <MemoryRouter>{content}</MemoryRouter>
      </TooltipProvider>
    </NimiThemeProvider>,
  ));
}

function button(label: string, scope: ParentNode = host) {
  const target = [...scope.querySelectorAll('button')].find((node) => node.textContent === label);
  if (!target) throw new Error(`Missing button: ${label}`);
  return target;
}

async function mountDraft(
  page: 'profile' | 'privacy',
  user: Record<string, unknown>,
  onSaved: (user: Record<string, unknown>) => void,
  onDirty: (dirty: boolean) => void,
) {
  function DraftRoute() {
    const [dirty, setDirty] = useState(false);
    const blocker = useBlocker(dirty);
    const report = useCallback((value: boolean) => {
      setDirty(value);
      onDirty(value);
    }, []);
    if (page === 'privacy') return <AccountPrivacy accountId={String(user.id)} onDirty={report} blocker={blocker} />;
    return <AccountProfile user={user} onSaved={onSaved} onDirty={report} blocker={blocker} />;
  }
  const router = createMemoryRouter([
    { path: '/account/' + page, element: <DraftRoute /> },
    { path: '/account', element: <p>Home</p> },
    { path: '/account/apps', element: <p>Apps</p> },
    { path: '/account/' + (page === 'profile' ? 'privacy' : 'profile'), element: <p>Destination</p> },
  ], { initialEntries: ['/account/apps', '/account', '/account/' + page] });
  await act(async () => root.render(
    <StrictMode>
      <NimiThemeProvider scheme="dark" density="compact">
        <TooltipProvider><RouterProvider router={router} /></TooltipProvider>
      </NimiThemeProvider>
    </StrictMode>,
  ));
  return router;
}

function mountProfile(
  user: Record<string, unknown>,
  onSaved: (user: Record<string, unknown>) => void,
  onDirty: (dirty: boolean) => void,
) {
  return mountDraft('profile', user, onSaved, onDirty);
}

async function typeProfileInput(id: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}

const alice = { id: 'account', handle: 'alice', displayName: 'Alice' };

it.each(['tags', 'languages'])('protects pending %s on browser back and saves the uncommitted text once', async (field) => {
  const router = await mountProfile(alice, vi.fn(), vi.fn());
  const body = { [field]: ['fr'] };
  api.updateMe.mockResolvedValue({ ...alice, ...body });
  await typeProfileInput(`profile-${field}-field-input`, 'fr');
  await act(async () => router.navigate(-1));
  expect(router.state.location.pathname).toBe('/account/profile');
  expect(api.updateMe).not.toHaveBeenCalled();
  const arrivals = vi.fn();
  const unsubscribe = router.subscribe(({ location }) => { if (location.pathname === '/account') arrivals(); });
  await act(async () => button('Save and leave', document).click());
  unsubscribe();
  expect(api.updateMe).toHaveBeenCalledExactlyOnceWith({ path: {}, body });
  expect(router.state.location.pathname).toBe('/account');
  expect(arrivals).toHaveBeenCalledTimes(1);
});

it.each([['tags', 64], ['languages', 32]] as const)('cannot partially save a name alongside invalid %s', async (field, max) => {
  const router = await mountProfile(alice, vi.fn(), vi.fn());
  await typeProfileInput('profile-edit-name', 'Ada');
  const id = `profile-${field}-field-input`;
  const raw = 'a'.repeat(max + 1);
  const input = await typeProfileInput(id, raw);
  await act(async () => input.focus());
  await act(async () => input.blur());
  await act(async () => button('Save changes').click());
  expect(api.updateMe).not.toHaveBeenCalled();
  await act(async () => router.navigate(-1));
  expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('Save and leave');
  await act(async () => button('Keep editing', document).click());
  expect(input.value).toBe(raw);
  await typeProfileInput(id, 'fr');
  const body = { displayName: 'Ada', [field]: ['fr'] };
  api.updateMe.mockResolvedValue({ ...alice, ...body });
  await act(async () => button('Save changes').click());
  expect(api.updateMe).toHaveBeenCalledExactlyOnceWith({ path: {}, body });
  expect(input.value).toBe('');
});

it.each(['profile', 'privacy'] as const)('waits for a normal %s save before resuming a blocked navigation', async (page) => {
  const router = await mountDraft(page, alice, vi.fn(), vi.fn());
  const update = page === 'profile' ? api.updateMe : api.updateMySettings;
  let finish!: (result: unknown) => void;
  update.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  if (page === 'profile') await typeProfileInput('profile-edit-name', 'Ada');
  else await act(async () => button('Strict').click());
  await act(async () => button('Save changes').click());
  await act(async () => router.navigate('/account'));
  expect(router.state.location.pathname).toBe('/account/' + page);
  expect([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .filter((item) => !item.disabled && item.textContent?.includes('Discard'))).toHaveLength(0);
  await act(async () => finish(page === 'profile' ? { ...alice, displayName: 'Ada' } : settings));
  expect(router.state.location.pathname).toBe('/account');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(update).toHaveBeenCalledTimes(1);
});

it('does not resume navigation while a username change remains unsaved', async () => {
  api.getMyHandleChangeEligibility.mockResolvedValue({
    canChange: true, handle: 'alice', minLength: 3, maxLength: 16, pattern: '^[a-z]+$',
  });
  const router = await mountProfile(alice, vi.fn(), vi.fn());
  await act(async () => button('Change username').click());
  const username = host.querySelector<HTMLInputElement>('#ac-new-username-input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(username, 'x');
    username.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await typeProfileInput('profile-edit-name', 'Ada');
  let finish!: (result: unknown) => void;
  api.updateMe.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  await act(async () => button('Save changes').click());
  await act(async () => router.navigate('/account'));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => finish({ ...alice, displayName: 'Ada' }));
  expect(router.state.location.pathname).toBe('/account/profile');
  await act(async () => button('Keep editing', document).click());
  expect(username.value).toBe('x');
  expect(api.updateMe).toHaveBeenCalledExactlyOnceWith({ path: {}, body: { displayName: 'Ada' } });
});

it.each(['profile', 'privacy'] as const)('preserves the %s draft if a save fails during navigation', async (page) => {
  const router = await mountDraft(page, alice, vi.fn(), vi.fn());
  const update = page === 'profile' ? api.updateMe : api.updateMySettings;
  let fail!: (error: Error) => void;
  update.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  if (page === 'profile') await typeProfileInput('profile-edit-name', 'Ada');
  else await act(async () => button('Strict').click());
  await act(async () => button('Save changes').click());
  await act(async () => router.navigate('/account'));
  await act(async () => fail(new Error('Save failed')));
  expect(router.state.location.pathname).toBe('/account/' + page);
  await act(async () => button(page === 'profile' ? 'Continue editing' : 'Keep editing', document).click());
  expect(host.textContent).toContain('Save failed');
  if (page === 'profile') {
    expect(host.querySelector<HTMLInputElement>('[data-testid="profile-edit-name"]')!.value).toBe('Ada');
  } else {
    expect(button('No new requests').getAttribute('aria-checked')).toBe('true');
  }
  expect(update).toHaveBeenCalledTimes(1);
});

it('previews preset changes locally and uploads only the final dark avatar on explicit save', async () => {
  const user = { id: 'account', handle: 'alice', displayName: 'Alice', city: 'Paris', countryCode: 'FR' };
  const saved = vi.fn();
  api.renderPreset.mockResolvedValue(new File(['avatar'], 'avatar.png', { type: 'image/png' }));
  api.upload.mockResolvedValue({ resourceId: 'avatar', session: { requestId:'upload-avatar' } });
  api.updateMe.mockResolvedValue(user);
  await mountProfile(user, saved, vi.fn());
  const preset = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="profile-avatar-preset-${id}"]`)!;
  await act(async () => preset('rose').click());
  await act(async () => preset('mint').click());
  const preview = host.querySelector('[data-testid="profile-live-preview"]')!;
  expect(preview.textContent).toContain('Paris, France');
  expect(preview.querySelector('[data-nimi-avatar-mesh]')?.getAttribute('data-nimi-avatar-mesh')).toBe('mint');
  expect(api.renderPreset).not.toHaveBeenCalled();
  expect(api.upload).not.toHaveBeenCalled();
  await act(async () => button('Save changes').click());
  expect(api.renderPreset).toHaveBeenCalledExactlyOnceWith({ name: 'Alice', paletteId: 'mint', scheme: 'dark' });
  expect(api.upload).toHaveBeenCalledTimes(1);
  expect(api.upload.mock.calls[0]?.[1]).toMatchObject({
    destination: { kind: 'profile', objectId: 'account', purpose: 'avatar' }, deliveryAccess: 'PUBLIC',
  });
  expect(api.updateMe).toHaveBeenCalledExactlyOnceWith({ path: {}, body: { avatarResourceId: 'avatar' } });
  expect(saved).toHaveBeenCalledWith(user);
});

it('checks current profile visibility before uploading and keeps the draft if that check fails', async () => {
  await mountProfile(alice, vi.fn(), vi.fn());
  api.renderPreset.mockResolvedValue(new File(['avatar'], 'avatar.png', { type: 'image/png' }));
  api.upload.mockResolvedValue({ resourceId: 'avatar', session: { requestId: 'upload-avatar' } });
  api.updateMe.mockResolvedValue({ ...alice, avatarResourceId: 'avatar' });
  api.getMySettings.mockRejectedValueOnce(new Error('Privacy unavailable'))
    .mockResolvedValueOnce({ ...settings, profileVisibility: 'FRIENDS' });
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="profile-avatar-preset-rose"]')!.click());
  await act(async () => button('Save changes').click());
  expect(api.upload).not.toHaveBeenCalled();
  expect(api.updateMe).not.toHaveBeenCalled();
  await act(async () => button('Save changes').click());
  expect(api.upload).toHaveBeenCalledTimes(1);
  expect(api.upload.mock.calls[0]?.[1].deliveryAccess).toBe('SIGNED');
  expect(api.updateMe).toHaveBeenCalledExactlyOnceWith({ path: {}, body: { avatarResourceId: 'avatar' } });
});

it('abandons the pending upload on explicit discard and leaves a failed save available for review', async () => {
  const user = { id:'account', handle:'alice', displayName:'Alice', avatarResourceId:'saved' };
  api.renderPreset.mockResolvedValue(new File(['png'], 'photo.png', {type:'image/png'}));
  api.upload.mockResolvedValue({resourceId:'draft',session:{requestId:'draft-request'}});
  api.updateMe.mockRejectedValueOnce(new Error('Save not confirmed'));
  api.cancelResourceUpload.mockResolvedValue({ id:'draft', deliveryStatus:{ upload:{requestId:'draft-request',state:'CANCELED'} } });
  await mountProfile(user,vi.fn(),vi.fn());
  await act(async()=>host.querySelector<HTMLButtonElement>('[data-testid="profile-avatar-preset-rose"]')!.click());
  await act(async()=>button('Save changes').click());
  expect(api.cancelResourceUpload).not.toHaveBeenCalled();
  await act(async()=>button('Discard changes').click());
  await act(async()=>button('Discard changes',document.querySelector('[role="dialog"]')!).click());
  expect(api.cancelResourceUpload).toHaveBeenCalledExactlyOnceWith(
    { path: { resourceId: 'draft' }, body: { requestId: 'draft-request' } },
    { signal: expect.any(AbortSignal) },
  );
});

it('previews optional details, enforces chip limits and saves only changed profile fields', async () => {
  const user = {
    id: 'account', handle: 'alice', displayName: 'Alice', gender: 'FEMALE',
    languages: ['en'], tags: ['art'], bio: '  Unchanged  ', countryCode: 'FR',
  };
  const dirty = vi.fn();
  const saved = vi.fn();
  const changes = { gender: 'NONBINARY', languages: ['en', 'zh'], tags: ['books', 'coffee'] };
  api.updateMe.mockResolvedValue({ ...user, ...changes });
  await mountProfile(user, saved, dirty);
  expect(dirty).toHaveBeenLastCalledWith(false);
  const gender = host.querySelector<HTMLButtonElement>('button[aria-label="Gender"]')!;
  expect(gender.textContent).toContain('Female');
  await act(async () => {
    gender.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
  });
  expect(gender.textContent).toContain('Nonbinary');
  const language = host.querySelector<HTMLInputElement>('[data-testid="profile-languages-field-input"]')!;
  await act(async () => language.focus());
  await act(async () => {
    language.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  await act(async () => {
    language.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const tag = host.querySelector<HTMLInputElement>('[data-testid="profile-tags-field-input"]')!;
  const typeTag = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(tag, value);
    tag.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove art"]')!.click());
  await typeTag('x'.repeat(65) + ',');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('64 characters');
  await typeTag('books，books、coffee,');
  const preview = host.querySelector('[data-testid="profile-live-preview"]')!;
  expect(preview.textContent).toContain('Chinese');
  expect(preview.textContent).toContain('coffee');
  expect(preview.textContent).not.toContain('art');
  expect(dirty).toHaveBeenLastCalledWith(true);
  expect(api.updateMe).not.toHaveBeenCalled();
  await act(async () => button('Save changes').click());
  expect(api.updateMe).toHaveBeenCalledExactlyOnceWith({ path: {}, body: changes });
  expect(saved).toHaveBeenCalledWith({ ...user, ...changes });
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it.each(['avatar', null])('confirms and saves photo removal with resource ID %s', async (avatarResourceId) => {
  const user = {
    id: 'account', handle: 'alice', displayName: 'Alice', avatarUrl: 'https://example.test/alice.png',
    avatarResourceId, tags: ['books'],
  };
  const dirty = vi.fn();
  const saved = vi.fn();
  const removal = { avatarUrl: null, avatarResourceId: null };
  api.updateMe.mockResolvedValue({ ...user, ...removal });
  await mountProfile(user, saved, dirty);
  const remove = () => [...host.querySelectorAll('button')].find((node) => node.textContent === 'Remove photo');
  const confirm = async (label: string) => act(async () => {
    const actions = document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button');
    [...actions].find((node) => node.textContent === label)!.click();
  });
  await act(async () => button('Remove photo').click());
  expect(remove()).toBeDefined();
  expect(dirty).toHaveBeenLastCalledWith(false);
  await confirm('Remove photo');
  expect(remove()).toBeUndefined();
  expect(host.querySelector('[data-testid="profile-live-preview"] [data-nimi-avatar-mesh]')).not.toBeNull();
  expect(dirty).toHaveBeenLastCalledWith(true);
  await act(async () => button('Discard changes').click());
  await confirm('Discard changes');
  expect(remove()).toBeDefined();
  expect(dirty).toHaveBeenLastCalledWith(false);
  await act(async () => button('Remove photo').click());
  await confirm('Remove photo');
  expect(api.updateMe).not.toHaveBeenCalled();
  await act(async () => button('Save changes').click());
  expect(api.updateMe).toHaveBeenCalledExactlyOnceWith({ path: {}, body: { avatarResourceId: null } });
  expect(api.upload).not.toHaveBeenCalled();
  expect(saved).toHaveBeenCalledWith({ ...user, ...removal });
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it('keeps a failed cancellation visible on discard and leave without repeating the request', async () => {
  const user = { id: 'account', handle: 'alice', displayName: 'Alice' };
  const router = await mountProfile(user, vi.fn(), vi.fn());
  api.renderPreset.mockResolvedValue(new File(['avatar'], 'avatar.png', { type: 'image/png' }));
  api.upload.mockResolvedValue({ resourceId: 'temp', session: { requestId: 'temp-request' } });
  api.updateMe.mockRejectedValueOnce(new Error('Save failed'));
  api.cancelResourceUpload.mockRejectedValueOnce(new Error('offline'));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="profile-avatar-preset-rose"]')!.click());
  await act(async () => button('Save changes').click());
  const leave = () => act(async () => host.querySelector<HTMLAnchorElement>('a[href="/account/privacy"]')!.click());
  await leave();
  await act(async () => button('Discard and leave', document).click());
  expect(router.state.location.pathname).toBe('/account/profile');
  expect(host.textContent).toContain('Cancellation was not confirmed');
  await leave();
  expect(router.state.location.pathname).toBe('/account/privacy');
  expect(api.cancelResourceUpload).toHaveBeenCalledTimes(1);
});

it('blocks profile departure until the chosen save succeeds and keeps the uploaded preset after an error', async () => {
  const user = { id: 'account', handle: 'alice', displayName: 'Alice' };
  const saved = vi.fn();
  const router = await mountProfile(user, saved, vi.fn());
  const leave = () => act(async () => host.querySelector<HTMLAnchorElement>('a[href="/account/privacy"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="profile-avatar-preset-rose"]')!.click());
  const name = host.querySelector<HTMLInputElement>('[data-testid="profile-edit-name"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Ada');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await leave();
  expect(router.state.location.pathname).toBe('/account/profile');
  expect(button('Discard and leave', document)).toBeTruthy();
  await act(async () => button('Continue editing', document).click());
  expect(name.value).toBe('Ada');
  await leave();
  expect(api.upload).not.toHaveBeenCalled();
  expect(api.updateMe).not.toHaveBeenCalled();
  const changes = { displayName: 'Ada', avatarResourceId: 'rose' };
  api.renderPreset.mockResolvedValue(new File(['avatar'], 'avatar.png', { type: 'image/png' }));
  api.upload.mockResolvedValue({ resourceId: 'rose', session: { requestId:'upload-rose' } });
  api.updateMe.mockRejectedValueOnce(new Error('Save failed')).mockResolvedValueOnce({ ...user, ...changes });
  await act(async () => button('Save and leave', document).click());
  expect(router.state.location.pathname).toBe('/account/profile');
  expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('Save failed');
  expect(saved).not.toHaveBeenCalled();
  await act(async () => button('Save and leave', document).click());
  expect(api.upload).toHaveBeenCalledTimes(1);
  expect(api.updateMe).toHaveBeenCalledTimes(2);
  expect(api.updateMe).toHaveBeenLastCalledWith({ path: {}, body: changes });
  expect(saved).toHaveBeenCalledWith({ ...user, ...changes });
  expect(router.state.location.pathname).toBe('/account/privacy');
});

it.each(['unfinished username', 'invalid name'])('does not offer to save on leave for an %s', async (reason) => {
  api.getMyHandleChangeEligibility.mockResolvedValue({
    canChange: true, handle: 'alice', minLength: 3, maxLength: 16, pattern: '^[a-z]+$',
  });
  const router = await mountProfile({ id: 'account', handle: 'alice', displayName: 'Alice' }, vi.fn(), vi.fn());
  const name = host.querySelector<HTMLInputElement>('[data-testid="profile-edit-name"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, reason === 'invalid name' ? '' : 'Ada');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  if (reason === 'unfinished username') {
    await act(async () => button('Change username').click());
    const input = host.querySelector<HTMLInputElement>('#ac-new-username-input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'x');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  await act(async () => router.navigate('/account/privacy'));
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).not.toContain('Save and leave');
  expect(router.state.location.pathname).toBe('/account/profile');
  await act(async () => button('Discard changes', dialog).click());
  expect(router.state.location.pathname).toBe('/account/privacy');
  expect(api.updateMe).not.toHaveBeenCalled();
});

it('allows keyboard privacy changes, discards drafts, and submits only changed fields', async () => {
  const dirty = vi.fn();
  api.updateMySettings.mockResolvedValue({ ...settings, profileVisibility: 'FRIENDS' });
  await mountDraft('privacy', alice, vi.fn(), dirty);
  await act(async () => button('Strict').click());
  expect(dirty).toHaveBeenLastCalledWith(true);
  expect(button('No new requests').getAttribute('aria-checked')).toBe('true');
  expect(api.updateMySettings).not.toHaveBeenCalled();
  await act(async () => button('Cancel').click());
  expect(button('Open').getAttribute('aria-checked')).toBe('true');
  const row = host.querySelector('[aria-label="Profile Visibility"]')!;
  await act(async () => {
    button('Public', row).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  expect(document.activeElement).toBe(button('Friends', row));
  expect(api.updateMySettings).not.toHaveBeenCalled();
  await act(async () => button('Save changes').click());
  expect(api.updateMySettings).toHaveBeenCalledExactlyOnceWith({ path: {}, body: { profileVisibility: 'FRIENDS' } });
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it('shows the current browser first, distinguishes verification time, and confirms before sign-out', async () => {
  const other = { id: 'other', current: false, createdAt: '2026-01-01T02:03:00Z' };
  const current = { ...other, id: 'self', current: true, authenticatedAt: '2026-01-02T02:03:00Z' };
  api.listMyAccountSessions.mockResolvedValue({ items: [other, current] });
  api.revokeMyAccountSession.mockResolvedValue({ currentRevoked: false });
  await mount(
    <AccountSecurityControls
      section="sessions" accountId="account" onDeleted={vi.fn()}
      onSignedOut={vi.fn()} onVerifyAgain={vi.fn()}
    />,
  );
  const rows = host.querySelectorAll('li');
  expect(rows[0]?.textContent).toContain('AccountSecurity.current');
  expect(rows[0]?.textContent).toContain('AccountSecurity.created');
  expect(rows[0]?.textContent).toContain('AccountSecurity.verified');
  await act(async () => button('Sign out of this browser').click());
  await act(async () => button('AccountSecurity.cancel', document).click());
  expect(api.revokeMyAccountSession).not.toHaveBeenCalled();
  await act(async () => button('AccountSecurity.revoke').click());
  await act(async () => button('AccountSecurity.confirm', document).click());
  expect(api.revokeMyAccountSession).toHaveBeenCalledExactlyOnceWith({
    path: { sessionId: 'other' }, body: { expectedAccountId: 'account' },
  });
});

it('localizes session read failures and lets the owner retry without signing out', async () => {
  api.listMyAccountSessions
    .mockRejectedValueOnce(new Error('untranslated service error'))
    .mockResolvedValue({ items: [] });
  await mount(
    <AccountSecurityControls
      section="sessions" accountId="account" onDeleted={vi.fn()}
      onSignedOut={vi.fn()} onVerifyAgain={vi.fn()}
    />,
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('We couldn’t load this. Try again.');
  await act(async () => button('AccountSecurity.retry').click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(api.revokeMyAccountSession).not.toHaveBeenCalled();
});

it('keeps account deletion gated by an explicit acknowledgement after review', async () => {
  api.listMyAccountSessions.mockResolvedValue({ items: [], recentAuthentication: true });
  await mount(
    <AccountSecurityControls
      section="delete" accountId="account" onDeleted={vi.fn()}
      onSignedOut={vi.fn()} onVerifyAgain={vi.fn()}
    />,
  );
  await act(async () => button('AccountSecurity.deleteStart').click());
  expect(button('AccountSecurity.deleteFinal').disabled).toBe(true);
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(button('AccountSecurity.deleteFinal').disabled).toBe(false);
  expect(api.terminateCurrentAccount).not.toHaveBeenCalled();
});

async function edit(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('keeps an add-friend draft across request tabs, guards bare @, and restores focus on close', async () => {
  const empty = { items: [], total: 0, nextCursor: null };
  api.friends.mockResolvedValue(empty);
  api.requests.mockResolvedValue(empty);
  api.blocked.mockResolvedValue(empty);
  await mount(<AccountFriends accountId="account" myHandle="alice" onRequestsChanged={vi.fn()} />);
  await act(async () => host.querySelector<HTMLButtonElement>('header button')!.click());
  const username = host.querySelector<HTMLInputElement>('input[autocomplete="off"]')!;
  expect(document.activeElement).toBe(username);
  expect(username.maxLength).toBe(40);
  expect(host.textContent).toContain('@alice');
  await edit(username, '@');
  expect(button('Send friend request').disabled).toBe(true);
  await act(async () => username.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(api.addFriendByHandle).not.toHaveBeenCalled();
  await edit(username, '@bob');
  const note = host.querySelector('textarea')!;
  expect(note.maxLength).toBe(200);
  await edit(note, 'Hello');
  expect(host.textContent).toContain('5/200');
  const tab = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="contacts-manage-tab-${id}"]`)!;
  await act(async () => tab('requests').click());
  expect(host.textContent).toContain('No pending requests received.');
  await act(async () => button('Sent').click());
  expect(host.textContent).toContain('No pending requests sent.');
  await act(async () => tab('blocked').click());
  expect(host.textContent).toContain('No blocked accounts.');
  expect(tab('blocked').textContent).toContain('0');
  await act(async () => tab('add').click());
  expect(host.querySelector('textarea')?.value).toBe('Hello');
  expect(document.activeElement).toBe(username);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contacts-manage-back"]')!.click());
  expect(document.activeElement).toBe(host.querySelector('header button'));
  expect(api.addFriendByHandle).not.toHaveBeenCalled();
});

it('searches friends as the query changes, clears with Escape, and prefills an unmatched username', async () => {
  const items = [{ id: 'one', handle: 'alice', displayName: 'Alice', isDeleted: false }];
  api.friends.mockImplementation(async (_realm, { query }) => ({
    items: query ? [] : items, total: query ? 0 : 1, nextCursor: null,
  }));
  await mount(<AccountFriends accountId="account" onRequestsChanged={vi.fn()} />);
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await edit(search, '  @bob ');
  expect(api.friends).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ query: '@bob', limit: 20 }));
  expect(host.textContent).toContain('Add @bob by username');
  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
  });
  expect(search.value).toBe('');
  expect(host.textContent).toContain('Alice');
  await edit(search, 'two words');
  expect(host.textContent).not.toContain('by username');
  await edit(search, 'user');
  await act(async () => button('Add @user by username').click());
  expect(host.querySelector<HTMLInputElement>('input[autocomplete="off"]')?.value).toBe('@user');
  expect(api.addFriendByHandle).not.toHaveBeenCalled();
});
