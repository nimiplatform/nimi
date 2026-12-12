import { createMobileNimiAppSession, type NimiRemoteAppConfig } from '@nimiplatform/app-shell/mobile';
import { mountZhiyuRemote } from '../production/remote-entry.js';

declare const __NIMI_APP_MOBILE_CONFIG__: Omit<NimiRemoteAppConfig, 'fetch'>;

// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.android-entry
const dispose = mountZhiyuRemote(
  createMobileNimiAppSession(__NIMI_APP_MOBILE_CONFIG__),
  '织羽',
  __NIMI_APP_SHELL_BOOTSTRAP__,
);
if (import.meta.hot) import.meta.hot.dispose(dispose);
