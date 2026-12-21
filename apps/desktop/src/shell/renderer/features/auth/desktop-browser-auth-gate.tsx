import { AuthParticleBackground } from '@nimiplatform/home-shell-ui/particle-background';
import { useCallback, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import authLogoImage from '../../assets/logo.png';
import { useAppStore } from '../../app-shell/providers/app-store';
import { DesktopBrowserAuthGate } from '@nimiplatform/kit/auth/shell';
import { E2E_IDS } from '../../testability/e2e-ids';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';

export function DesktopBrowserAuthGateSurface(props: { notice?: string | null; autoStart?: boolean }) {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const auth = bindings.app.commands.auth;
  const setAuthSession = useAppStore((state) => state.setAuthSession);
  const reportActionableReadiness = useCallback(() => {
    bindings.surfaceLifecycle.reportReadyCandidate();
  }, [bindings]);

  const handleRootMouseDown = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (!target || target.closest('button, input, textarea, select, a, [role="button"], [role="link"], [data-no-drag]')) return;
    void bindings.app.commands.startWindowDrag().catch(() => undefined);
  };

  return (
    <DesktopBrowserAuthGate
      background={({ isLogoHovered }) => <AuthParticleBackground isLogoHovered={isLogoHovered} profile="desktop" />}
      bridge={auth.oauthBridge}
      runtimeAccountBroker={auth.runtimeAccountBroker}
      logo={<img src={authLogoImage} alt="Nimi Logo" className="h-full w-full object-contain" />}
      notice={props.notice}
      description={t('Auth.browserSignInDescription', { defaultValue: '登录完成后，此窗口会自动继续。' })}
      continueLabel={t('Auth.browserSignInContinue', { defaultValue: '在浏览器中登录' })}
      pendingMessage={t('Auth.browserSignInPending', { defaultValue: '请在浏览器中完成登录' })}
      retryLabel={t('Auth.browserSignInRetry', { defaultValue: '重试' })}
      reopenLabel={t('Auth.browserSignInReopen', { defaultValue: '重新打开浏览器' })}
      endWaitLabel={t('Auth.browserSignInEndWait', { defaultValue: '结束等待' })}
      waitEndedMessage={t('Auth.browserSignInWaitEnded', { defaultValue: '已结束等待。如果已在浏览器中完成登录，Nimi 会以账户状态为准自动继续。' })}
      onRootPointerDown={handleRootMouseDown}
      onAuthenticated={(user) => setAuthSession(user)}
      onActionableReady={reportActionableReadiness}
      screenTestId={E2E_IDS.loginScreen}
      actionTestId={E2E_IDS.loginContinueButton}
      autoStart={props.autoStart}
    />
  );
}
