import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  nativeImage,
  nativeTheme,
  type MessageBoxOptions,
} from 'electron';
import type { NimiDesktopOpenIntentEnvelope } from '@nimiplatform/kit/core/desktop-open';
import {
  createNimiElectronAppChromeWindowOptions,
  isAllowedElectronRendererUrl,
  type NimiElectronAppChromeHost,
  type NimiElectronFileDialogOpenPayload,
  type NimiElectronFileDialogOpenResult,
  type NimiElectronIpcMainInvokeEvent,
} from '@nimiplatform/kit/shell/electron/main';
import { desktopRendererOrigin } from './app-origin-protocol.js';
import { bindDesktopSenderInvalidation } from './connector-auth-acquisition-host.js';
import { installNativeEditContextMenu } from './context-menu.js';
import { desktopBootstrapFailureCode } from './desktop-bootstrap-failure.js';
import { DESKTOP_OPEN_INTENT_EVENT } from './desktop-open-intent-host.js';
import { writeDesktopStderr } from './stderr-log.js';
import type { createSystemEntryAdmission } from './system-entry-admission.js';
import type { DesktopSystemEntryHost } from './system-entry-host.js';

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function createDesktopMainWindowController(deps: {
  readonly appId: string;
  readonly appRoot: string;
  readonly preloadPath: string;
  readonly rendererUrl: string;
  readonly desktopOriginUrl: () => string;
  readonly runtimeEventChannelPrefix: string;
  readonly electronDevelopmentBuild: boolean;
  readonly avatarOnlyDevelopmentMode: boolean;
  readonly isDesktopStartupSettled: () => boolean;
  readonly isQuitCleanupComplete: () => boolean;
  readonly isSystemSessionEnding: () => boolean;
  readonly isLaunchBlocked: () => boolean;
  readonly requestUserQuit: () => Promise<boolean>;
  readonly getHomeChromeHost: () => NimiElectronAppChromeHost | undefined;
  readonly getSystemEntryHost: () => DesktopSystemEntryHost | undefined;
  readonly getSystemEntryAdmission: () => ReturnType<typeof createSystemEntryAdmission> | undefined;
  readonly getLocale: () => 'en' | 'zh';
  readonly disableExecutionNotifications: () => void;
  readonly setSystemEntryRendererReady: (ready: boolean) => void;
  readonly publishDesktopHomeVisibility: () => void;
  readonly handleDesktopSystemSessionEnd: () => void;
}) {
  let mainWindow: BrowserWindow | undefined;
  let mainWindowCreation: Promise<BrowserWindow> | undefined;
  let mainWindowRecovery: Promise<void> | undefined;
  let mainRendererUnavailable = false;
  let mainRendererUnresponsive = false;
  let entryUnavailableNoticeOpen = false;
  const senderInvalidationListeners = new Set<() => void>();

  const desktopIconPath = (): string => {
    if (process.platform === 'win32') {
      return app.isPackaged
        ? path.join(process.resourcesPath, 'nimi-home-symbol.ico')
        : path.join(deps.appRoot, 'assets', 'nimi-home-symbol.ico');
    }
    return app.isPackaged
      ? path.join(process.resourcesPath, 'favicon-32x32.png')
      : path.join(deps.appRoot, 'src', 'shell', 'renderer', 'assets', 'favicon-32x32.png');
  };

  const createDesktopIcon = (): Electron.NativeImage => {
    const icon = nativeImage.createFromPath(desktopIconPath());
    if (icon.isEmpty()) {
      throw new Error('desktop-icon-unavailable');
    }
    return icon;
  };

  const createDesktopMenuBarIcon = (): Electron.NativeImage => (
    createDesktopIcon().resize({ width: 18, height: 18 })
  );

  const allowedRendererUrls = (): string[] => {
    const urls = new Set<string>([deps.rendererUrl || deps.desktopOriginUrl()]);
    const configured = deps.electronDevelopmentBuild
      ? normalizeText(process.env.NIMI_DESKTOP_ELECTRON_ALLOWED_RENDERER_URLS)
      : '';
    for (const url of configured.split(',')) {
      const normalized = normalizeText(url);
      if (normalized) {
        urls.add(normalized);
      }
    }
    return [...urls];
  };

  const allowedRendererOrigins = (): string[] => {
    const origins = new Set<string>();
    for (const url of allowedRendererUrls()) {
      origins.add(desktopRendererOrigin(url));
    }
    const configured = deps.electronDevelopmentBuild
      ? normalizeText(process.env.NIMI_DESKTOP_ELECTRON_ALLOWED_ORIGINS)
      : '';
    for (const origin of configured.split(',')) {
      const normalized = normalizeText(origin);
      if (normalized) {
        origins.add(normalized);
      }
    }
    return [...origins];
  };

  const isDesktopRendererUrl = (url: string): boolean => (
    isAllowedElectronRendererUrl(url, allowedRendererUrls())
  );

  const resolveStandardLocalAssetRoots = (): string[] => {
    const fromEnv = deps.electronDevelopmentBuild
      ? normalizeText(process.env.NIMI_DESKTOP_ELECTRON_STANDARD_LOCAL_ASSET_ROOTS)
      : '';
    if (!fromEnv) {
      return [path.resolve(app.getPath('downloads'))];
    }
    return fromEnv
      .split(path.delimiter)
      .map((filePath) => normalizeText(filePath))
      .filter(Boolean)
      .map((filePath) => path.resolve(filePath));
  };

  const secureDesktopWindow = (window: BrowserWindow): void => {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (!isDesktopRendererUrl(url)) {
        event.preventDefault();
      }
    });
  };

  const buildMainWindow = async (): Promise<BrowserWindow> => {
    const window = new BrowserWindow({
      ...createNimiElectronAppChromeWindowOptions(),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b1220' : '#f1f6fb',
      width: 1440,
      height: 940,
      minWidth: 390,
      minHeight: 600,
      title: 'Nimi Home',
      icon: createDesktopIcon(),
      // Apply the native icon before Explorer sees the window.
      show: process.platform !== 'win32',
      autoHideMenuBar: true,
      webPreferences: {
        preload: deps.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // The mounted Desktop Open listener must keep its readiness heartbeat
        // while Home is hidden/minimized, so another App can wake it once.
        backgroundThrottling: false,
      },
    });
    mainWindow = window;
    deps.getHomeChromeHost()?.bindWindow(window);
    if (process.platform === 'win32' && !deps.electronDevelopmentBuild) {
      window.setAppDetails({
        appId: deps.appId,
        // Keep the installed taskbar icon, name and relaunch target together.
        appIconPath: process.execPath,
        appIconIndex: 0,
        relaunchCommand: `"${process.execPath}"`,
        relaunchDisplayName: app.getName(),
      });
    }
    window.on('close', (event) => {
      if (deps.isQuitCleanupComplete() || deps.isSystemSessionEnding()) return;
      event.preventDefault();
      if (deps.getSystemEntryHost()?.hideHomeWindowOnClose()) return;
      if (deps.isLaunchBlocked() || entryUnavailableNoticeOpen) return;
      entryUnavailableNoticeOpen = true;
      const chinese = deps.getLocale() === 'zh';
      void dialog.showMessageBox(window, {
        type: 'info',
        title: chinese ? 'Home 将保持打开' : 'Home will stay open',
        message: chinese ? '系统入口暂不可用，关闭窗口后将无法从该入口恢复。' : 'The system entry is unavailable, so Home cannot be safely hidden.',
        detail: chinese ? '可以继续使用 Home，或明确退出并关闭其托管的 App。' : 'You can continue using Home, or explicitly quit and close its supervised Apps.',
        buttons: chinese ? ['继续使用', '退出 Home'] : ['Keep open', 'Quit Home'],
        defaultId: 0,
        cancelId: 0,
      }).then((result) => {
        if (result.response === 1) return deps.requestUserQuit();
        return false;
      }).catch((error) => writeDesktopStderr(`[desktop-close] ${desktopBootstrapFailureCode(error)}\n`))
        .finally(() => { entryUnavailableNoticeOpen = false; });
    });
    window.on('show', deps.publishDesktopHomeVisibility);
    window.on('hide', deps.publishDesktopHomeVisibility);
    window.on('minimize', deps.publishDesktopHomeVisibility);
    window.on('restore', deps.publishDesktopHomeVisibility);
    window.on('session-end', deps.handleDesktopSystemSessionEnd);
    window.on('unresponsive', () => {
      mainRendererUnavailable = true;
      mainRendererUnresponsive = true;
      deps.getSystemEntryAdmission()?.invalidate();
    });
    window.on('responsive', () => {
      mainRendererUnresponsive = false;
      mainRendererUnavailable = false;
    });
    window.webContents.on('render-process-gone', () => {
      mainRendererUnavailable = true;
      deps.setSystemEntryRendererReady(false);
      deps.getSystemEntryAdmission()?.invalidate();
    });
    window.webContents.on('did-finish-load', () => {
      mainRendererUnavailable = false;
      mainRendererUnresponsive = false;
      deps.publishDesktopHomeVisibility();
    });
    const invalidateDesktopSender = () => {
      deps.setSystemEntryRendererReady(false);
      deps.getSystemEntryAdmission()?.invalidate();
      deps.getHomeChromeHost()?.invalidateAll();
      deps.disableExecutionNotifications();
      for (const listener of senderInvalidationListeners) listener();
    };
    bindDesktopSenderInvalidation(window.webContents, invalidateDesktopSender);
    window.on('closed', () => {
      invalidateDesktopSender();
      if (mainWindow === window) {
        mainWindow = undefined;
      }
      deps.publishDesktopHomeVisibility();
    });
    secureDesktopWindow(window);
    installNativeEditContextMenu(window, deps.getLocale);
    if (process.platform === 'win32') window.show();
    await window.loadURL(deps.rendererUrl || deps.desktopOriginUrl());
    return window;
  };

  // @nimi-authority: rule.nimi.platform.core-protocol.p-dopen-002
  const createMainWindow = async (): Promise<BrowserWindow> => {
    if (mainWindowCreation) return mainWindowCreation;
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    const creating = buildMainWindow();
    mainWindowCreation = creating;
    try {
      return await creating;
    } finally {
      if (mainWindowCreation === creating) mainWindowCreation = undefined;
    }
  };

  // @nimi-authority: rule.nimi.desktop.bridge-ipc.r014
  const focusDesktopMainWindow = async (): Promise<void> => {
    if (!deps.isDesktopStartupSettled() || deps.avatarOnlyDevelopmentMode
      || deps.isQuitCleanupComplete() || deps.isSystemSessionEnding()) {
      return;
    }
    let window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    if (window?.webContents.isDestroyed()) {
      window.destroy();
      window = undefined;
    }
    if (!window) window = await createMainWindow();
    if (mainWindowRecovery) {
      await mainWindowRecovery;
    } else if (mainRendererUnavailable) {
      const recoveringWindow = window;
      const recovering = (async () => {
        deps.setSystemEntryRendererReady(false);
        deps.getSystemEntryAdmission()?.invalidate();
        if (mainRendererUnresponsive) recoveringWindow.webContents.forcefullyCrashRenderer();
        await recoveringWindow.loadURL(deps.rendererUrl || deps.desktopOriginUrl());
        mainRendererUnavailable = false;
        mainRendererUnresponsive = false;
      })();
      mainWindowRecovery = recovering;
      try {
        await recovering;
      } finally {
        if (mainWindowRecovery === recovering) mainWindowRecovery = undefined;
      }
    }
    if (window.isMinimized()) {
      window.restore();
    }
    // A browser callback can arrive while Windows still keeps the browser in front.
    // Keep the raise across a native event-loop turn before restoring normal stacking.
    const raiseTemporarily = process.platform === 'win32' && !window.isAlwaysOnTop();
    try {
      if (raiseTemporarily) window.setAlwaysOnTop(true);
      window.show();
      window.moveTop();
      window.focus();
      if (raiseTemporarily) {
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      if (raiseTemporarily && !window.isDestroyed()) {
        window.setAlwaysOnTop(false);
        window.moveTop();
        window.focus();
      }
    }
    deps.publishDesktopHomeVisibility();
  };

  const hideDesktopMainWindow = (): void => {
    const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    window?.hide();
  };

  const emitDesktopOpenIntent = (envelope: NimiDesktopOpenIntentEnvelope): void => {
    const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    if (!window || window.webContents.isDestroyed()) {
      throw new Error('desktop-open-desktop-not-ready');
    }
    window.webContents.send(
      `${deps.runtimeEventChannelPrefix}${DESKTOP_OPEN_INTENT_EVENT}`,
      envelope,
    );
  };

  const openDesktopStandardFileDialog = async (
    payload: NimiElectronFileDialogOpenPayload,
  ): Promise<NimiElectronFileDialogOpenResult> => {
    const properties: Electron.OpenDialogOptions['properties'] = [
      payload.kind === 'directory' ? 'openDirectory' : 'openFile',
    ];
    if (payload.multiple) properties.push('multiSelections');
    const options: Electron.OpenDialogOptions = {
      title: payload.title,
      properties,
      filters: payload.filters?.map((filter) => ({
        name: filter.name,
        extensions: [...filter.extensions],
      })),
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    return {
      canceled: result.canceled,
      paths: result.filePaths,
    };
  };

  const authorizeDesktopRendererSender = (event: NimiElectronIpcMainInvokeEvent): boolean => {
    const window = mainWindow;
    return Boolean(window && !window.isDestroyed()
      && event.sender === window.webContents
      && event.senderFrame === window.webContents.mainFrame);
  };

  const subscribeSenderInvalidation = (listener: () => void): (() => void) => {
    senderInvalidationListeners.add(listener);
    return () => senderInvalidationListeners.delete(listener);
  };

  const confirmDesktopDialog = async (payload: {
    readonly title: string;
    readonly description: string;
    readonly level?: string;
  }): Promise<{ readonly confirmed: boolean }> => {
    const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const options: MessageBoxOptions = {
      type: payload.level === 'error' ? 'error' : payload.level === 'warning' ? 'warning' : 'info',
      buttons: ['Cancel', 'OK'],
      cancelId: 0,
      defaultId: 1,
      title: payload.title,
      message: payload.title,
      detail: payload.description,
    };
    const result = window
      ? await dialog.showMessageBox(window, options)
      : await dialog.showMessageBox(options);
    return { confirmed: result.response === 1 };
  };

  const sendRuntimeEvent = (eventName: string, payload: unknown): void => {
    const window = mainWindow;
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(`${deps.runtimeEventChannelPrefix}${eventName}`, payload);
    }
  };

  return {
    getMainWindow: (): BrowserWindow | undefined => mainWindow,
    canReceiveIntent: () => Boolean(mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed() && !mainRendererUnavailable),
    isRendererUnavailable: (): boolean => mainRendererUnavailable,
    createMainWindow,
    focusDesktopMainWindow,
    hideDesktopMainWindow,
    emitDesktopOpenIntent,
    openDesktopStandardFileDialog,
    confirmDesktopDialog,
    authorizeDesktopRendererSender,
    subscribeSenderInvalidation,
    allowedRendererUrls,
    allowedRendererOrigins,
    resolveStandardLocalAssetRoots,
    createDesktopIcon,
    createDesktopMenuBarIcon,
    sendRuntimeEvent,
  };
}
