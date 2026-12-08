import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { NimiAppSession, NimiShellBootstrap, NimiShellElement } from '@nimiplatform/app-shell';
import { createDesktopNimiAppSession, registerNimiShellElements } from '@nimiplatform/app-shell/runtime';
import { notifyStudioAIConfigChanged } from '../../ai-studio-core/ai-config.js';
import { appId, appTitle, clearRuntimePlatformProjection } from './runtime-platform.js';
import { subscribeLabLocalAppSessionLoss } from './session-loss.js';
import { useLabNavigationOwner } from '../routes/app-navigation.js';
import { useLabTheme } from '../theme.js';

// A fresh session rereads AIConfig views that failed on the stale one.
function refreshAIConfigViews(): void {
  notifyStudioAIConfigChanged(window);
}

export function AuthGate({
  children,
  session,
}: {
  children: ReactNode;
  session?: NimiAppSession;
}) {
  const [ownedSession, setOwnedSession] = useState<NimiAppSession | null>(null);

  useEffect(() => {
    if (session) {
      setOwnedSession(null);
      return;
    }
    const created = createDesktopNimiAppSession();
    setOwnedSession(created);
    void created.start();
    return () => {
      created.dispose();
      setOwnedSession((current) => (current === created ? null : current));
    };
  }, [session]);

  const activeSession = session ?? ownedSession;
  if (!activeSession) {
    return null;
  }
  return <AuthGateInner activeSession={activeSession}>{children}</AuthGateInner>;
}

function AuthGateInner({
  children,
  activeSession,
}: {
  children: ReactNode;
  activeSession: NimiAppSession;
}) {
  const { setReady } = useLabNavigationOwner();
  const { scheme } = useLabTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<NimiShellElement | null>(null);
  const wasConnectedRef = useRef(false);

  const snapshot = useSyncExternalStore(
    (onStoreChange) => activeSession.subscribe(onStoreChange),
    () => activeSession.getSnapshot(),
    () => activeSession.getSnapshot(),
  );

  const connectedScope =
    snapshot.identity.status === 'signed-in' && snapshot.runtime.status === 'connected'
      ? snapshot.runtime.scope
      : null;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    registerNimiShellElements();

    const doc = container.ownerDocument;
    let createdBootstrapScript: HTMLScriptElement | null = null;
    if (!doc.getElementById('nimi-shell-bootstrap')) {
      const bootstrap: NimiShellBootstrap = {
        appId,
        displayName: appTitle,
        surfaceTone: scheme,
      };
      const script = doc.createElement('script');
      script.id = 'nimi-shell-bootstrap';
      script.type = 'application/json';
      script.textContent = JSON.stringify(bootstrap);
      (doc.head ?? doc.documentElement).appendChild(script);
      createdBootstrapScript = script;
    }

    const shell = doc.createElement('nimi-shell') as NimiShellElement;
    shell.setAttribute('app-id', appId);
    shell.setAttribute('surface-tone', scheme);
    shell.attachSession(activeSession, { autoStart: false });
    container.prepend(shell);
    shellRef.current = shell;

    return () => {
      shellRef.current = null;
      shell.remove();
      createdBootstrapScript?.remove();
    };
  }, [activeSession]);

  useEffect(() => {
    shellRef.current?.setAttribute('surface-tone', scheme);
  }, [scheme]);

  useEffect(() => {
    return subscribeLabLocalAppSessionLoss(() => {
      clearRuntimePlatformProjection();
      void activeSession.recheck().then(() => {
        const next = activeSession.getSnapshot();
        if (next.identity.status === 'signed-in' && next.runtime.status === 'connected') {
          refreshAIConfigViews();
        }
      });
    });
  }, [activeSession]);

  useEffect(() => {
    const connected = Boolean(connectedScope);
    setReady(connected);
    if (connected && !wasConnectedRef.current) {
      refreshAIConfigViews();
    }
    wasConnectedRef.current = connected;
  }, [connectedScope, setReady]);

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col overflow-hidden">
      {connectedScope ? (
        <div key={connectedScope.viewKey} className="min-h-0 flex-1 overflow-hidden">
          {children}
        </div>
      ) : null}
    </div>
  );
}
