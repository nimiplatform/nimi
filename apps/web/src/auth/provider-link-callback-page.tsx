import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ReasonCode, createNimiError } from '@nimiplatform/sdk/types';
import { BROWSER_SESSION_RESPONSE, runWebBrowserSessionLogin } from './browser-realm.js';
import { completeTikTokAccountOAuth } from './web-provider-link.js';
import { postLoginAccountPath } from './account-center-model.js';
import { readValidatedOauthNext } from './oauth-continuation.js';
import './account-center.css';

type LoginDestination = { oauthNext?: string; returnTo?: string; lang?: string };
type PendingTwoFactor = LoginDestination & { tempToken: string };

function finishLogin({ oauthNext, returnTo, lang }: LoginDestination, expiredMessage: string): void {
  if (!oauthNext) {
    window.location.replace(postLoginAccountPath(returnTo, lang));
    return;
  }
  const validated = readValidatedOauthNext(`?oauth_next=${encodeURIComponent(oauthNext)}`);
  if (!validated || validated !== oauthNext) throw new Error(expiredMessage);
  window.location.assign(validated);
}

export function ProviderLinkCallbackPage() {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [twoFactor, setTwoFactor] = useState<PendingTwoFactor | null>(null);
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const completion = useRef<ReturnType<typeof completeTikTokAccountOAuth> | null>(null);
  useEffect(() => {
    let active = true;
    completion.current ??= completeTikTokAccountOAuth(window.location.search, t('Account.oauthAccountUnavailable'));
    void completion.current.then((result) => {
      if (!active) return;
      if (result.mode === 'link') {
        window.location.replace('/account');
        return;
      }
      const loginResult = result.loginResult;
      if (!loginResult || loginResult.loginState === 'blocked') {
        throw new Error(loginResult?.blockedReason || t('Account.tiktokLoginRejected'));
      }
      if (loginResult.loginState === 'needs_2fa') {
        const tempToken = String(loginResult.tempToken || '').trim();
        if (!tempToken) throw new Error(t('Account.twoFaTransactionMissing'));
        setTwoFactor({ tempToken, oauthNext: result.oauthNext, returnTo: result.returnTo, lang: result.lang });
        return;
      }
      finishLogin(result, t('Account.oauthContinuationExpired'));
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason || t('Account.oauthLinkFailed')));
    });
    return () => { active = false; };
  }, [t]);
  const verifyTwoFactor = (event: FormEvent) => {
    event.preventDefault();
    if (!twoFactor || code.length !== 6 || pending) return;
    setPending(true);
    setError(null);
    void runWebBrowserSessionLogin(async (realm) => {
      const response = await realm.auth.verify2Fa({
        path: {},
        body: { tempToken: twoFactor.tempToken, code },
      }, BROWSER_SESSION_RESPONSE);
      if (response && typeof response === 'object' && ('accessToken' in response || 'refreshToken' in response)) {
        throw createNimiError({
          message: t('Account.bearerForbidden'),
          reasonCode: ReasonCode.SDK_REALM_AUTH_RESPONSE_INVALID,
          actionHint: 'check_realm_auth_response',
          source: 'sdk',
        });
      }
    }, '').then(() => {
      finishLogin(twoFactor, t('Account.oauthContinuationExpired'));
    }).catch((reason) => {
      setError(reason instanceof Error ? reason.message : String(reason || t('Account.twoFaFailed')));
    }).finally(() => {
      setPending(false);
    });
  };

  return (
    <main className="web-account-status ac-entry" role={error ? 'alert' : 'status'}>
      <Link reloadDocument to="/" className="web-wordmark ac-brand">
        <img src="/logo.svg" alt="" width={28} height={28} />
        <span>Nimi</span>
      </Link>
      <section className="web-account-form ac-section">
        <h1>{error ? t('Account.oauthFailedTitle') : twoFactor ? t('Account.enterTwoFaCode') : t('Account.completingOauth')}</h1>
        {twoFactor ? (
          <form onSubmit={verifyTwoFactor}>
            <label className="ac-field">
              <span>{t('Account.sixDigitCodePlaceholder')}</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                required
                disabled={pending}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder={t('Account.sixDigitCodePlaceholder')}
              />
            </label>
            <button type="submit" className="ac-button" disabled={pending || code.length !== 6}>
              {pending ? t('Account.pleaseWait') : t('Account.continue')}
            </button>
          </form>
        ) : null}
        {error ? (
          <>
            <p className="ac-feedback ac-feedback--error">{error}</p>
            <Link className="ac-text-link" to="/login">{t('Account.backToLogin')}</Link>
          </>
        ) : null}
      </section>
    </main>
  );
}
