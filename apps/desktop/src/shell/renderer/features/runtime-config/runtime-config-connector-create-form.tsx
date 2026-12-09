import { createNimiClientId } from '@nimiplatform/sdk';
import { nimiRuntimeConfigConnectorVendorLabel, isNimiBrowserManagedConnectorProfile } from '@nimiplatform/sdk/runtime';
// @nimi-authority: rule.nimi.sdks.feature-clients.r060

import { InlineAlert, OverlayShell, ScrollArea, SearchField } from '@nimiplatform/kit/ui';
import type { ProviderCatalogEntry } from '@nimiplatform/sdk/runtime/wire-types';
import { ArrowLeft, ChevronDown, Eye, EyeOff, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../app-shell/providers/app-store';
import { ProviderLogoTile } from '../../components/provider-logo-tile.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { ChatGPTPlanPendingNotice, chatGPTPlanSignInLabel } from './runtime-config-chatgpt-plan.js';
import { useConnectorOAuthAcquisition } from './runtime-config-connector-oauth-session.js';
import { useRuntimeConfigConnectorSdk } from './runtime-config-connector-sdk-context.js';
import { connectorCredentialFormatErrorCopy } from './runtime-config-connector-error-copy.js';
import {
  defaultConnectorAuthOptionForProvider,
  listConnectorAuthOptionsForProvider,
  providerToVendor,
  resolveProviderEndpoint,
} from './runtime-config-connector-sdk-service.js';
import { Button, Input, KeyIcon, ServerIcon } from './runtime-config-page-cloud-primitives.js';
import { RuntimeSelect } from './runtime-config-primitives.js';
import { normalizeConnectorDraft, type ApiConnector } from './runtime-config-state-types.js';

/**
 * The single connector creation form: the Cloud page's Add action and the
 * in-task "add a connection" entry render this same implementation. API-key
 * creation goes through the connector SDK service; managed OAuth reuses the
 * shared generation/snapshot acquisition hook, so a stale callback after a
 * page switch, cancel, or account change never writes into newer state.
 */

export function RuntimeConfigConnectorCreateForm(props: {
  readonly onCreated: (connectorId: string) => void;
  readonly onCancel?: () => void;
  readonly testIdPrefix?: string;
  readonly submitLabel?: string;
  /** Provider ids that already have a connection; listed first in the picker. */
  readonly connectedProviders?: readonly string[];
  /** API-key creation is already submitted and cannot be dismissed as cancellation. */
  readonly onSavingChange?: (saving: boolean) => void;
}) {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const { sdkCreateConnector, sdkListProviderCatalog } = useRuntimeConfigConnectorSdk();
  const authStatus = useAppStore((s) => s.auth.status);
  const authContext = useAppStore((s) => JSON.stringify([s.auth.status, s.auth.user?.id, s.auth.authorizationRevision]));
  const currentAuthContext = useRef(authContext);
  currentAuthContext.current = authContext;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const testId = props.testIdPrefix ?? 'runtime-connector-create';
  const [providerCatalog, setProviderCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [provider, setProvider] = useState('');
  const [label, setLabel] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [authOptionValue, setAuthOptionValue] = useState('');
  const [tokenDraft, setTokenDraft] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [providerQuery, setProviderQuery] = useState('');
  const vendorSelectId = useId();
  const authTypeSelectId = useId();

  useEffect(() => {
    let active = true;
    void sdkListProviderCatalog()
      .then((catalog) => {
        if (!active) return;
        setProviderCatalog(Array.isArray(catalog) ? catalog : []);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setCatalogError(error instanceof Error ? error.message : String(error || 'Load provider catalog failed'));
      });
    return () => {
      active = false;
    };
  }, [sdkListProviderCatalog]);

  const managedProviders = useMemo(
    () => providerCatalog.filter((entry) => entry.managedSupported && entry.provider !== 'local').sort((a, b) => nimiRuntimeConfigConnectorVendorLabel(providerToVendor(a.provider)).localeCompare(nimiRuntimeConfigConnectorVendorLabel(providerToVendor(b.provider)))),
    [providerCatalog],
  );
  const resolvedProvider = provider;
  const authOptions = useMemo(
    () => listConnectorAuthOptionsForProvider(resolvedProvider, providerCatalog),
    [providerCatalog, resolvedProvider],
  );
  const resolvedAuthOption = authOptions.find((option) => option.value === authOptionValue)
    ?? (resolvedProvider ? defaultConnectorAuthOptionForProvider(resolvedProvider, providerCatalog) : null);
  const resolvedEndpoint = endpoint || (resolvedProvider ? resolveProviderEndpoint(resolvedProvider, providerCatalog) : '');
  const isOAuthManaged = resolvedAuthOption?.authMode === 'oauth_managed';
  const isBrowserManaged = isOAuthManaged && isNimiBrowserManagedConnectorProfile(resolvedAuthOption?.providerAuthProfile);
  const oauthRequiresAuth = isOAuthManaged && authStatus !== 'authenticated';

  // The not-yet-created connector the OAuth operation is bound to. Field
  // changes rebuild it; the acquisition hook's snapshot check then rejects a
  // completion that raced the edit.
  const draftConnectorRef = useRef<ApiConnector | null>(null);
  const buildDraft = useCallback((): ApiConnector => normalizeConnectorDraft({
    id: draftConnectorRef.current?.id || createNimiClientId('connector-create'),
    label: label.trim() || resolvedProvider,
    vendor: providerToVendor(resolvedProvider),
    provider: resolvedProvider,
    authMode: isOAuthManaged ? 'oauth_managed' : 'api_key',
    providerAuthProfile: resolvedAuthOption?.providerAuthProfile,
    endpoint: resolvedEndpoint,
    scope: authStatus === 'authenticated' ? 'user' : 'machine-global',
    hasCredential: false,
    isDraft: true,
  }), [authStatus, isOAuthManaged, label, resolvedAuthOption?.providerAuthProfile, resolvedEndpoint, resolvedProvider]);
  draftConnectorRef.current = buildDraft();

  const oauth = useConnectorOAuthAcquisition({
    host: bindings.app.commands.connectorAuth,
    findConnector: (connectorId) => (
      draftConnectorRef.current && draftConnectorRef.current.id === connectorId
        ? draftConnectorRef.current
        : null
    ),
    onAcquired: (acquired) => {
      props.onCreated(acquired.connectorId);
    },
    onError: (message) => setSaveError(message),
  });
  const oauthBusy = oauth.busy;

  useEffect(() => {
    props.onSavingChange?.(saving || oauthBusy);
  }, [oauthBusy, props.onSavingChange, saving]);

  // Account changes mid-flow invalidate the in-flight OAuth operation.
  const authContextRef = useRef(authContext);
  useEffect(() => {
    if (authContextRef.current !== authContext) {
      authContextRef.current = authContext;
      oauth.invalidate('Account changed');
      setTokenDraft('');
      setSaveError('');
    }
  }, [authContext, oauth]);

  const onChangeField = useCallback((apply: () => void) => {
    if (oauthBusy) oauth.invalidate('Connector configuration changed');
    setSaveError('');
    apply();
  }, [oauth, oauthBusy]);

  const submitApiKey = useCallback(async () => {
    const secret = tokenDraft.trim();
    if (!secret || !resolvedProvider || saving || oauthBusy) return;
    const submittedAuthContext = currentAuthContext.current;
    setSaving(true);
    props.onSavingChange?.(true);
    setSaveError('');
    try {
      const created = await sdkCreateConnector({
        provider: resolvedProvider,
        endpoint: resolvedEndpoint,
        label: label.trim() || resolvedProvider,
        credentialValue: secret,
        authMode: 'api_key',
      });
      if (!created) throw new Error('create connector returned empty payload');
      if (mounted.current && currentAuthContext.current === submittedAuthContext) props.onCreated(created.id);
    } catch (error) {
      if (mounted.current && currentAuthContext.current === submittedAuthContext) {
        setSaveError(connectorCredentialFormatErrorCopy(error, t) ?? (error instanceof Error ? error.message : String(error || 'Save failed')));
      }
    } finally {
      if (mounted.current) setSaving(false);
      props.onSavingChange?.(false);
    }
  }, [label, oauthBusy, props, resolvedEndpoint, resolvedProvider, saving, sdkCreateConnector, tokenDraft, t]);

  const startOAuth = useCallback(() => {
    if (!draftConnectorRef.current || oauthBusy || oauthRequiresAuth) return;
    setSaveError('');
    void oauth.start(draftConnectorRef.current);
  }, [oauth, oauthBusy, oauthRequiresAuth]);

  const providerLabel = (providerId: string) => nimiRuntimeConfigConnectorVendorLabel(providerToVendor(providerId));
  const query = providerQuery.trim().toLocaleLowerCase();
  const matchingProviders = managedProviders.filter(entry => providerLabel(entry.provider).toLocaleLowerCase().includes(query));
  const connected = new Set(props.connectedProviders ?? []);
  // Adding a service starts with providers that are not connected yet.
  // Existing providers remain available for adding another connection.
  const providerGroups = [
    { key: connected.size ? 'others' : 'all', items: matchingProviders.filter(entry => !connected.has(entry.provider)) },
    { key: 'connected', items: matchingProviders.filter(entry => connected.has(entry.provider)) },
  ].filter(group => group.items.length > 0);
  const chooseProvider = (providerId: string) => onChangeField(() => { setProvider(providerId); setEndpoint(''); setAuthOptionValue(''); setTokenDraft(''); });

  if (!resolvedProvider) return <div className="space-y-4" data-testid={testId}>
    <p className="text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.product.chooseServiceLead')}</p>
    <SearchField autoFocus aria-label={t('runtimeConfig.cloud.searchVendors')} placeholder={t('runtimeConfig.cloud.searchVendors')} value={providerQuery}
      onChange={event => setProviderQuery(event.currentTarget.value)} onClear={() => setProviderQuery('')} clearLabel={t('Common.clear')} />
    {catalogError ? <InlineAlert tone="danger">{catalogError}</InlineAlert> : null}
    <ScrollArea className="h-[min(46vh,360px)]" contentClassName="space-y-4 pr-2">
      {providerGroups.map(group => (
        <div key={group.key} className="space-y-1.5">
          {providerGroups.length > 1 || group.key === 'connected' ? (
            <p className="px-1 text-[length:var(--nimi-type-caption-size)] font-medium uppercase tracking-wide text-[var(--nimi-text-muted)]">{t(`runtimeConfig.product.providerGroup.${group.key}`)}</p>
          ) : null}
          <div className="grid gap-1.5 sm:grid-cols-2">
            {group.items.map(entry => {
              const label = providerLabel(entry.provider);
              return (
                <button
                  key={entry.provider}
                  type="button"
                  className="flex items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors hover:bg-[var(--nimi-surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] active:scale-[var(--nimi-motion-pressed-scale)]"
                  onClick={() => chooseProvider(entry.provider)}
                  data-testid={`${testId}-provider:${entry.provider}`}
                >
                  <ProviderLogoTile provider={entry.provider} label={label} size="sm" />
                  <span className="min-w-0 flex-1 truncate font-medium text-[var(--nimi-text-primary)]">{label}</span>
                  {entry.requiresExplicitEndpoint ? <span className="text-xs text-[var(--nimi-text-muted)]">{t('runtimeConfig.product.needsEndpoint')}</span> : null}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {managedProviders.length > 0 && !matchingProviders.length ? <p className="py-6 text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.product.noServicesMatch')}</p> : null}
    </ScrollArea>
    {!providerCatalog.length && !catalogError ? <p className="text-sm text-[var(--nimi-text-secondary)]">{t('Common.loading')}</p> : null}
    {props.onCancel ? <Button variant="secondary" size="sm" onClick={props.onCancel}>{t('Common.cancel')}</Button> : null}
  </div>;

  return (
    <div className="space-y-4" data-testid={testId}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <ProviderLogoTile provider={resolvedProvider} label={providerLabel(resolvedProvider)} size="md" />
          <h3 className="text-base font-semibold">{providerLabel(resolvedProvider)}</h3>
        </div>
        <Button variant="ghost" size="sm" disabled={saving || oauthBusy} onClick={() => onChangeField(() => { setProvider(''); setTokenDraft(''); })}><ArrowLeft size={14} aria-hidden="true" />{t('runtimeConfig.product.changeService')}</Button>
      </div>
      {catalogError ? (
        <InlineAlert tone="danger">{catalogError}</InlineAlert>
      ) : null}
      <details className="group overflow-hidden rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)]" open={!resolveProviderEndpoint(resolvedProvider, providerCatalog)}>
        <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3.5 py-3 text-sm font-medium text-[var(--nimi-text-primary)] transition-colors hover:bg-[var(--nimi-surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nimi-focus-ring-color)] [&::-webkit-details-marker]:hidden">
          <SlidersHorizontal size={15} className="shrink-0 text-[var(--nimi-text-muted)]" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t('runtimeConfig.product.connectionOptions')}</span>
          <ChevronDown size={15} className="shrink-0 text-[var(--nimi-text-muted)] transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="space-y-4 border-t border-[var(--nimi-border-subtle)] px-3.5 py-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label htmlFor={vendorSelectId} className="mb-1.5 block text-sm font-medium text-[var(--nimi-text-secondary)]">
                {t('runtimeConfig.cloud.vendor', { defaultValue: 'Vendor' })}
              </label>
              <RuntimeSelect
                id={vendorSelectId}
                value={resolvedProvider}
                onChange={(nextProvider) => onChangeField(() => {
                  setProvider(nextProvider);
                  setEndpoint('');
                  setAuthOptionValue('');
                })}
                disabled={saving || oauthBusy || managedProviders.length === 0}
                className="w-full"
                options={managedProviders.map((entry) => ({
                  value: entry.provider,
                  label: nimiRuntimeConfigConnectorVendorLabel(providerToVendor(entry.provider)),
                }))}
                searchable
                searchPlaceholder={t('runtimeConfig.cloud.searchVendors', { defaultValue: 'Search vendors...' })}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Browser sign-in Connectors use the provider's fixed endpoint. */}
            {!isBrowserManaged ? (
              <Input
                label={t('runtimeConfig.cloud.endpoint', { defaultValue: 'Endpoint' })}
                value={resolvedEndpoint}
                onChange={(next) => onChangeField(() => setEndpoint(next))}
                disabled={saving || oauthBusy}
              />
            ) : null}
            {authOptions.length > 1 ? (
              <div>
                <label htmlFor={authTypeSelectId} className="mb-1.5 block text-sm font-medium text-[var(--nimi-text-secondary)]">
                  {t('runtimeConfig.cloud.credentialType', { defaultValue: 'Credential Type' })}
                </label>
                <RuntimeSelect
                  id={authTypeSelectId}
                  value={resolvedAuthOption?.value ?? ''}
                  onChange={(next) => onChangeField(() => {
                    setAuthOptionValue(next);
                    setTokenDraft('');
                  })}
                  disabled={saving || oauthBusy}
                  className="w-full"
                  options={authOptions}
                />
              </div>
            ) : null}
          </div>
        </div>
      </details>
      {!isOAuthManaged ? (
        <Input
          label={t('runtimeConfig.cloud.apiKeyRequired', { defaultValue: 'API Key (required)' })}
          value={tokenDraft}
          onChange={(next) => onChangeField(() => setTokenDraft(next))}
          type={showApiKey ? 'text' : 'password'}
          placeholder={t('runtimeConfig.product.keyPlaceholder')}
          icon={<KeyIcon />}
          disabled={saving || oauthBusy}
          rightAccessory={(
            <button
              type="button"
              onClick={() => setShowApiKey((current) => !current)}
              disabled={saving || oauthBusy}
              aria-label={showApiKey
                ? t('runtimeConfig.cloud.hideApiKey', { defaultValue: 'Hide API key' })
                : t('runtimeConfig.cloud.showApiKey', { defaultValue: 'Show API key' })}
              aria-pressed={showApiKey}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--nimi-text-muted)] transition-colors hover:bg-[var(--nimi-action-ghost-hover)] hover:text-[var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] enabled:active:scale-[var(--nimi-motion-pressed-scale)] disabled:opacity-50"
            >
              {showApiKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </button>
          )}
        />
      ) : (
        <p className="rounded-xl bg-[color-mix(in_srgb,var(--nimi-surface-card)_90%,var(--nimi-surface-panel))] px-4 py-3 text-xs text-[var(--nimi-text-muted)]">
          {t('runtimeConfig.cloud.managedOAuthHostOwned', {
            defaultValue: 'Use the native sign-in flow below. OAuth tokens are never shown or entered here.',
          })}
        </p>
      )}
      <Input
        label={t('runtimeConfig.product.optionalConnectionName')}
        value={label}
        onChange={(next) => onChangeField(() => setLabel(next))}
        placeholder={t('runtimeConfig.cloud.connectorNamePlaceholder', { defaultValue: 'My API Connector' })}
        disabled={saving || oauthBusy}
        icon={<ServerIcon />}
      />
      {oauth.pending ? (
        <ChatGPTPlanPendingNotice pending={oauth.pending} onCancel={() => oauth.invalidate('ChatGPT sign-in was canceled')} t={t} />
      ) : null}
      {oauthRequiresAuth ? (
        <p className="rounded-lg bg-[var(--nimi-status-warning-soft-bg)] px-3 py-2 text-xs text-[var(--nimi-status-warning-soft-text)]">
          {t('runtimeConfig.cloud.oauthRequiresAuth', {
            defaultValue: 'Managed OAuth connectors require an authenticated desktop session before they can be created.',
          })}
        </p>
      ) : null}
      {saveError ? (
        <p role="alert" className="rounded-lg bg-[var(--nimi-status-danger-soft-bg)] px-3 py-2 text-xs text-[var(--nimi-status-danger-soft-text)]">{saveError}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {!isOAuthManaged ? (
          <Button
            variant="primary"
            size="sm"
            loading={saving}
            disabled={!tokenDraft.trim() || !resolvedProvider || oauthBusy}
            onClick={() => void submitApiKey()}
          >
            {props.submitLabel ?? t('runtimeConfig.cloud.createConnector', { defaultValue: 'Create Connector' })}
          </Button>
        ) : isBrowserManaged ? (
          <Button
            variant="primary"
            size="sm"
            loading={oauthBusy}
            disabled={oauthRequiresAuth || !resolvedProvider}
            onClick={startOAuth}
          >
            {chatGPTPlanSignInLabel({ busy: oauthBusy, isDraft: true, hasCredential: false, t })}
          </Button>
        ) : null}
        {props.onCancel ? (
          <Button variant="secondary" size="sm" onClick={props.onCancel} disabled={saving || oauthBusy}>
            {t('Common.cancel', { defaultValue: 'Cancel' })}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function RuntimeConfigConnectorCreateDialog(props: {
  readonly submitLabel?: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreated: (connectorId: string) => void;
  readonly connectedProviders?: readonly string[];
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const onSavingChange = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  }, []);
  const close = useCallback(() => {
    if (!busyRef.current) props.onClose();
  }, [props]);
  if (!props.open) return null;
  return (
    <OverlayShell
      open
      kind="dialog"
      size="md"
      closeOnBackdrop={!busy}
      closeLabel={t('Common.close')}
      onClose={close}
      title={t('runtimeConfig.cloud.addConnector', { defaultValue: 'Add' })}
      data-testid="runtime-connector-create-dialog"
    >
      <RuntimeConfigConnectorCreateForm
        submitLabel={props.submitLabel}
        onCreated={props.onCreated}
        onCancel={close}
        onSavingChange={onSavingChange}
        testIdPrefix="runtime-connector-create"
        connectedProviders={props.connectedProviders}
      />
    </OverlayShell>
  );
}
