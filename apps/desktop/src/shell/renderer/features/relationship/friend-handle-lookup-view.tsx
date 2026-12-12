import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, FieldShell, InlineAlert, TextField, TextareaField } from '@nimiplatform/kit/ui';
import { LockKeyhole, Send, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useAppStore, useAppStoreApi } from '../../app-shell/providers/app-store.js';
import { captureAccountActionScope } from '../../app-shell/providers/account-action-scope.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import {
  MAX_FRIEND_REQUEST_MESSAGE_LENGTH,
  requestFriendByHandle,
  type FriendHandleRequestResult,
} from './friend-handle-lookup.js';
import { MyHandleShareCard } from './my-handle-share-card.js';

export type FriendHandleLookupViewProps = {
  autoFocus?: boolean;
  initialHandle?: string;
  myHandle?: string;
  onSuccess?: () => void;
  onBackToFriends?: () => void;
  onOpenSentRequests?: () => void;
  onOpenReceivedRequests?: () => void;
};

function FriendGreeting() {
  return (
    <svg viewBox="0 0 124 88" aria-hidden="true" className="hidden w-28 shrink-0 sm:block">
      <g fill="var(--nimi-action-primary-bg)">
        <path opacity=".1" d="M7 42a38 32 0 1 1 76 0 38 32 0 1 1-76 0" />
        <path d="M16 39c0-15 12-25 29-25s30 10 30 25-12 25-30 25c-4 0-8-.5-11-1.5L21 69l2-14c-4-4-7-10-7-16Z" />
        <path d="M96 5q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9Z" />
        <circle cx="114" cy="29" r="2.5" opacity=".5" />
      </g>
      <path d="M58 58c0-12 10-21 25-21s26 9 26 21q0 8-6 14l2 11-12-5q-5 1-10 1c-15 0-25-9-25-21Z"
        fill="var(--nimi-status-success)" stroke="var(--nimi-surface-canvas)" strokeWidth="3" />
      <g stroke="var(--nimi-action-primary-text)" strokeWidth="3" strokeLinecap="round" fill="none">
        <path d="M36 34v3m18-3v3M39 44q6 7 12 0M75 55q2.5-4 5 0m8 0q2.5-4 5 0m-14 7q5 6 10 0" />
      </g>
      <path d="M9 11v10M4 16h10" stroke="var(--nimi-status-success)" strokeLinecap="round" strokeWidth="3" />
    </svg>
  );
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r018
export function FriendHandleLookupView({
  autoFocus = true,
  initialHandle = '',
  myHandle = '',
  onSuccess,
  onBackToFriends,
  onOpenSentRequests,
  onOpenReceivedRequests,
}: FriendHandleLookupViewProps) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const store = useAppStoreApi();
  const queryClient = useQueryClient();
  const auth = useAppStore((state) => state.auth);
  const realmBaseUrl = useAppStore((state) => String(state.runtimeDefaults?.realm.realmBaseUrl ?? '').replace(/\/$/, ''));
  const [handle, setHandle] = useState(initialHandle);
  const [requestMessage, setRequestMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<{ accountId: string; realmBaseUrl: string; outcome: FriendHandleRequestResult['outcome'] } | null>(null);
  const handleInputRef = useRef<HTMLInputElement>(null);
  const privacyNoteId = useId();
  const messageCountId = useId();
  const request = useRef(0);
  const requestScope = useRef<ReturnType<typeof captureAccountActionScope>>(null);

  useEffect(() => () => {
    request.current += 1;
    requestScope.current?.dispose();
  }, []);

  const outcome = result && result.accountId === auth.user?.id && result.realmBaseUrl === realmBaseUrl
    && (auth.status === 'authenticated' || auth.status === 'refresh-pending') ? result.outcome : null;
  const normalizedHandle = handle.trim().replace(/^@+/, '');

  const resetForAnother = () => {
    setHandle('');
    setRequestMessage('');
    setResult(null);
    setFailed(false);
    handleInputRef.current?.focus();
  };

  const submitRequest = async (event: FormEvent) => {
    event.preventDefault();
    if (requestScope.current || pending || outcome || !normalizedHandle) return;
    const scope = captureAccountActionScope(store);
    if (!scope) return;
    requestScope.current = scope;
    const current = ++request.current;
    setPending(true);
    setFailed(false);
    try {
      const response = await requestFriendByHandle(sdk.socialData.callApi, handle, requestMessage);
      if (request.current !== current || !scope.isCurrent()) return;
      setResult({ accountId: scope.accountId, realmBaseUrl: scope.realmBaseUrl, outcome: response.outcome });
      // The mutation is confirmed. Listings keep their own loading/error state.
      void queryClient.invalidateQueries({ queryKey: ['contacts'], exact: false });
      void queryClient.invalidateQueries({ queryKey: ['human-contacts'], exact: false });
      onSuccess?.();
    } catch {
      if (request.current !== current || !scope.isCurrent()) return;
      try {
        const realm = sdk.realm();
        const known = await realm.generated.getUserByHandle({ path: { handle: normalizedHandle } });
        if (!scope.isCurrent()) return;
        const relation = await realm.social.getMyRelationshipWithUser({ path: { id: known.id } });
        if (request.current !== current || !scope.isCurrent()) return;
        if (relation.state === 'active' || relation.state === 'pending_outgoing') {
          setResult({ accountId: scope.accountId, realmBaseUrl: scope.realmBaseUrl, outcome: 'unchanged' });
          void queryClient.invalidateQueries({ queryKey: ['human-contacts'], exact: false });
          onSuccess?.();
          return;
        }
      } catch { /* An unreadable profile or offline Realm cannot confirm the original write. */ }
      if (request.current === current && scope.isCurrent()) setFailed(true);
    } finally {
      scope.dispose();
      if (requestScope.current === scope) requestScope.current = null;
      if (request.current === current) setPending(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[32rem] px-1 pt-4 sm:pt-10" data-testid="friend-handle-lookup">
      <header className="mb-6 flex items-center justify-between gap-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--nimi-text-primary)]">{t('Relationship.findByHandleTitle')}</h1>
          <p className="mt-1.5 text-sm leading-5 text-[var(--nimi-text-secondary)]">{t('Relationship.handleHint')}</p>
        </div>
        <FriendGreeting />
      </header>
      <form onSubmit={(event) => { void submitRequest(event); }} className="flex flex-col gap-5">
        <FieldShell label={t('Relationship.handleLabel')}>
          <TextField
            ref={handleInputRef}
            autoFocus={autoFocus}
            leading={<UserRound size={16} aria-hidden="true" />}
            className="min-h-11"
            spellCheck={false}
            autoCapitalize="none"
            value={handle}
            onChange={(event) => {
              setHandle(event.target.value);
              setResult(null);
              setFailed(false);
            }}
            placeholder={t('Relationship.handlePlaceholder')}
            autoComplete="off"
            disabled={pending}
          />
        </FieldShell>

        <FieldShell label={(
          <span className="flex items-baseline justify-between gap-2">
            {t('Relationship.requestMessageLabel')}
            <span id={messageCountId} aria-hidden="true" className="text-xs font-normal tabular-nums text-[var(--nimi-text-muted)]">
              {requestMessage.length}/{MAX_FRIEND_REQUEST_MESSAGE_LENGTH}
            </span>
          </span>
        )}>
          <TextareaField
            aria-describedby={messageCountId}
            value={requestMessage}
            rows={4}
            textareaClassName="text-sm leading-6"
            maxLength={MAX_FRIEND_REQUEST_MESSAGE_LENGTH}
            placeholder={t('Relationship.requestMessagePlaceholder')}
            disabled={pending}
            onChange={(event) => {
              setRequestMessage(event.target.value);
              setFailed(false);
            }}
          />
        </FieldShell>

        <div className="space-y-3">
          <Button
            type="submit"
            tone="primary"
            fullWidth
            className="min-h-10"
            leadingIcon={!pending && <Send size={16} aria-hidden="true" />}
            aria-describedby={privacyNoteId}
            disabled={pending || Boolean(outcome) || !normalizedHandle}
            loading={pending}
          >
            {t('Relationship.findByHandleAction')}
          </Button>
          <p id={privacyNoteId} className="flex items-start gap-2 text-xs leading-5 text-[var(--nimi-text-secondary)]">
            <LockKeyhole size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            {t('Relationship.findByHandlePrivacyNote')}
          </p>
        </div>

        {failed ? <InlineAlert tone="danger">{t('Relationship.findByHandleFailed')}</InlineAlert> : null}

        {outcome ? (
          <div className="space-y-2.5">
            <InlineAlert tone={outcome === 'unchanged' ? 'info' : 'success'}>
              {t(`Relationship.friendHandle${outcome === 'requested' ? 'Requested' : outcome === 'accepted' ? 'Accepted' : 'Unchanged'}`)}
            </InlineAlert>
            <div className="flex flex-wrap items-center gap-2">
              {outcome === 'accepted' ? (
                onBackToFriends ? (
                  <Button type="button" size="sm" tone="secondary" onClick={onBackToFriends}>
                    {t('Relationship.backToFriends')}
                  </Button>
                ) : null
              ) : (
                <>
                  <Button type="button" size="sm" tone="secondary" onClick={resetForAnother}>
                    {t('Relationship.addAnotherFriend')}
                  </Button>
                  {outcome === 'requested' && onOpenSentRequests ? (
                    <Button type="button" size="sm" tone="ghost" onClick={onOpenSentRequests}>
                      {t('Relationship.viewSentRequests')}
                    </Button>
                  ) : null}
                  {outcome === 'unchanged' && onOpenReceivedRequests ? (
                    <Button type="button" size="sm" tone="ghost" onClick={onOpenReceivedRequests}>
                      {t('Relationship.viewCurrentRequests')}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : null}
      </form>

      {myHandle ? (
        <div className="mt-7 border-t border-[var(--nimi-border-subtle)] pt-6">
          <MyHandleShareCard handle={myHandle} title={t('Relationship.contacts.shareMyUsernameTitle')} />
        </div>
      ) : null}
    </div>
  );
}
