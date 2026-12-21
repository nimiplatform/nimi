import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  session,
  shell,
  systemPreferences,
  webContents,
} from 'electron';
import {
  configureNimiElectronAppHostProfile,
  createNimiElectronAppChromeHost,
  createNimiElectronAppChromeWindowOptions,
  isAllowedElectronRendererUrl,
  NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION,
  registerNimiElectronAppBridge,
  type RegisteredNimiElectronAppBridge,
} from '@nimiplatform/kit/shell/electron/main';
import {
  NIMI_DESKTOP_APP_PROTOCOL_PRIVILEGES,
  NIMI_DESKTOP_APP_PROTOCOL_SCHEME,
} from './app-origin-protocol.js';
import {
  buildManagedWebUnloadDialogCopy,
  createManagedWebExternalOpener,
  createManagedWebLifecycleController,
  createManagedCaptureConsent,
  createRollingWindowRateLimiter,
  installManagedWebPermissionPolicy,
} from './managed-web-carrier-policy.js';
import {
  createManagedWebProtocolHandler,
  isAllowedManagedWebNavigationUrl,
  loadBundledManagedWebPlatformShell,
  loadDevManagedWebProjectMetadata,
  loadVerifiedManagedWebSnapshot,
  parseManagedWebCarrierArguments,
  type ManagedWebCarrierLaunch,
  type ManagedWebWindowConfig,
  type VerifiedManagedWebSnapshot,
} from './managed-web-snapshot.js';

export { parseManagedWebCarrierArguments, type ManagedWebCarrierLaunch };

// @nimi-authority: definition.nimi.platform.app-ecosystem.managed-web-desktop-carrier
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-034a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-034c

