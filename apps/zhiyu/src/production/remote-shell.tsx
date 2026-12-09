import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@nimiplatform/kit/ui';
import type { NimiAppSession, NimiAppWebView, NimiShellSurfaceTone } from '@nimiplatform/app-shell';
import type { NimiRendererHostFacadeV1, NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { ZhiyuFrame } from './surface.js';
import { ZhiyuNavigationOwner, useZhiyuNavigationOwner } from '../shell/app/navigation.js';
import { clearZhiyuCharacterHandoffHash, readZhiyuCharacterHandoff } from '../web/character-handoff.js';
import { NimiShellContainer, useNimiAppSessionSnapshot } from './app-shell-host.js';

type Host = NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;

export function ZhiyuWebFrame({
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
      chromeTrailing={<nimi-status-pill variant="compact" align="end" />}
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
  session,
  host,
  title,
  web = false,
  surfaceTone = 'auto',
  renderSurface,
}: {
  readonly session: NimiAppSession;
  readonly host: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;
  readonly title: string;
  readonly web?: boolean;
  readonly surfaceTone?: NimiShellSurfaceTone;
  readonly renderSurface?: ReactNode;
}) {
  const snapshot = useNimiAppSessionSnapshot(session);
  const webView = snapshot.identity.status === 'signed-in' ? snapshot.webView : null;
  const connectedScope =
    snapshot.identity.status === 'signed-in' && snapshot.runtime.status === 'connected'
      ? snapshot.runtime.scope
      : null;

  if (web) {
    return (
      <NimiShellContainer
        session={session}
        appId="nimi.zhiyu"
        displayName="与 Nimi 伙伴继续交流"
        description="认识角色，与电脑上的伙伴继续对话。"
        introductionUrl="/apps/zhiyu?from=zhiyu"
        surfaceTone={surfaceTone}
        className="flex h-full min-h-0 flex-col bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]"
      >
        {webView ? (
          <div className="min-h-0 flex-1 overflow-hidden">
            <ZhiyuNavigationOwner key={webView.viewKey} viewKey={webView.viewKey} runtimeSignal={webView.scope?.signal ?? null}>
              <ZhiyuWebFrame view={webView} host={host} title={title} renderSurface={renderSurface} />
            </ZhiyuNavigationOwner>
          </div>
        ) : null}
      </NimiShellContainer>
    );
  }

  return (
    <NimiShellContainer
      session={session}
      appId="nimi.zhiyu"
      displayName={title}
      surfaceTone={surfaceTone}
      className="flex h-full min-h-0 flex-col bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]"
    >
      {connectedScope ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <ZhiyuNavigationOwner key={connectedScope.viewKey} viewKey={connectedScope.viewKey} runtimeSignal={connectedScope.signal}>
            <ZhiyuFrame
              host={host}
              client={connectedScope.client}
              appName={title}
              chromeTrailing={<nimi-status-pill variant="compact" align="end" />}
            >
              {renderSurface}
            </ZhiyuFrame>
          </ZhiyuNavigationOwner>
        </div>
      ) : null}
    </NimiShellContainer>
  );
}
