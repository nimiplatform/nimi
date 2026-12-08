import { useSyncExternalStore } from 'react';
import type { NimiAppSession, NimiAppSessionSnapshot } from '@nimiplatform/app-shell';
import { createDesktopNimiAppSession } from '@nimiplatform/app-shell/runtime';
import type { NimiLocalAppClient } from '@nimiplatform/sdk/app';

// One platform-shell session lifetime. Account and operation authority stay in Home/Runtime.
let session: NimiAppSession<NimiLocalAppClient> | null = null;
export function getTargetAppSession(): NimiAppSession<NimiLocalAppClient> {
  session ??= createDesktopNimiAppSession();
  return session;
}

export function endTargetAppSession(current: NimiAppSession<NimiLocalAppClient>) {
  if (session === current) session = null;
  current.dispose();
}

export function useTargetAppSession(): {
  readonly session: NimiAppSession<NimiLocalAppClient>;
  readonly snapshot: NimiAppSessionSnapshot<NimiLocalAppClient>;
} {
  const current = getTargetAppSession();
  const snapshot = useSyncExternalStore(
    (onStoreChange) => current.subscribe(onStoreChange),
    () => current.getSnapshot(),
    () => current.getSnapshot(),
  );
  return { session: current, snapshot };
}
