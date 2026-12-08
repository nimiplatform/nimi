import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type {
  NimiAppSession,
  NimiAppSessionSnapshot,
  NimiShellBootstrap,
  NimiShellElement,
  NimiShellSurfaceTone,
} from '@nimiplatform/app-shell';

export function useNimiAppSessionSnapshot(session: NimiAppSession): NimiAppSessionSnapshot {
  return useSyncExternalStore(
    (onStoreChange) => session.subscribe(onStoreChange),
    () => session.getSnapshot(),
    () => session.getSnapshot(),
  );
}

export function NimiShellContainer({
  session,
  appId,
  displayName,
  description,
  introductionUrl,
  surfaceTone = 'auto',
  className = 'flex h-full min-h-0 flex-col',
  children,
}: {
  readonly session: NimiAppSession;
  readonly appId: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly introductionUrl?: string;
  readonly surfaceTone?: NimiShellSurfaceTone;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<NimiShellElement | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const doc = container.ownerDocument;
    let createdBootstrapScript: HTMLScriptElement | null = null;
    if (!doc.getElementById('nimi-shell-bootstrap')) {
      const bootstrap: NimiShellBootstrap = {
        appId,
        ...(displayName ? { displayName } : {}),
        ...(description ? { description } : {}),
        ...(introductionUrl ? { introductionUrl } : {}),
        ...(session.officialWebBaseUrl ? { officialWebBaseUrl: session.officialWebBaseUrl } : {}),
        surfaceTone,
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
    shell.setAttribute('surface-tone', surfaceTone);
    shell.attachSession(session, { autoStart: false });
    container.prepend(shell);
    shellRef.current = shell;

    return () => {
      shellRef.current = null;
      shell.remove();
      createdBootstrapScript?.remove();
    };
  }, [session, appId, displayName, description, introductionUrl]);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    shell.setAttribute('surface-tone', surfaceTone);
  }, [surfaceTone]);

  return (
    <div ref={containerRef} className={className}>
      {children}
    </div>
  );
}
