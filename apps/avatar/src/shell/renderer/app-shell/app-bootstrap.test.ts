import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAvatarStore } from './app-store.js';

const createDriverMock = vi.hoisted(() => vi.fn());
vi.mock('../sdk/SdkDriver.js', () => ({ SdkDriver: createDriverMock }));
vi.mock('./app-bootstrap-helpers.js', async (original) => ({
  ...await original<typeof import('./app-bootstrap-helpers.js')>(),
  installAvatarRuntimeBridge: () => ({ installed: false, reason: 'standard-host-preload-required' }),
}));

describe('bootstrapAvatar', () => {
  beforeEach(() => {
    useAvatarStore.setState(useAvatarStore.getInitialState(), true);
    createDriverMock.mockClear();
  });
  it('fails closed before any renderer account, grant, Realm, or agent bootstrap', async () => {
    const { bootstrapAvatar } = await import('./app-bootstrap.js');

    const handle = await bootstrapAvatar();

    expect(createDriverMock).not.toHaveBeenCalled();
    expect(handle.driver).toBeNull();
    expect(useAvatarStore.getState().runtime.binding).toEqual({
      status: 'unavailable',
      reason: 'desktop_supervisor_bridge_unavailable',
      reasonCode: 'PROTECTED_ORIGIN_ROLE_MISMATCH',
      accountReasonCode: null,
      actionHint: 'launch_avatar_from_desktop_supervisor',
      stage: 'protected_launch_session',
      source: 'runtime',
      retryable: false,
    });
    expect(useAvatarStore.getState().driver.status).toBe('stopped');
  });
});
