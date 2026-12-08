import { useEffect } from 'react';
import { hasElectronInvoke } from '@nimiplatform/kit/shell/renderer/bridge';
import { logRendererEvent } from '@nimiplatform/kit/telemetry';
import { useAppStore } from '../../app-shell/providers/app-store.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { launchInstalledApp, listInstalledAppRuns } from '../apps/apps-installed-bridge.js';
import { createHomeRemoteWakeSubscriber } from './home-remote-wake-subscriber.js';

export function HomeRemoteWakeObserver() {
  const sdk = useDesktopRendererSdk();
  const authStatus = useAppStore((state) => state.auth.status);
  const accountId = useAppStore((state) => String(state.auth.user?.id ?? '').trim());
  const realmEnvironmentId = useAppStore((state) => String(state.auth.user?.realmEnvironmentId ?? '').trim());
  const authorizationRevision = useAppStore((state) => state.auth.authorizationRevision);

  const signedIn = (authStatus === 'authenticated' || authStatus === 'refresh-pending')
    && Boolean(accountId && realmEnvironmentId);
  const nativeEnabled = hasElectronInvoke();

  useEffect(() => {
    if (!nativeEnabled || !signedIn) return;
    let remoteAccess;
    try {
      remoteAccess = sdk.accountProduct().remoteAccess;
    } catch {
      return;
    }
    const subscriber = createHomeRemoteWakeSubscriber({
      remoteAccess,
      listInstalledAppRuns,
      launchInstalledApp,
      onError: (stage, error) => {
        logRendererEvent({
          level: 'warn',
          area: 'remote-access',
          message: `action:remote-wake:${stage}-failed`,
          details: {
            error: error instanceof Error ? error.message : String(error ?? ''),
          },
        });
      },
    });
    subscriber.start();
    return () => {
      subscriber.stop();
    };
  }, [accountId, authorizationRevision, nativeEnabled, realmEnvironmentId, sdk, signedIn]);

  return null;
}
