import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { LoadingSkeleton, InlineAlert } from '@nimiplatform/kit/ui';
import type { NimiAppSession, NimiShellBootstrap, NimiShellElement } from '@nimiplatform/app-shell';
import { registerNimiShellElements } from '@nimiplatform/app-shell/runtime';
import type { NimiRendererHostBindingV1, NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { appId } from '../shell/auth/app-identity.js';
import { useTranslation } from '../shell/i18n/index.js';
import { useLabTheme } from '../shell/theme.js';

const Lab = lazy(async () => ({ default: (await import('../shell/App.js')).App }));

export function LabWebApp({ connection, rendererHost, configurationErrors }: {
  connection: NimiAppSession;
  rendererHost: NimiRendererHostBindingV1<NimiRendererHostMethodMap>;
  configurationErrors: readonly string[];
}) {
  const { t } = useTranslation();
  const { scheme } = useLabTheme();
  const snapshot = useSyncExternalStore(
    (onStoreChange) => connection.subscribe(onStoreChange),
    () => connection.getSnapshot(),
    () => connection.getSnapshot(),
  );
  const shellHostRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<NimiShellElement | null>(null);

  const title = t('Auth.web.title');
  const description = t('Auth.web.intro');

  useLayoutEffect(() => {
    if (configurationErrors.length) return;
    const container = shellHostRef.current;
    if (!container) return;
    registerNimiShellElements();

    const doc = container.ownerDocument;
    let createdBootstrapScript: HTMLScriptElement | null = null;
    if (!doc.getElementById('nimi-shell-bootstrap')) {
      const bootstrap: NimiShellBootstrap = {
        appId,
        displayName: title,
        description,
        introductionUrl: '/apps/lab?from=lab',
        ...(connection.officialWebBaseUrl ? { officialWebBaseUrl: connection.officialWebBaseUrl } : {}),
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
    shell.attachSession(connection, { autoStart: false });
    container.prepend(shell);
    shellRef.current = shell;

    return () => {
      shellRef.current = null;
      shell.remove();
      createdBootstrapScript?.remove();
    };
  }, [configurationErrors.length, connection, title, description]);

  useEffect(() => {
    shellRef.current?.setAttribute('surface-tone', scheme);
  }, [scheme]);

  if (configurationErrors.length) {
    return <InlineAlert tone="warning">{t('Auth.web.configure')} {configurationErrors.join(', ')}</InlineAlert>;
  }

  const webView = snapshot.identity.status === 'signed-in' ? snapshot.webView : null;

  return (
    <div ref={shellHostRef} className="lab-web-shell">
      {webView ? (
        <div className="lab-web-workbench">
          <Suspense fallback={<LoadingSkeleton lines={4} />}>
            <Lab key={webView.viewKey} rendererHost={rendererHost} webView={webView} />
          </Suspense>
        </div>
      ) : null}
    </div>
  );
}
