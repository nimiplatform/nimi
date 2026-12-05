import type { app as ElectronApp, BrowserWindow, Notification as ElectronNotification, powerMonitor as ElectronPowerMonitor } from 'electron';
import type { NimiElectronIpcMainInvokeEvent } from '@nimiplatform/kit/shell/electron/main';
import {
  CLOSE_PARTNER_CHAT_NOTICE,
  FOCUS_HUMAN_CHAT_NOTICE,
  humanChatNoticeFocus,
  humanChatNoticeRequest,
  OPEN_HUMAN_CHAT_NOTICE,
  OPEN_PARTNER_CHAT_NOTICE,
  partnerChatNoticeClose,
  partnerChatNoticeRequest,
  SHOW_HUMAN_CHAT_NOTICE,
  SHOW_PARTNER_CHAT_NOTICE,
} from '../src/shell/shared/human-chat-notice.js';
import {
  HOME_FOCUS_APP_WINDOW,
  parseHomeAppFocusRequest,
  parseSystemEntryActionResult,
  SYSTEM_ENTRY_ACTION_EVENT,
  SYSTEM_ENTRY_HOME_COMMANDS,
  SYSTEM_ENTRY_VISIBILITY_EVENT,
  type SystemEntryAction,
  type SystemEntryActionContext,
  type SystemEntryActionDispatch,
} from '../src/shell/shared/system-entry-types.js';
import type { createDesktopBundledZhiyuHost } from './bundled-zhiyu-host.js';
import { desktopBootstrapFailureCode } from './desktop-bootstrap-failure.js';
import { createHumanChatNoticeRegistry } from './human-chat-notice-registry.js';
import type { DesktopInstalledAppHost } from './installed-app-host.js';
import type { DesktopElectronLocalDevelopmentHost } from './local-development-host.js';
import { writeDesktopStderr } from './stderr-log.js';
import type { createSystemEntryActionRelay } from './system-entry-action-relay.js';
import type { createSystemEntryAdmission } from './system-entry-admission.js';
import type { DesktopSystemEntryHost } from './system-entry-host.js';

