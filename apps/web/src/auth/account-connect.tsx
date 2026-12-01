import { HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import { Button, InlineAlert, NimiText, StatusBadge } from '@nimiplatform/kit/ui';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { createWebBrowserRealm, webRealmOrigin } from './browser-realm.js';
import { AccountHeading } from './account-center-layout.js';
import { useAccountCopy } from './account-center-copy.js';
import { readRuntimeConnectRequest, type RuntimeConnectRequest } from './runtime-connect-request.js';
import { runtimeClientConfirmationUrl } from '@nimiplatform/sdk/realm/runtime-client';

export type ConnectSource = Awaited<
  ReturnType<ReturnType<typeof createWebBrowserRealm>['generated']['getRuntimeClientSource']>
>;

export function isSilentConnectContinuation(
  request: RuntimeConnectRequest | null,
  source: ConnectSource | null,
  accountId: string,
): boolean {
  return Boolean(
    request
    && source
    && request.prompt === 'none'
    && request.expectedAccountId === accountId
    && source.role === 'app'
    && source.kind === 'web'
    && source.sourceRevision === request.sourceRevision
    && source.clientId === request.clientId
    && source.redirectUri === request.redirectUri,
  );
}

export function shouldSuppressConnectConsentCard({
  request,
  source,
  accountId,
  loading,
  error,
}: {
  request: RuntimeConnectRequest | null;
  source: ConnectSource | null;
  accountId: string;
  loading: boolean;
  error: string | null;
}): boolean {
  if (error) return false;
  const silentCandidate = Boolean(
    request && request.prompt === 'none' && request.expectedAccountId === accountId,
  );
  if (silentCandidate && loading) return true;
  return isSilentConnectContinuation(request, source, accountId);
}

export function AccountConnectView({
  accountId,
  displayName,
  request,
  source,
  loading,
  error,
  busy,
  formRef,
  confirmationAction,
  onSubmit,
  onCancel,
}: {
  accountId: string;
  displayName: string;
  request: RuntimeConnectRequest | null;
  source: ConnectSource | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  formRef?: React.RefObject<HTMLFormElement | null>;
  confirmationAction: string;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const c = useAccountCopy();
  const returning = isSilentConnectContinuation(request, source, accountId);
  const suppressCard = shouldSuppressConnectConsentCard({
    request,
    source,
    accountId,
    loading,
    error,
  });

  const formFields =
    source && request && source.clientId === request.clientId && source.redirectUri === request.redirectUri
      ? {
          clientId: request.clientId,
          redirectUri: request.redirectUri,
          codeChallenge: request.codeChallenge,
          codeChallengeMethod: request.codeChallengeMethod,
          state: request.state,
          expectedAccountId: accountId,
          sourceRevision: String(source.sourceRevision),
          ...(returning ? { prompt: 'none' } : {}),
        }
      : null;

  if (suppressCard) {
    return (
      <div className="py-10" data-connect-mode="silent">
        <HomeRecessedWell className="mx-auto flex max-w-md flex-col items-center gap-3 p-6 text-center">
          <div className="flex items-center gap-2.5 text-[var(--nimi-text-secondary)]" role="status">
            <LoaderCircle size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <NimiText role="body">{c('connectCheckingDisclosure')}</NimiText>
          </div>
          {returning && formFields ? (
            <form
              ref={formRef}
              method="post"
              action={confirmationAction}
              onSubmit={onSubmit}
              className="sr-only"
            >
              {Object.entries(formFields).map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))}
            </form>
          ) : null}
        </HomeRecessedWell>
      </div>
    );
  }

  return (
    <div className="space-y-5" data-connect-mode="interactive">
      <AccountHeading title={c('connect')} description={c('connectIntro')} />
      {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
      {loading ? (
        <div className="flex items-center gap-2 text-[var(--nimi-text-secondary)]" role="status">
          <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <NimiText role="body">{c('loading')}</NimiText>
        </div>
      ) : null}
      {source && request && formFields ? (
        <HomeRecessedWell className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-lg font-semibold text-[var(--nimi-text-primary)]">{source.displayName}</h2>
              <p className="font-mono text-xs text-[var(--nimi-text-muted)]">{source.origin}</p>
            </div>
            <StatusBadge tone={source.role === 'official_manager' ? 'info' : 'neutral'}>
              {source.kind === 'web'
                ? 'Web'
                : `Android · ${source.androidPackageName}${source.kind === 'android-dev-scheme' ? ` · ${c('localDevelopment')}` : ''}`}
            </StatusBadge>
          </div>

          <div className="space-y-2 text-sm text-[var(--nimi-text-secondary)]">
            <p>
              {c('connectIdentity')}{' '}
              <strong className="font-semibold text-[var(--nimi-text-primary)]">{displayName}</strong>
            </p>
            <p>{c(source.role === 'official_manager' ? 'connectManager' : 'connectConsumer')}</p>
            {source.role === 'app' && source.kind === 'web' ? (
              <p className="text-xs text-[var(--nimi-text-muted)]">{c('connectRememberDisclosure')}</p>
            ) : null}
          </div>

          <form
            ref={formRef}
            className="flex flex-wrap items-center gap-2.5 pt-2"
            method="post"
            action={confirmationAction}
            onSubmit={onSubmit}
          >
            {Object.entries(formFields).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <Button type="submit" tone="primary" disabled={busy}>
              {c(busy ? 'sending' : 'connectContinue')}
            </Button>
            <Button type="button" tone="secondary" disabled={busy} onClick={onCancel}>
              {c('cancel')}
            </Button>
          </form>
        </HomeRecessedWell>
      ) : null}
    </div>
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.remote-client-sign-in
export function AccountConnect({ accountId, displayName }: { accountId: string; displayName: string }) {
  const c = useAccountCopy();
  const location = useLocation();
  const request = useMemo(() => readRuntimeConnectRequest(location.search), [location.search]);
  const [source, setSource] = useState<ConnectSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const submitted = useRef<string | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setSource(null);
    setError(null);
    setLoading(true);
    setBusy(false);
    if (!request) {
      setError(c('connectInvalid'));
      setLoading(false);
      return;
    }
    void createWebBrowserRealm()
      .generated.getRuntimeClientSource({ path: { clientId: request.clientId } })
      .then((result) => {
        if (current !== generation.current) return;
        if (result.redirectUri !== request.redirectUri) {
          setError(c('connectInvalid'));
          return;
        }
        setSource(result);
      })
      .catch(() => {
        if (current === generation.current) setError(c('connectUnavailable'));
      })
      .finally(() => {
        if (current === generation.current) setLoading(false);
      });
    return () => {
      generation.current += 1;
    };
  }, [request, c]);

  const returning = isSilentConnectContinuation(request, source, accountId);

  useEffect(() => {
    if (returning && request && form.current && submitted.current !== request.state) {
      submitted.current = request.state;
      form.current.requestSubmit();
    }
  }, [returning, request]);

  function cancel() {
    if (!request || !source || busy) return;
    const callback = new URL(source.redirectUri);
    callback.searchParams.set('error', 'access_denied');
    callback.searchParams.set('state', request.state);
    window.location.assign(callback.href);
  }

  return (
    <AccountConnectView
      accountId={accountId}
      displayName={displayName}
      request={request}
      source={source}
      loading={loading}
      error={error}
      busy={busy}
      formRef={form}
      confirmationAction={runtimeClientConfirmationUrl(webRealmOrigin())}
      onSubmit={() => setBusy(true)}
      onCancel={cancel}
    />
  );
}
