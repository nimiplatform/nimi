import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, protocol, session, webContents } from 'electron';
import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';
import { labRendererOrigin } from './lab-renderer.js';

// Bind user data, session data and temp to the Desktop-prepared Host profile
// before any session or window exists and before the rest of Kit loads;
// never fall back to default paths.
try {
  configureNimiElectronAppHostProfile(app);
} catch (error) {
  process.stderr.write(`[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\n`);
  app.exit(78);
  throw error;
}

const {
  createNimiElectronAppChromeHost,
  createNimiElectronAppChromeWindowOptions,
  isAllowedElectronRendererUrl,
  registerNimiElectronAppAssetProtocolScheme,
  registerNimiElectronAppBridge,
} = await import('@nimiplatform/kit/shell/electron/main');

const APP_ID = 'nimi.lab';
let worldTourWindow: BrowserWindow | null = null;
let worldTourLaunch: { manifestPath: string; token: string; senderId: number } | null = null;

const currentFilePath = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFilePath);
const appRoot = path.resolve(currentDir, '..');
const appIconPath = path.join(appRoot, 'assets', 'native', process.platform === 'win32' ? 'windows.ico' : process.platform === 'darwin' ? 'macos.png' : 'app.png');
const preloadPath = path.join(currentDir, 'preload.cjs');
const rendererUrl = labRendererOrigin(process.argv);
const allowedRendererUrls = [rendererUrl];
const appPackage = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { version: string };
const chromeHost = createNimiElectronAppChromeHost({
  metadata: { name: 'Nimi Lab', version: appPackage.version }, allowedRendererUrls, app, menu: Menu,
  appCommands: [{ id: 'lab.open-settings', menu: 'file', labels: { en: 'Settings', zh: '设置' } }],
});
let resettingRenderer = false;
let quitting = false;

app.setName('Nimi Lab');
if (process.platform === 'win32') {
  // Separate each App and its development carrier in the Windows taskbar.
  app.setAppUserModelId(`ai.nimi.apps.${APP_ID}${app.isPackaged ? '' : '.dev'}`);
}
configureLabElectronChromiumRuntime();
registerNimiElectronAppAssetProtocolScheme(protocol);

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(appIconPath);
  registerNimiElectronAppBridge({
    chromeHost,
    appId: APP_ID,
    allowedRendererUrls,
    assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
    ipcMain,
    onSessionInvalidated: resetAccountScopedRenderer,
    appCommandHandlers: {
      open_world_tour_window: async ({ payload }) => {
        const value = worldTourPayload(payload, ['manifestPath']);
        const manifestPath = worldTourManifestPath(value.manifestPath);
        worldTourWindow?.close();
        const viewer = createLabWindow('World Tour', 1280, 860, 900, 600);
        const token = randomUUID();
        worldTourWindow = viewer;
        worldTourLaunch = { manifestPath, token, senderId: viewer.webContents.id };
        viewer.on('closed', () => {
          if (worldTourWindow === viewer) { worldTourWindow = null; worldTourLaunch = null; }
        });
        try {
          const query = new URLSearchParams({ manifestPath, launchToken: token });
          await loadRendererRoute(viewer, `/world-tour-viewer?${query}`);
          return { windowLabel: `world-tour-${viewer.id}`, manifestPath };
        } catch (error) {
          viewer.close();
          throw error;
        }
      },
      claim_world_tour_viewer_launch: ({ payload, event }) => {
        const value = worldTourPayload(payload, ['manifestPath', 'launchToken']);
        if (!worldTourLaunch || worldTourLaunch.senderId !== event.sender?.id
          || worldTourLaunch.manifestPath !== value.manifestPath || worldTourLaunch.token !== value.launchToken) {
          throw new Error('world-tour-viewer-launch-rejected');
        }
        return {};
      },
    },
  });

  await createMainWindow();

  const activate = () => {
    if (quitting || resettingRenderer) return;
    const windows = BrowserWindow.getAllWindows();
    if (!windows.length) void createMainWindow();
    else if (windows.length === 1 && windows[0]!.isMinimized()) windows[0]!.restore();
  };
  app.on('activate', activate);
  app.on('did-become-active', activate);
});

function configureLabElectronChromiumRuntime(): void {
  app.commandLine.appendSwitch('disable-background-networking');
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !resettingRenderer) {
    app.quit();
  }
});
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => chromeHost.dispose());

function resetAccountScopedRenderer(): void {
  const windows = BrowserWindow.getAllWindows();
  if (quitting || !windows.length) return;
  resettingRenderer = true;
  try {
    for (const window of windows) window.destroy();
    worldTourWindow = null; worldTourLaunch = null;
    void createMainWindow().catch(error => process.stderr.write(`[lab-session-reset] ${String(error)}\n`));
  } finally { resettingRenderer = false; }
}

async function createMainWindow(): Promise<BrowserWindow> {
  const window = createLabWindow('Nimi Lab', 1440, 940, 360, 640);
  await loadRendererRoute(window, '/');
  return window;
}

function createLabWindow(title: string, width: number, height: number, minWidth: number, minHeight: number): BrowserWindow {
  const window = new BrowserWindow({
    ...createNimiElectronAppChromeWindowOptions(),
    width, height, minWidth, minHeight, title,
    icon: appIconPath,
    backgroundColor: '#f6f8fb',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  chromeHost.bindWindow(window);
  secureLabWindow(window);
  return window;
}

function worldTourPayload(input: Readonly<Record<string, unknown>>, keys: string[]): Record<string, unknown> {
  const value = input.payload;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join('|') !== [...keys].sort().join('|')) throw new Error('world-tour-input-invalid');
  return value as Record<string, unknown>;
}

function worldTourManifestPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('world-tour/') || !value.endsWith('.json')
    || value.length > 1024 || value.includes('\\') || value.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('world-tour-manifest-path-invalid');
  }
  return value;
}

async function loadRendererRoute(window: BrowserWindow, route: string): Promise<void> {
  const url = new URL(rendererUrl);
  if (route !== '/') url.hash = route;
  await window.loadURL(url.toString());
}

function secureLabWindow(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedElectronRendererUrl(url, allowedRendererUrls)) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event, url, _inPlace, mainFrame) => {
    if (mainFrame && !isAllowedElectronRendererUrl(url, allowedRendererUrls)) event.preventDefault();
  });
}