export function createDesktopSystemEntryBridge(deps: {
  readonly app: typeof ElectronApp;
  readonly Notification: typeof ElectronNotification;
  readonly powerMonitor: typeof ElectronPowerMonitor;
  readonly runtimeEventChannelPrefix: string;
  readonly authorizeRendererSender: (event: NimiElectronIpcMainInvokeEvent) => boolean;
  readonly getMainWindow: () => BrowserWindow | undefined;
  readonly isMainRendererUnavailable: () => boolean;
  readonly focusDesktopMainWindow: () => Promise<void>;
  readonly getSystemEntryHost: () => DesktopSystemEntryHost | undefined;
  readonly getSystemEntryAdmission: () => ReturnType<typeof createSystemEntryAdmission> | undefined;
  readonly getSystemEntryActionRelay: () => ReturnType<typeof createSystemEntryActionRelay> | undefined;
  readonly getInstalledAppHost: () => DesktopInstalledAppHost | undefined;
  readonly getLocalDevelopmentHost: () => DesktopElectronLocalDevelopmentHost | undefined;
  readonly getBundledZhiyuHost: () => ReturnType<typeof createDesktopBundledZhiyuHost> | undefined;
  readonly getLocale: () => 'en' | 'zh';
  readonly onLocalePublished: (nextLocale: 'en' | 'zh') => Promise<void>;
  readonly onSystemSessionEnd: () => void;
}) {
  const humanChatNotices = createHumanChatNoticeRegistry();
  const partnerChatNotices = createHumanChatNoticeRegistry();
  let rendererReady = false;

  const assertSystemEntryHomeRequest = (
    payload: Readonly<Record<string, unknown>>,
    event: NimiElectronIpcMainInvokeEvent,
    hasPayload: boolean,
  ): void => {
    if (!deps.authorizeRendererSender(event) || Object.keys(payload).sort().join('|') !== (hasPayload ? 'payload' : '')) {
      throw new Error('system-entry-home-request-rejected');
    }
  };

  const clearPartnerChatNotices = (): void => {
    partnerChatNotices.clear();
  };

  const clearHumanChatNotices = (): void => {
    humanChatNotices.clear();
    clearPartnerChatNotices();
  };

  // @nimi-authority: rule.nimi.desktop.product-surfaces.human-chat-notice
  const showHumanChatNotice = async (
    payload: Readonly<Record<string, unknown>>,
    event: NimiElectronIpcMainInvokeEvent,
  ) => {
    assertSystemEntryHomeRequest(payload, event, true);
    const { generation, notice } = humanChatNoticeRequest.parse(payload.payload);
    const window = deps.getMainWindow();
    const admission = deps.getSystemEntryAdmission();
    if (!window || window.isDestroyed() || window.isFocused() || !admission || !deps.Notification.isSupported()) {
      return { requested: false };
    }
    const assertCurrent = await admission.authorizeFocus(generation);
    const view = await deps.getSystemEntryHost()?.snapshot();
    assertCurrent();
    assertSystemEntryHomeRequest(payload, event, true);
    if (window.isFocused() || view?.projection?.generation !== generation
      || view.projection.notificationsPausedUntil > Date.now()) {
      return { requested: false };
    }

    const zh = deps.getLocale() === 'zh';
    const title = notice.kind === 'summary' ? (zh ? '有未读私聊' : 'Unread direct messages')
      : notice.kind === 'arrival' ? (zh ? `${notice.sender} 发来私信` : `New message from ${notice.sender}`)
        : (zh ? `来自 ${notice.sender} 的未读私聊` : `Unread message from ${notice.sender}`);
    const notification = new deps.Notification({ title, body: zh ? '在 Nimi 查看' : 'Open in Nimi' });
    humanChatNotices.retain(notification);
    notification.once('click', () => {
      void (async () => {
        const assertClickCurrent = await admission.authorizeFocus(generation);
        assertClickCurrent();
        if (window !== deps.getMainWindow() || window.isDestroyed() || window.webContents.isDestroyed()) return;
        window.webContents.send(`${deps.runtimeEventChannelPrefix}${OPEN_HUMAN_CHAT_NOTICE}`, {
          generation,
          chatId: notice.kind === 'summary' ? null : notice.chatId,
        });
      })().catch((error) => {
        if (process.env.ELECTRON_DEBUG_NOTIFICATIONS) {
          writeDesktopStderr(`[human-chat-notice] open:${desktopBootstrapFailureCode(error)}\n`);
        }
      });
    });
    notification.show();
    return { requested: true };
  };

  // @nimi-authority: rule.nimi.desktop.product-surfaces.partner-chat-notice
  const showPartnerChatNotice = async (
    payload: Readonly<Record<string, unknown>>,
    event: NimiElectronIpcMainInvokeEvent,
  ) => {
    assertSystemEntryHomeRequest(payload, event, true);
    const { sender, ...target } = partnerChatNoticeRequest.parse(payload.payload);
    const window = deps.getMainWindow();
    const admission = deps.getSystemEntryAdmission();
    if (!window || window.isDestroyed() || window.isFocused() || deps.getBundledZhiyuHost()?.isFocused()
      || !admission || !deps.Notification.isSupported()) {
      return { requested: false };
    }
    const assertCurrent = await admission.authorizeFocus(target.generation);
    const view = await deps.getSystemEntryHost()?.snapshot();
    assertCurrent();
    assertSystemEntryHomeRequest(payload, event, true);
    if (window !== deps.getMainWindow() || window.isDestroyed() || window.isFocused()
      || deps.getBundledZhiyuHost()?.isFocused() || partnerChatNotices.hasTarget(target.activityId)
      || view?.projection?.generation !== target.generation || view.projection.notificationsPausedUntil > Date.now()) {
      return { requested: false };
    }

    const zh = deps.getLocale() === 'zh';
    const notice = new deps.Notification({
      title: zh ? `${sender} 回复了你` : `New reply from ${sender}`,
      body: zh ? '在 Nimi 查看' : 'Open in Nimi',
    });
    partnerChatNotices.retain(notice, target.activityId);
    notice.once('click', () => {
      void (async () => {
        const assertClickCurrent = await admission.authorizeFocus(target.generation);
        assertClickCurrent();
        if (window !== deps.getMainWindow() || window.isDestroyed() || window.webContents.isDestroyed()) return;
        window.webContents.send(`${deps.runtimeEventChannelPrefix}${OPEN_PARTNER_CHAT_NOTICE}`, target);
      })().catch(() => undefined);
    });
    notice.show();
    return { requested: true };
  };

  const dispatchAction = async (action: SystemEntryAction, context: SystemEntryActionContext): Promise<void> => {
    const admission = await deps.getSystemEntryAdmission()?.read().catch(() => null);
    if (!admission || admission.state !== 'ready') {
      if (action.kind === 'home' || action.kind === 'support' || action.kind === 'refresh') {
        await deps.focusDesktopMainWindow();
        return;
      }
      throw new Error('system-entry-admission-required');
    }
    if (context.generation !== admission.generation) {
      await deps.focusDesktopMainWindow();
      throw new Error('system-entry-view-stale');
    }
    const window = deps.getMainWindow();
    if (!window || window.isDestroyed() || deps.isMainRendererUnavailable() || !rendererReady) {
      await deps.focusDesktopMainWindow();
      throw new Error('system-entry-view-stale');
    }
    // macOS panels do not activate their owning application. Cooperative
    // activation can only be yielded by the active owner; activate Home's
    // application for this explicit action without showing its hidden window.
    if (process.platform === 'darwin' && action.kind === 'focus-app') deps.app.focus({ steal: true });
    if (!['focus-app', 'open-activity', 'pause-notifications', 'resume-notifications', 'refresh'].includes(action.kind)) {
      await deps.focusDesktopMainWindow();
    }
    const relay = deps.getSystemEntryActionRelay();
    if (!relay) throw new Error('system-entry-action-unavailable');
    await relay.dispatch(action, context);
  };

  const emitAction = (request: SystemEntryActionDispatch): void => {
    const current = deps.getMainWindow();
    const window = current && !current.isDestroyed() ? current : undefined;
    if (!window || window.webContents.isDestroyed() || deps.isMainRendererUnavailable() || !rendererReady) {
      throw new Error('system-entry-renderer-unavailable');
    }
    window.webContents.send(`${deps.runtimeEventChannelPrefix}${SYSTEM_ENTRY_ACTION_EVENT}`, request);
  };

  const publishHomeVisibility = (): void => {
    const current = deps.getMainWindow();
    const window = current && !current.isDestroyed() ? current : undefined;
    const homeVisible = Boolean(window && window.isVisible() && !window.isMinimized());
    deps.getSystemEntryHost()?.setHomeVisibility(homeVisible);
    const admission = deps.getSystemEntryAdmission()?.snapshot();
    if (window && !window.webContents.isDestroyed() && admission) {
      window.webContents.send(`${deps.runtimeEventChannelPrefix}${SYSTEM_ENTRY_VISIBILITY_EVENT}`, {
        generation: admission.generation,
        homeVisible,
      });
    }
  };

  const lockSystemEntry = (): void => { deps.getSystemEntryAdmission()?.setLocked(true); };
  const unlockSystemEntry = (): void => { deps.getSystemEntryAdmission()?.setLocked(false); };
  const suspendSystemEntry = (): void => { deps.getSystemEntryAdmission()?.invalidate(); };
  const resumeSystemEntry = (): void => {
    deps.getSystemEntryAdmission()?.invalidate();
    publishHomeVisibility();
  };

  const attachPowerMonitor = (): void => {
    deps.powerMonitor.on('lock-screen', lockSystemEntry);
    deps.powerMonitor.on('unlock-screen', unlockSystemEntry);
    deps.powerMonitor.on('suspend', suspendSystemEntry);
    deps.powerMonitor.on('resume', resumeSystemEntry);
    deps.powerMonitor.on('shutdown', deps.onSystemSessionEnd);
  };

  const detachPowerMonitor = (): void => {
    deps.powerMonitor.removeListener('lock-screen', lockSystemEntry);
    deps.powerMonitor.removeListener('unlock-screen', unlockSystemEntry);
    deps.powerMonitor.removeListener('suspend', suspendSystemEntry);
    deps.powerMonitor.removeListener('resume', resumeSystemEntry);
    deps.powerMonitor.removeListener('shutdown', deps.onSystemSessionEnd);
  };

  const createCommandHandlers = () => ({
    // @nimi-authority: rule.nimi.desktop.shell-ui.r038
    [HOME_FOCUS_APP_WINDOW]: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertSystemEntryHomeRequest(payload, event, true);
      const { source, generation } = parseHomeAppFocusRequest(payload.payload);
      const authorize = async () => {
        const admission = deps.getSystemEntryAdmission();
        if (!admission) throw new Error('system-entry-admission-required');
        const assertAdmitted = await admission.authorizeFocus(generation);
        return () => {
          assertSystemEntryHomeRequest(payload, event, true);
          assertAdmitted();
        };
      };
      if (source.kind === 'installed') {
        const installedAppHost = deps.getInstalledAppHost();
        if (!installedAppHost) throw new Error('installed-app-run-unavailable');
        await installedAppHost.focusRunningSelector(Uint8Array.from(source.launchSelector), authorize);
      } else {
        const localDevelopmentHost = deps.getLocalDevelopmentHost();
        if (!localDevelopmentHost) throw new Error('local-development-run-not-found');
        await localDevelopmentHost.focusRunningRegistration(source.selector, authorize);
      }
      return { focused: true };
    },
    [SYSTEM_ENTRY_HOME_COMMANDS.context]: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertSystemEntryHomeRequest(payload, event, false);
      const systemEntryHost = deps.getSystemEntryHost();
      if (!systemEntryHost) throw new Error('system-entry-unavailable');
      const context = await systemEntryHost.context();
      assertSystemEntryHomeRequest(payload, event, false);
      return context;
    },
    [SYSTEM_ENTRY_HOME_COMMANDS.publish]: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertSystemEntryHomeRequest(payload, event, true);
      const systemEntryHost = deps.getSystemEntryHost();
      if (!systemEntryHost) throw new Error('system-entry-unavailable');
      await systemEntryHost.publish(payload.payload);
      assertSystemEntryHomeRequest(payload, event, true);
      const nextLocale = (payload.payload as { locale: 'en' | 'zh' }).locale;
      rendererReady = true;
      await deps.onLocalePublished(nextLocale);
      assertSystemEntryHomeRequest(payload, event, true);
      return { accepted: true };
    },
    [SYSTEM_ENTRY_HOME_COMMANDS.heartbeat]: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertSystemEntryHomeRequest(payload, event, true);
      const systemEntryHost = deps.getSystemEntryHost();
      if (!systemEntryHost) throw new Error('system-entry-unavailable');
      await systemEntryHost.heartbeat(payload.payload);
      return { accepted: true };
    },
    [SYSTEM_ENTRY_HOME_COMMANDS.actionResult]: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertSystemEntryHomeRequest(payload, event, true);
      const result = parseSystemEntryActionResult(payload.payload);
      const current = await deps.getSystemEntryAdmission()?.read();
      const relay = deps.getSystemEntryActionRelay();
      assertSystemEntryHomeRequest(payload, event, true);
      if (!current || current.generation !== result.generation || current.state !== 'ready' || !relay) {
        throw new Error('system-entry-action-stale');
      }
      relay.settle(result);
      return { accepted: true };
    },
    [SHOW_PARTNER_CHAT_NOTICE]: ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) =>
      showPartnerChatNotice(payload, event),
    [CLOSE_PARTNER_CHAT_NOTICE]: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertSystemEntryHomeRequest(payload, event, true);
      const { generation, activityId } = partnerChatNoticeClose.parse(payload.payload);
      const current = await deps.getSystemEntryAdmission()?.read();
      assertSystemEntryHomeRequest(payload, event, true);
      if (current?.state === 'ready' && current.generation === generation) partnerChatNotices.closeTarget(activityId);
      return { accepted: true };
    },
    [SHOW_HUMAN_CHAT_NOTICE]: ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) =>
      showHumanChatNotice(payload, event),
    [FOCUS_HUMAN_CHAT_NOTICE]: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertSystemEntryHomeRequest(payload, event, true);
      const { generation } = humanChatNoticeFocus.parse(payload.payload);
      const admission = deps.getSystemEntryAdmission();
      if (!admission) throw new Error('system-entry-unavailable');
      const assertCurrent = await admission.authorizeFocus(generation);
      assertSystemEntryHomeRequest(payload, event, true);
      assertCurrent();
      if (process.platform === 'darwin') deps.app.focus({ steal: true });
      await deps.focusDesktopMainWindow();
      assertCurrent();
      return { focused: true };
    },
  });

  return {
    setRendererReady: (ready: boolean): void => { rendererReady = ready; },
    clearPartnerChatNotices,
    clearHumanChatNotices,
    dispatchAction,
    emitAction,
    publishHomeVisibility,
    attachPowerMonitor,
    detachPowerMonitor,
    createCommandHandlers,
  };
}
