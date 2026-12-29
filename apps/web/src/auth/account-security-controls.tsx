import { useEffect, useRef, useState } from 'react';
import { HomeLoginSessionList, HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import { Button, ConfirmDialog, InlineAlert, NimiText } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import type { RealmModel } from '@nimiplatform/sdk/realm';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { createWebAccountRealm, runWebBrowserSessionChange, webBrowserSessionRevision, webRealmOrigin } from './browser-realm.js';
import { AccountFeedback } from './account-center-layout.js';
import { accountReadProblem, useAccountCopy } from './account-center-copy.js';
import {
  clearAccountTerminationIntent,
  getAccountTerminationIntent,
  type AccountTerminationReceipt,
} from './account-terminal-state.js';

type SessionPage = RealmModel<'AccountSessionListDto'>;
export function AccountSecurityControls({
  accountId,
  section,
  onSignedOut,
  onVerifyAgain,
  onDeleted,
}: {
  section: 'sessions' | 'delete';
  accountId: string;
  onSignedOut: () => void;
  onVerifyAgain: () => void;
  onDeleted: (receipt: AccountTerminationReceipt) => void;
}) {
  const { t, i18n } = useTranslation();
  const c = useAccountCopy();
  const isZh = i18n.language.startsWith('zh');
  const date = (value: string) => new Date(value).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'medium' });
  const [page, setPage] = useState<SessionPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<'others' | SessionPage['items'][number] | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const alive = useRef(true);
  const [loginRevision] = useState(webBrowserSessionRevision);
  const current = () => alive.current && loginRevision === webBrowserSessionRevision();
  const loadSequence = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = async (cursor?: string) => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError(null);
    try {
      if (!current() || sequence !== loadSequence.current) return;
      const next = await createWebAccountRealm(accountId).generated.listMyAccountSessions({
        path: {},
        query: { expectedAccountId: accountId, limit: 20, ...(cursor ? { cursor } : {}) },
      });
      if (current() && sequence === loadSequence.current)
        setPage((old) => ({
          ...next,
          items: cursor && old ? [...old.items, ...next.items] : next.items,
        }));
    } catch (reason) {
      if (current() && sequence === loadSequence.current)
        setError(accountReadProblem(reason, c));
    } finally {
      if (alive.current && sequence === loadSequence.current) setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [accountId]);

  const revokeSelected = async () => {
    if (!revoke || busy || !current()) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const realm = createWebAccountRealm(accountId);
      const body = { expectedAccountId: accountId };
      await runWebBrowserSessionChange(
        accountId,
        () => revoke === 'others'
          ? realm.generated.revokeMyOtherAccountSessions({ path: {}, body })
          : realm.generated.revokeMyAccountSession({ path: { sessionId: revoke.id }, body }),
        ({ currentRevoked }) => {
          if (currentRevoked) onSignedOut();
          return currentRevoked;
        },
      );
      if (!current()) return;
      setRevoke(null);
      setFeedback(t('AccountSecurity.revoked'));
      await load();
    } catch (reason) {
      if (current()) {
        setRevoke(null);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const deleteAccount = async () => {
    if (!acknowledged || busy || !current()) return;
    setBusy(true);
    setError(null);
    try {
      let intent;
      try {
        intent = getAccountTerminationIntent(
          window.sessionStorage,
          webRealmOrigin(),
          accountId,
          () => crypto.randomUUID(),
        );
      } catch {
        throw new Error(t('AccountSecurity.storageUnavailable'));
      }
      try {
        await runWebBrowserSessionChange(
          accountId,
          () => createWebAccountRealm(accountId).generated.terminateCurrentAccount({ path: {}, body: intent }),
          (result) => {
            // The account page owns the receipt even after leaving this route.
            // runWebBrowserSessionChange already checked the initiating login.
            if (result.operation_id !== intent.operation_id)
              throw new Error(t('AccountSecurity.invalidReceipt'));
            try {
              clearAccountTerminationIntent(window.sessionStorage, webRealmOrigin(), intent);
            } catch {
              /* The confirmed server result is still authoritative. */
            }
            onDeleted(result);
            return true;
          },
        );
      } catch (reason) {
        if (!current()) return;
        const code = extractNimiErrorFields(reason).reasonCode;
        if (code === 'AUTH_RECENT_LOGIN_REQUIRED') {
          setPage((old) => (old ? { ...old, recentAuthentication: false } : old));
          setError(t('AccountSecurity.freshRequired'));
        } else if (code === 'ADMIN_LAST_ACTIVE_REQUIRED') {
          setUncertain(false); setError(t('AccountSecurity.lastAdmin'));
        } else if (code === 'AUTH_ACCOUNT_CONTEXT_CHANGED')
          setError(t('AccountSecurity.accountChanged'));
        else {
          setUncertain(true);
          setError(t('AccountSecurity.unknown'));
        }
      }
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  if (section === 'sessions') {
    const currentAction = isZh ? '退出当前浏览器登录' : 'Sign out of this browser';
    const title = revoke === 'others'
      ? t('AccountSecurity.revokeOthers')
      : revoke?.current ? currentAction : t('AccountSecurity.revoke');
    const consequence = revoke === 'others'
      ? t('AccountSecurity.othersConfirm')
      : revoke?.current
        ? (isZh ? '此浏览器将退出登录。你需要重新登录才能继续使用账号。' : 'You’ll need to sign in again to use your account in this browser.')
        : revoke ? `${t('AccountSecurity.created')} ${date(revoke.createdAt)} · ${t('AccountSecurity.revokeConfirm')}` : '';
    return (
      <>
        <HomeLoginSessionList
          title={isZh ? '有效登录会话' : 'Active sessions'}
          description={t('AccountSecurity.sessionsBody')}
          rows={page?.items ?? []}
          busy={busy}
          loading={loading}
          labels={{
            current: t('AccountSecurity.current'),
            other: t('AccountSecurity.other'),
            created: (time) => `${t('AccountSecurity.created')} ${date(time)}`,
            verified: (time) => `${t('AccountSecurity.verified')} ${date(time)}`,
            revokeCurrent: currentAction,
            revoke: t('AccountSecurity.revoke'),
            refresh: page ? c('refresh') : t('AccountSecurity.retry'),
            more: t('AccountSecurity.loadMore'),
            revokeOthers: t('AccountSecurity.revokeOthers'),
          }}
          onSelect={setRevoke}
          onRefresh={() => void load()}
          onMore={page?.nextCursor ? () => void load(page.nextCursor!) : undefined}
        >
          <AccountFeedback error={error} message={feedback} />
          {loading && <p role="status">{t('AccountSecurity.loading')}</p>}
        </HomeLoginSessionList>
        <ConfirmDialog
          open={Boolean(revoke)}
          title={title}
          message={consequence}
          confirmLabel={t('AccountSecurity.confirm')}
          cancelLabel={t('AccountSecurity.cancel')}
          confirmTone="danger"
          loading={busy}
          onConfirm={revokeSelected}
          onClose={() => { if (!busy) setRevoke(null); }}
        />
      </>
    );
  }

  return (
    <>
      <HomeRecessedWell as="section" className="flex flex-col items-start gap-3" aria-label={t('AccountSecurity.deleteTitle')}>
        <InlineAlert tone="danger">{t('AccountSecurity.deleteBody')}</InlineAlert>
        {!deleteOpen ? (
          <Button tone="secondary" onClick={() => setDeleteOpen(true)}>
            {t('AccountSecurity.deleteStart')}
          </Button>
        ) : (
          <>
            <NimiText role="body">{t('AccountSecurity.localEffect')}</NimiText>
            <NimiText role="body">{t('AccountSecurity.retained')}</NimiText>
            {!page && !uncertain ? (
              loading ? (
                <p role="status">{t('AccountSecurity.loading')}</p>
              ) : <Button type="button" onClick={() => void load()}>{t('AccountSecurity.retry')}</Button>
            ) : !page?.recentAuthentication && !uncertain ? (
              <>
                <NimiText role="body">{t('AccountSecurity.freshRequired')}</NimiText>
                <Button type="button" disabled={busy} onClick={onVerifyAgain}>
                  {t('AccountSecurity.reauthenticate')}
                </Button>
              </>
            ) : (
              <>
                <label className="flex items-start gap-2 text-sm text-[var(--nimi-text-primary)]">
                  <input
                    type="checkbox"
                    className="mt-1 shrink-0"
                    checked={acknowledged}
                    onChange={(event) => setAcknowledged(event.target.checked)}
                    disabled={busy}
                  />
                  {t('AccountSecurity.acknowledge')}
                </label>
                <Button
                  tone="danger"
                  type="button"
                  disabled={!acknowledged || busy}
                  onClick={() => void deleteAccount()}
                >
                  {busy
                    ? t('AccountSecurity.checking')
                    : t('AccountSecurity.deleteFinal')}
                </Button>
                {uncertain ? (
                  <Button type="button" disabled={busy} onClick={onVerifyAgain}>
                    {t('AccountSecurity.reauthenticate')}
                  </Button>
                ) : null}
              </>
            )}
          </>
        )}
      </HomeRecessedWell>
      <AccountFeedback error={error} message={feedback} />
    </>
  );
}
