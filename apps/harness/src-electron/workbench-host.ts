import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, Session } from 'electron';

// Only the host maintains the session catalog, storage namespace and device ID.
export function allowWorkbenchRendererStorageJson(relativePath: string): boolean {
  return relativePath === 'instruction-presets-v1.json'
    || /^desktop-draft-(?:main|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.json$/u.test(relativePath);
}

export async function focusWorkbenchWindow(host: {
  canActivate(): boolean;
  current(): BrowserWindow | undefined;
  create(): Promise<void>;
}) {
  if (!host.canActivate()) return false;
  // BrowserWindow construction is synchronous, so overlapping activation
  // events see the same window while the renderer is loading.
  if (!host.current()) await host.create();
  const window = host.current();
  if (!host.canActivate() || !window || window.isDestroyed()) return false;
  // A renderer crash leaves its BrowserWindow alive. Reload on activation only.
  if (window.webContents.isCrashed() && !window.webContents.isLoading()) window.reload();
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  if (!window.isFocused()) window.focus();
  return true;
}

export function installWorkbenchPermissions(
  session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>,
  trusted: (url: string) => boolean,
) {
  // Transcription reads a selected recording. No live capture or clipboard reads.
  const allows = (permission: string, details: { isMainFrame: boolean; requestingUrl?: string }) =>
    permission === 'clipboard-sanitized-write' && details.isMainFrame
    && Boolean(details.requestingUrl && trusted(details.requestingUrl));
  session.setPermissionRequestHandler((_contents, permission, reply, details) => reply(allows(permission, details)));
  session.setPermissionCheckHandler((_contents, permission, _origin, details) => allows(permission, details));
}

export function registerWorkspaceCommands(ipc: Pick<IpcMain, 'handle'>, host: {
  assertSender(event: IpcMainInvokeEvent): void;
  generation(): number;
  pickFolder(event: IpcMainInvokeEvent): Promise<string | undefined>;
  callEngine(method: 'create' | 'setWorkspace', args: unknown[]): Promise<unknown>;
}) {
  async function withWorkspace(event: IpcMainInvokeEvent, pickFolder: unknown, apply: (dir?: string) => Promise<unknown>) {
    if (typeof pickFolder !== 'boolean') throw Error('Choose a project folder or use the managed workspace.');
    if (!pickFolder) return apply();
    const generation = host.generation();
    const dir = await host.pickFolder(event);
    if (!dir) return false;
    if (host.generation() !== generation || event.sender.isDestroyed()) throw Error('The account or window changed.');
    host.assertSender(event);
    return apply(dir);
  }

  ipc.handle('harness:set-workspace', async (event, id: unknown, pickFolder: unknown) => {
    host.assertSender(event);
    if (typeof id !== 'string' || !id) throw Error('Invalid session.');
    return withWorkspace(event, pickFolder, dir => host.callEngine('setWorkspace', [id, dir ?? null]));
  });
  ipc.handle('harness:create', async (event, pickFolder: unknown, agentBinding?: unknown) => {
    host.assertSender(event);
    if (agentBinding !== undefined && (typeof agentBinding !== 'string' || !agentBinding.trim())) throw Error('Invalid partner.');
    return withWorkspace(event, pickFolder, async dir => {
      await host.callEngine('create', [dir, agentBinding]);
      return true;
    });
  });
}
