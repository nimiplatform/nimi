import { createNimiLocalAppClient, type NimiLocalAppClient } from '@nimiplatform/sdk/app';
import { createNimiError } from '@nimiplatform/sdk/types';
import { createNimiAppSession } from './app-session.js';
import { createNimiLocalAppStandardShellSurface, openDesktopIntent } from './renderer-bridge.js';
import type { NimiAppSession } from './types.js';

// @nimi-authority: rule.nimi.sdks.feature-clients.r040
export function createDesktopNimiAppSession(): NimiAppSession<NimiLocalAppClient> {
  const client = createNimiLocalAppClient({
    standardShell: createNimiLocalAppStandardShellSurface(),
  });
  const session = createNimiAppSession({
    kind: 'desktop',
    client,
    async openAccountOwner() {
      const result = await openDesktopIntent({
        intent: { kind: 'open-settings', section: 'profile' },
      });
      if (result.status !== 'accepted') {
        throw createNimiError({
          message: 'Open Nimi Home to manage your account.',
          reasonCode: result.reasonCode,
          source: 'sdk',
        });
      }
    },
  });
  const focus = () => {
    void session.recheck();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', focus);
  }
  return Object.freeze({
    ...session,
    dispose() {
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', focus);
      }
      session.dispose();
    },
  });
}