export function startManagedWebCarrier(input: {
  readonly launch: ManagedWebCarrierLaunch;
  readonly preloadPath: string;
}): void {
  // Synchronous pre-ready configuration: bind Host technical profile first so
  // Electron never touches default OS user profile paths.
  app.commandLine.appendSwitch('disable-background-networking');
  configureNimiElectronAppHostProfile(app);

  let snapshot: VerifiedManagedWebSnapshot | undefined;
  let appId: string;
  let version: string;
  let displayName: string;
  let windowConfig: ManagedWebWindowConfig;
  let iconPngBytes: Buffer | undefined;
  let devCrossOriginIsolation = false;
  let entryUrl: string;
  let trustedOrigin: string;

  if (input.launch.mode === 'installed') {
    const fallbackAppShellRoot = app.isPackaged
      ? null
      : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packages/app-shell');
    const platformShell = loadBundledManagedWebPlatformShell(path.dirname(input.preloadPath), {
      fallbackAppShellRoot,
    });
    if (!platformShell) {
      throw new Error('managed-web-platform-shell-missing');
    }
    snapshot = loadVerifiedManagedWebSnapshot(
      input.launch.workingDirectory,
      input.launch.payloadDigest,
      undefined,
      { platformShell },
    );
    appId = snapshot.appId;
    version = snapshot.version;
    displayName = snapshot.displayName;
    windowConfig = snapshot.windowConfig;
    iconPngBytes = snapshot.iconPngBytes;
    entryUrl = `${NIMI_DESKTOP_APP_PROTOCOL_SCHEME}://${appId}/index.html`;
    trustedOrigin = `${NIMI_DESKTOP_APP_PROTOCOL_SCHEME}://${appId}`;
  } else {
    const devMeta = loadDevManagedWebProjectMetadata(input.launch.workingDirectory);
    appId = devMeta.appId;
    version = devMeta.version;
    displayName = devMeta.displayName;
    windowConfig = devMeta.windowConfig;
    iconPngBytes = devMeta.iconPngBytes;
    devCrossOriginIsolation = devMeta.crossOriginIsolation;
    entryUrl = input.launch.rendererOrigin;
    trustedOrigin = input.launch.rendererOrigin;
  }

  app.setName(displayName);
  if (process.platform === 'darwin') {
    app.setAboutPanelOptions({
      applicationName: displayName,
      applicationVersion: version,
    });
  }
  if (process.platform === 'win32') {
    app.setAppUserModelId(`ai.nimi.apps.${appId}${input.launch.mode === 'dev' ? '.dev' : ''}`);
  }

  protocol.registerSchemesAsPrivileged([
    {
      scheme: NIMI_DESKTOP_APP_PROTOCOL_SCHEME,
      privileges: { ...NIMI_DESKTOP_APP_PROTOCOL_PRIVILEGES },
    },
    NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION,
  ]);

  const allowedRendererUrls = [entryUrl];
  const chromeHost = createNimiElectronAppChromeHost({
    metadata: { name: displayName, version },
    allowedRendererUrls,
    allowEntryQueryRouting: true,
    titleBarStyle: windowConfig.titleBarStyle,
    app,
    appCommands: [{
      id: 'app.nimi-account',
      menu: 'file',
      labels: { en: 'Nimi account', zh: 'Nimi 账号' },
      defaultVisible: false,
    }],
    menu: Menu,
  });

  let mainWindow: BrowserWindow | undefined;
  let bridge: RegisteredNimiElectronAppBridge | undefined;
  const externalLinkLimiter = createRollingWindowRateLimiter();

  const iconImage = iconPngBytes ? nativeImage.createFromBuffer(iconPngBytes) : undefined;
  const validIcon = iconImage && !iconImage.isEmpty() ? iconImage : undefined;

  const createMainWindow = async (onConstructed?: () => void): Promise<BrowserWindow> => {
    const isHiddenChrome = windowConfig.titleBarStyle === 'hidden';
    const chromeOptions = isHiddenChrome
      ? createNimiElectronAppChromeWindowOptions()
      : {};
    const win = new BrowserWindow({
      ...chromeOptions,
      width: windowConfig.width,
      height: windowConfig.height,
      minWidth: windowConfig.minWidth,
      minHeight: windowConfig.minHeight,
      ...(validIcon ? { icon: validIcon } : {}),
      title: displayName,
      autoHideMenuBar: isHiddenChrome,
      webPreferences: {
        preload: input.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    });
    mainWindow = win;
    lifecycle.markWindowCreated();
    onConstructed?.();

    chromeHost.bindWindow(win);
    const windowLifetime = new AbortController();

    win.on('close', () => {
      lifecycle.markWindowClose(win);
    });
    win.on('closed', () => {
      windowLifetime.abort();
      lifecycle.markWindowClosed(win);
      if (mainWindow === win) {
        mainWindow = undefined;
      }
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason !== 'clean-exit') lifecycle.handleRendererGone(win);
    });
    win.webContents.on('will-prevent-unload', (event) => {
      lifecycle.handleWillPreventUnload(win, () => {
        event.preventDefault();
      });
    });
    const requestExternalOpen = createManagedWebExternalOpener({
      signal: windowLifetime.signal,
      confirm: async (url) => {
        const chinese = app.getLocale().toLowerCase().startsWith('zh');
        const site = new URL(url).origin;
        const result = await dialog.showMessageBox(win, {
          type: 'question',
          title: displayName,
          message: chinese ? `在默认浏览器中打开 ${site}？` : `Open ${site} in your default browser?`,
          detail: url,
          buttons: chinese ? ['取消', '打开链接'] : ['Cancel', 'Open link'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          signal: windowLifetime.signal,
        });
        return result.response === 1 && !win.isDestroyed();
      },
      open: (url) => shell.openExternal(url),
    });
    win.webContents.setWindowOpenHandler((details) => {
      void requestExternalOpen({
        url: details.url,
        disposition: details.disposition,
        hasPostBody: Boolean(details.postBody),
        windowDestroyed: win.isDestroyed(),
        windowVisible: !win.isDestroyed() && win.isVisible(),
        windowFocused: !win.isDestroyed() && win.isFocused(),
        rateLimiter: externalLinkLimiter,
      }).catch((error) => {
        process.stderr.write(
          `[managed-web-carrier] external open failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      });
      return { action: 'deny' };
    });

    const isAllowedTopLevelUrl = (targetUrl: string): boolean => (
      input.launch.mode === 'installed'
        ? isAllowedManagedWebNavigationUrl(targetUrl, entryUrl)
        : isAllowedElectronRendererUrl(targetUrl, allowedRendererUrls)
    );
    win.webContents.on('will-navigate', (event, targetUrl) => {
      if (!isAllowedTopLevelUrl(targetUrl)) {
        event.preventDefault();
      }
    });
    win.webContents.on('will-redirect', (event, targetUrl, _isInPlace, isMainFrame) => {
      if (isMainFrame && !isAllowedTopLevelUrl(targetUrl)) {
        event.preventDefault();
      }
    });
    try {
      await win.loadURL(entryUrl);
    } catch (error) {
      if (!win.isDestroyed()) {
        throw error;
      }
    }
    return win;
  };

  const lifecycle = createManagedWebLifecycleController<BrowserWindow>({
    platform: process.platform,
    getWindows: () => BrowserWindow.getAllWindows(),
    isWindowDestroyed: (win) => win.isDestroyed(),
    closeWindow: (win) => win.close(),
    destroyWindow: (win) => {
      win.destroy();
    },
    createWindow: async (onConstructed) => {
      await createMainWindow(onConstructed);
    },
    confirmUnload: async (win, signal) => {
      if (signal.aborted || win.isDestroyed()) {
        return false;
      }
      const copy = buildManagedWebUnloadDialogCopy(displayName, app.getLocale());
      const result = await dialog.showMessageBox(win, {
        type: 'warning',
        title: copy.title,
        message: copy.message,
        detail: copy.detail,
        buttons: [...copy.buttons],
        defaultId: copy.defaultId,
        cancelId: copy.cancelId,
        noLink: copy.noLink,
        signal,
      });
      return !signal.aborted && result.response === 1;
    },
    quitApp: () => {
      app.quit();
    },
    unregisterBridge: () => {
      bridge?.unregister();
      bridge = undefined;
    },
    disposeChromeHost: () => {
      chromeHost.dispose();
    },
    onResetError: (error) => {
      process.stderr.write(
        `[managed-web-carrier] session reset failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    },
  });

  app.on('window-all-closed', () => {
    if (lifecycle.shouldQuitOnWindowAllClosed()) {
      app.quit();
    }
  });
  app.on('before-quit', () => {
    lifecycle.markBeforeQuit();
  });
  app.on('will-quit', () => {
    lifecycle.markWillQuit();
  });
  process.on('SIGTERM', () => {
    lifecycle.handleSigterm();
  });

  const deviceFor = (type: 'audio' | 'video') => type === 'audio' ? 'microphone' : 'camera';
  const osDenies = (device: 'microphone' | 'camera') =>
    (process.platform === 'darwin' || process.platform === 'win32')
      && ['denied', 'restricted'].includes(systemPreferences.getMediaAccessStatus(device));
  const consent = createManagedCaptureConsent<BrowserWindow>({
    async osAllows(device) {
      if (process.platform !== 'darwin' && process.platform !== 'win32') return true;
      const status = systemPreferences.getMediaAccessStatus(device);
      if (status === 'denied' || status === 'restricted') return false;
      return process.platform !== 'darwin' || status === 'granted' || await systemPreferences.askForMediaAccess(device);
    },
    async confirm(window, device) {
      const chinese = app.getLocale().toLowerCase().startsWith('zh');
      const name = device === 'camera' ? 'camera' : 'microphone';
      const localizedName = device === 'camera' ? '摄像头' : '麦克风';
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        title: displayName,
        message: chinese ? `允许 ${displayName} 使用${localizedName}吗？` : `Allow ${displayName} to use the ${name}?`,
        detail: chinese ? '此决定仅在当前窗口打开期间有效。' : 'Your choice applies until this window closes.',
        buttons: chinese ? ['拒绝', '允许'] : ['Deny', 'Allow'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return result.response === 1;
    },
  });

  void app.whenReady().then(async () => {
    installManagedWebPermissionPolicy(session.defaultSession, trustedOrigin, async (contents, types) => {
      const window = mainWindow;
      if (!window || contents !== window.webContents || !window.isFocused()) return false;
      const frame = contents.mainFrame;
      // Native OS / Electron confirmation dialogs steal BrowserWindow focus
      // while open; require focus before prompting and verify window/frame
      // identity across modal awaits.
      const current = () => mainWindow === window && !contents.isDestroyed()
        && contents.mainFrame === frame;
      // Read Chromium's transient activation in an isolated world. App scripts
      // cannot replace the property and this call does not synthesize a gesture.
      if (await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: 'navigator.userActivation.isActive' }]) !== true) return false;
      if (!current() || !window.isFocused()) return false;
      return consent.request(window, types.map(deviceFor), current);
    }, (contents, type) => {
      const window = mainWindow;
      const device = deviceFor(type);
      return Boolean(window && contents === window.webContents && consent.granted(window, device) && !osDenies(device));
    });
    if (process.platform === 'darwin' && validIcon) {
      app.dock?.setIcon(validIcon);
    }
    if (snapshot) {
      protocol.handle(NIMI_DESKTOP_APP_PROTOCOL_SCHEME, createManagedWebProtocolHandler(snapshot));
    } else if (devCrossOriginIsolation) {
      const originPattern = `${new URL(trustedOrigin).origin}/*`;
      session.defaultSession.webRequest.onHeadersReceived({ urls: [originPattern] }, (details, callback) => {
        const responseHeaders: Record<string, string[]> = { ...(details.responseHeaders ?? {}) };
        const hasHeader = (name: string) =>
          Object.keys(responseHeaders).some((key) => key.toLowerCase() === name);
        if (!hasHeader('cross-origin-opener-policy')) {
          responseHeaders['Cross-Origin-Opener-Policy'] = ['same-origin'];
        }
        if (!hasHeader('cross-origin-embedder-policy')) {
          responseHeaders['Cross-Origin-Embedder-Policy'] = ['require-corp'];
        }
        if (!hasHeader('cross-origin-resource-policy')) {
          responseHeaders['Cross-Origin-Resource-Policy'] = ['same-origin'];
        }
        callback({ responseHeaders });
      });
    }
    bridge = registerNimiElectronAppBridge({
      chromeHost,
      appId,
      allowedRendererUrls,
      assetMediaPlatform: {
        protocol,
        webRequest: session.defaultSession.webRequest,
        webContents,
      },
      ipcMain,
      onSessionInvalidated: () => {
        lifecycle.handleSessionInvalidated();
      },
    });
    await createMainWindow();
    // On macOS, focusing an already running App from Home does not send
    // a Dock reopen event. Construction assigns mainWindow before loadURL.
    const activate = () => {
      if (!lifecycle.canActivate()) return;
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        if (!mainWindow.isVisible()) mainWindow.show();
      } else if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow().catch((error) => {
          process.stderr.write(
            `[managed-web-carrier] activate window failed: ${error instanceof Error ? error.message : String(error)}\n`,
          );
        });
      }
    };
    app.on('activate', activate);
    app.on('did-become-active', activate);
  }).catch((error) => {
    process.stderr.write(`[managed-web-carrier] startup failed: ${error instanceof Error ? error.message : String(error)}\n`);
    app.exit(78);
  });
}
