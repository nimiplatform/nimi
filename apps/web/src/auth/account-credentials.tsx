import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { HomeRecessedWell, HomeSettingsHeading as AccountHeading, HomeSettingsSection } from '@nimiplatform/home-shell-ui';
import { Button, FieldShell, IconButton, NimiText, StatusBadge, TextField } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import { ChevronRight, KeyRound, ShieldCheck, Link2, Copy, Monitor } from 'lucide-react';
import {
  disableNimiRealmTwoFactor,
  enableNimiRealmTwoFactor,
  linkNimiRealmOAuth,
  prepareNimiRealmTwoFactor,
  unlinkNimiRealmOAuth,
  updateNimiRealmPassword,
  type NimiRealmTwoFactorPrepareOutput,
} from '@nimiplatform/sdk/realm';
import { requestGoogleIdToken } from '@nimiplatform/kit/auth';
import { createWebAccountRealm } from './browser-realm.js';
import { recheckWebAccount } from './account-terminal-state.js';
import { beginTikTokAccountLink, getWebGoogleClientId, getWebTikTokClientId } from './web-provider-link.js';
import { AccountFeedback } from './account-center-layout.js';
import { useAccountCopy } from './account-center-copy.js';

export function AccountCredentials({
  user,
  onSaved,
}: {
  user: Record<string, unknown>;
  onSaved: (user: Record<string, unknown>) => void;
}) {
  const c = useAccountCopy();
  const { t } = useTranslation();
  const [oldPassword, setOldPassword] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [currentCode, setCurrentCode] = useState('');
  const [newCode, setNewCode] = useState('');
  const [setup, setSetup] = useState<NimiRealmTwoFactorPrepareOutput | null>(null);
  const [busy, setBusy] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const providers = new Set(
    Array.isArray(user.oauthProviders) ? user.oauthProviders.map(String) : [],
  );
  const twoFactor = user.isTwoFactorEnabled === true;
  async function action(work: () => Promise<void>, success: string, refreshAccount = true) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (!active.current) return;
      await work();
      if (!active.current) return;
      setMessage(success);
      if (!refreshAccount) return;
      try {
        const next = await recheckWebAccount(String(user.id));
        if (!active.current) return;
        if (!next || next.id !== user.id) throw new Error(c('changed'));
        onSaved(next);
      } catch {
        if (active.current) setError(c('refreshedFailed'));
      }
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : c('unavailable'));
    } finally {
      if (active.current) setBusy(false);
    }
  }
  if (passwordChanged) return <>
    <AccountHeading title={t('Account.passwordUpdated')} description={c('passwordSignInAgain')} />
    <Button tone="primary" className="self-start" asChild>
      <Link to="/login?returnTo=%2Faccount%2Fsecurity">{t('Account.backToLogin')}</Link>
    </Button>
  </>;
  return (
    <>
      <AccountHeading title={c('security')} description={c('securityIntro')} />
      <AccountFeedback error={error} message={message} />
      <HomeSettingsSection title={c('securityHint')}>
        <HomeRecessedWell className="divide-y divide-[var(--nimi-border-subtle)] py-1">
          <details className="ac-security-detail">
            <summary>
              <KeyRound size={20} aria-hidden="true" />
              <span>
                <NimiText role="label">{c('password')}</NimiText>
                <NimiText role="caption">{c('passwordHint')}</NimiText>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </summary>
            <form
              className="ac-detail-content"
              onSubmit={(event) => {
                event.preventDefault();
                void action(async () => {
                  if (password !== repeat) throw new Error(c('passwordMismatch'));
                  if (password.length < 12) throw new Error(t('Account.passwordTooShort'));
                  await updateNimiRealmPassword(createWebAccountRealm(String(user.id)), { newPassword: password, ...(user.hasPassword ? { oldPassword } : {}) });
                  if (active.current) {
                    setPasswordChanged(true);
                    setOldPassword('');
                    setPassword('');
                    setRepeat('');
                  }
                }, t('Account.passwordUpdated'), false);
              }}
            >
              {user.hasPassword === true && <FieldShell label={c('oldPassword')}>
                <TextField type="password" autoComplete="current-password" required disabled={busy}
                  value={oldPassword} onChange={event => setOldPassword(event.target.value)} />
              </FieldShell>}
              <FieldShell label={c('newPassword')}>
                <TextField
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                />
              </FieldShell>
              <FieldShell label={c('repeatPassword')}>
                <TextField
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                  value={repeat}
                  onChange={(event) => setRepeat(event.target.value)}
                  disabled={busy}
                />
              </FieldShell>
              <Button tone="primary" type="submit" className="self-start" disabled={busy || !password || !repeat}>
                {t('Account.updatePassword')}
              </Button>
            </form>
          </details>
          <details className="ac-security-detail">
            <summary>
              <ShieldCheck size={20} aria-hidden="true" />
              <span>
                <span className="flex flex-wrap items-center gap-2">
                  <NimiText role="label">{c('twoFactor')}</NimiText>
                  <StatusBadge tone={twoFactor ? 'success' : 'neutral'}>
                    {c(twoFactor ? 'enabled' : 'notEnabled')}
                  </StatusBadge>
                </span>
                <NimiText role="caption">{c('twoFactorHint')}</NimiText>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </summary>
            <div className="ac-detail-content">
              {twoFactor ? (
                <FieldShell label={t('Account.currentTwoFaCode')}>
                  <TextField
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={currentCode}
                    onChange={(event) => setCurrentCode(event.target.value.replace(/\D/g, ''))}
                    disabled={busy}
                  />
                </FieldShell>
              ) : null}
              {!setup ? (
                <div className="ac-actions">
                  <Button
                    tone="primary"
                    disabled={busy || (twoFactor && currentCode.length !== 6)}
                    onClick={() =>
                      void action(async () => {
                        const prepared = await prepareNimiRealmTwoFactor(
                          createWebAccountRealm(String(user.id)),
                          twoFactor ? { code: currentCode } : {},
                        );
                        if (active.current) {
                          setSetup(prepared);
                          setNewCode('');
                        }
                      }, t('Account.twoFaPrepared'))
                    }
                  >
                    {t(twoFactor ? 'Account.replaceTwoFa' : 'Account.prepareTwoFa')}
                  </Button>
                  {twoFactor ? (
                    <Button
                      tone="secondary"
                      type="button"
                      disabled={busy || currentCode.length !== 6}
                      onClick={() =>
                        void action(async () => {
                          await disableNimiRealmTwoFactor(createWebAccountRealm(String(user.id)), {
                            code: currentCode,
                          });
                          if (active.current) {
                            setSetup(null);
                            setCurrentCode('');
                          }
                        }, t('Account.twoFaDisabled'))
                      }
                    >
                      {t('Account.disableTwoFa')}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <NimiText role="helper">{c('setupHint')}</NimiText>
                  <div className="space-y-1.5">
                    <NimiText role="label">{c('setupKey')}</NimiText>
                    <div className="ac-secret">
                      <code>{setup.secret}</code>
                      <IconButton
                        icon={<Copy size={17} />}
                        aria-label={c('copySetupKey')}
                        onClick={() => {
                          void navigator.clipboard
                            .writeText(setup.secret)
                            .catch(() => setError(c('copyFailed')));
                        }}
                      />
                    </div>
                  </div>
                  <FieldShell label={t('Account.newTwoFaCode')}>
                    <TextField
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={newCode}
                      onChange={(event) => setNewCode(event.target.value.replace(/\D/g, ''))}
                      disabled={busy}
                    />
                  </FieldShell>
                  <div className="ac-actions">
                    <Button
                      tone="primary"
                      disabled={busy || newCode.length !== 6}
                      onClick={() =>
                        void action(async () => {
                          await enableNimiRealmTwoFactor(createWebAccountRealm(String(user.id)), {
                            challengeId: setup.challengeId,
                            code: newCode,
                          });
                          if (active.current) {
                            setSetup(null);
                            setNewCode('');
                            setCurrentCode('');
                          }
                        }, t('Account.twoFaEnabled'))
                      }
                    >
                      {t('Account.confirmTwoFa')}
                    </Button>
                    <Button
                      tone="secondary"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setSetup(null);
                        setNewCode('');
                      }}
                    >
                      {c('cancel')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </details>
          <details className="ac-security-detail">
            <summary>
              <Link2 size={20} aria-hidden="true" />
              <span>
                <NimiText role="label">{c('connected')}</NimiText>
                <NimiText role="caption">{c('connectedHint')}</NimiText>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </summary>
            <div className="ac-detail-content">
              {(['GOOGLE', 'TIKTOK'] as const).map((provider) => (
                <div className="flex flex-wrap items-center justify-between gap-2" key={provider}>
                  <div className="flex flex-col gap-1">
                    <NimiText role="label">{provider === 'GOOGLE' ? 'Google' : 'TikTok'}</NimiText>
                    <NimiText role="caption">{c(providers.has(provider) ? 'linked' : 'notLinked')}</NimiText>
                  </div>
                  <Button
                    type="button"
                    tone="secondary"
                    disabled={busy || (provider === 'TIKTOK' && !providers.has(provider) && !getWebTikTokClientId())}
                    onClick={() =>
                      void action(
                        async () => {
                          if (providers.has(provider)) {
                            await unlinkNimiRealmOAuth(createWebAccountRealm(String(user.id)), provider);
                            return;
                          }
                          if (provider === 'TIKTOK') {
                            await beginTikTokAccountLink(String(user.id));
                            return;
                          }
                          const clientId = getWebGoogleClientId();
                          if (!clientId) throw new Error(t('Account.googleNotConfigured'));
                          const idToken = await requestGoogleIdToken(clientId);
                          await linkNimiRealmOAuth(createWebAccountRealm(String(user.id)), {
                            provider: 'GOOGLE', expectedAccountId: String(user.id),
                            idToken,
                          });
                        },
                        t(
                          provider === 'GOOGLE'
                            ? providers.has(provider)
                              ? 'Account.googleUnlinked'
                              : 'Account.googleLinked'
                            : providers.has(provider)
                              ? 'Account.tiktokUnlinked'
                              : 'Account.tiktokOpening',
                        ),
                      )
                    }
                  >
                    {t(
                      provider === 'GOOGLE'
                        ? providers.has(provider)
                          ? 'Account.unlinkGoogle'
                          : 'Account.linkGoogle'
                        : providers.has(provider)
                          ? 'Account.unlinkTiktok'
                          : 'Account.linkTiktok',
                    )}
                  </Button>
                </div>
              ))}
            </div>
          </details>
        </HomeRecessedWell>
      </HomeSettingsSection>
      <HomeRecessedWell
        as={Link}
        to="/account/sessions"
        interactive
        className="flex items-center gap-4"
      >
        <Monitor size={20} aria-hidden="true" className="text-[var(--nimi-text-muted)]" />
        <NimiText role="label" className="flex-1">{c('sessionShortcut')}</NimiText>
        <ChevronRight size={16} aria-hidden="true" className="text-[var(--nimi-text-muted)]" />
      </HomeRecessedWell>
    </>
  );
}
