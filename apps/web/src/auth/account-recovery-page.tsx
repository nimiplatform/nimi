import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { createWebAccountAuthAdapter } from './web-account-adapter.js';
import { createWebBrowserRealm } from './browser-realm.js';
import { Button, InlineAlert, TextField } from '@nimiplatform/kit/ui';
import { AccountEntryPanel } from './account-entry-panel.js';

export function AccountRecoveryPage() {
  const { t } = useTranslation();
  const adapter = useMemo(() => createWebAccountAuthAdapter(), []);
  const [stage, setStage] = useState<'email' | 'verify' | 'done'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [authenticator, setAuthenticator] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<void>) => {
    setPending(true);
    setError(null);
    try { await work(); } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason || t('Account.recoveryFailed')));
    } finally { setPending(false); }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (stage === 'email') {
      void run(async () => {
        const result = await adapter.requestEmailOtp(email.trim());
        if (!result.success) throw new Error(result.message || t('Account.otpSendFailed'));
        setStage('verify');
      });
    } else if (stage === 'verify') {
      void run(async () => {
        await createWebBrowserRealm().generated.recoverPassword({ path: {}, body: {
          email: email.trim(), code, newPassword: password, ...(authenticator ? { authenticatorCode: authenticator } : {}),
        } });
        setPassword(''); setCode(''); setAuthenticator('');
        setStage('done');
      });
    }
  };

  const loginSearch = typeof window === 'undefined' ? '' : window.location.search;

  return (
    <AccountEntryPanel title={t('Account.recoverTitle')}>
      {stage === 'done' ? (
        <>
          <p>{t('Account.passwordUpdated')}</p>
          <Link className="text-sm font-semibold text-[var(--nimi-status-info-soft-text)] hover:underline" to={{ pathname: '/login', search: loginSearch }}>
            {t('Account.backToLogin')}
          </Link>
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submit}>
          {stage === 'email' ? (
            <div className="grid gap-1.5 text-sm">
              <span>{t('Account.emailPlaceholder')}</span>
              <TextField aria-label={t('Account.emailPlaceholder')}
                type="email"
                autoComplete="email"
                autoFocus
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('Account.emailPlaceholder')}
              />
            </div>
          ) : null}
          {stage === 'verify' ? (
            <>
              <div className="grid gap-1.5 text-sm">
                <span>{t('Account.sixDigitCodePlaceholder')}</span>
                <TextField aria-label={t('Account.sixDigitCodePlaceholder')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder={t('Account.sixDigitCodePlaceholder')}
                />
              </div>
              <div className="grid gap-1.5 text-sm">
                <span>{t('Account.recoveryAuthenticator')}</span>
                <TextField aria-label={t('Account.recoveryAuthenticator')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  value={authenticator}
                  onChange={(e) => setAuthenticator(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
              </div>
              <div className="grid gap-1.5 text-sm">
                <span>{t('Account.newPasswordPlaceholder')}</span>
                <TextField aria-label={t('Account.newPasswordPlaceholder')}
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              <Button
                disabled={pending}
                type="button"
                tone="secondary"
                onClick={() => {
                  setStage('email');
                  setCode('');
                  setError(null);
                }}
              >
                {t('Account.requestNewRecoveryCode')}
              </Button>
            </>
          ) : null}
          {error ? <InlineAlert role="alert" tone="danger">{error}</InlineAlert> : null}
          <Button disabled={pending} type="submit" tone="primary">
            {pending ? t('Account.pleaseWait') : stage === 'verify' ? t('Account.updatePassword') : t('Account.continue')}
          </Button>
          <Link className="w-fit text-sm font-semibold text-[var(--nimi-status-info-soft-text)] hover:underline" to={{ pathname: '/login', search: loginSearch }}>
            {t('Account.backToLogin')}
          </Link>
        </form>
      )}
    </AccountEntryPanel>
  );
}
