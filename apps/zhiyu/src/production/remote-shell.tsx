import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@nimiplatform/kit/ui';
import { NimiAccountControl, NimiAppAccessGate, NimiConnectionDock, NimiConnectionTrigger, useNimiAppSession } from '@nimiplatform/kit/auth/app';
import type { NimiAppWebView } from '@nimiplatform/kit/core/app-session';
import type { NimiRendererHostFacadeV1, NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { ZhiyuFrame } from './surface.js';
import { ZhiyuNavigationOwner, useZhiyuNavigationOwner } from '../shell/app/navigation.js';
import { clearZhiyuCharacterHandoffHash, readZhiyuCharacterHandoff } from '../web/character-handoff.js';

type Host = NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;

function WebFrame({
  view,
  host,
  title,
  renderSurface,
}: {
  view: NimiAppWebView;
  host: Host;
  title: string;
  renderSurface?: ReactNode;
}) {
  const [handoff, setHandoff] = useState(() => readZhiyuCharacterHandoff(window.location.hash));
  const { navigation } = useZhiyuNavigationOwner();
  useEffect(() => {
    if (handoff && 'ref' in handoff) {
      clearZhiyuCharacterHandoffHash();
      void navigation.replace({ id: 'discover', sourceRef: handoff.ref });
    }
  }, [handoff, navigation]);

  return (
    <ZhiyuFrame
      host={host}
      client={view.scope?.client ?? null}
      appName={title}
      chromeTrailing={<NimiConnectionTrigger />}
    >
      {handoff && 'invalid' in handoff ? (
        <section role="alert" className="m-auto flex max-w-md flex-col items-start gap-3 p-6 text-sm">
          <p>此角色链接无效，请返回 Home 探索重新选择。</p>
          <Button
            size="sm"
            onClick={() => {
              clearZhiyuCharacterHandoffHash();
              setHandoff(null);
            }}
          >
            继续使用织羽
          </Button>
        </section>
      ) : renderSurface}
    </ZhiyuFrame>
  );
}

export function ZhiyuRemoteShell({
  host,
  title,
  web = false,
  renderSurface,
}: {
  readonly host: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;
  readonly title: string;
  readonly web?: boolean;
  readonly renderSurface?: ReactNode;
}) {
  const { snapshot } = useNimiAppSession();
  const connected = snapshot.identity.status === 'signed-in' && snapshot.runtime.status === 'connected';
  if (web) {
    return (
      <>
        <NimiAppAccessGate
          retainWebView
          title="与 Nimi 伙伴继续交流"
          externalAccountControl
          webApp={{
            description: '认识角色，与电脑上的伙伴继续对话。',
            introductionUrl: '/apps/zhiyu?from=zhiyu',
          }}
        >
          {view => (
            <ZhiyuNavigationOwner>
              <WebFrame view={view} host={host} title={title} renderSurface={renderSurface} />
            </ZhiyuNavigationOwner>
          )}
        </NimiAppAccessGate>
        {snapshot.identity.status === 'signed-in' && !snapshot.webView && <NimiConnectionDock />}
      </>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]">
      {!connected ? (
        <header className="zhiyu-remote-gate-header flex shrink-0 items-center justify-between gap-3 border-b border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-4 text-sm text-[var(--nimi-text-primary)]">
          <strong className="truncate font-semibold">{title}</strong>
          <NimiAccountControl hideSignedOut />
        </header>
      ) : null}
      <NimiAppAccessGate title="与 Nimi 伙伴继续交流" externalAccountControl>
        {scope => (
          <div className="min-h-0 flex-1 overflow-hidden">
            <ZhiyuNavigationOwner>
              <ZhiyuFrame
                host={host}
                client={scope.client}
                appName={title}
                chromeTrailing={<NimiAccountControl hideSignedOut />}
              >
                {renderSurface}
              </ZhiyuFrame>
            </ZhiyuNavigationOwner>
          </div>
        )}
      </NimiAppAccessGate>
    </div>
  );
}
