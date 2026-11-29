import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox, InlineAlert, OverlayShell, StatusBadge, TextField } from '@nimiplatform/kit/ui';
import {
  ExternalExecutorAdapterKind,
  ExternalExecutorAuthKind,
  ExternalExecutorLocality,
  ExternalExecutorStatus,
  type ExternalExecutor,
} from '@nimiplatform/sdk/runtime/wire-types';
import { ShieldAlert } from 'lucide-react';
import { Button, RuntimeSelect } from './runtime-config-primitives';
import { EyeIcon, EyeOffIcon } from './runtime-config-runtime-page-ui';
import {
  defaultAuthKindForExternalAdapter,
  defaultBaseUrlForExternalAdapter,
  defaultLocalityForExternalAdapter,
  extractExternalDestinationDisplay,
  validateExternalExecutorForm,
  type ExternalExecutorFormErrorCode,
  type ExternalExecutorFormValues,
} from './runtime-config-external-executor-sdk-service';
import {
  externalAdapterLabel,
  externalLocalityLabel,
} from './runtime-config-external-executor-presentation';

const ADAPTER_OPTIONS = [
  ExternalExecutorAdapterKind.COMFYUI_SERVER,
  ExternalExecutorAdapterKind.OLLAMA,
  ExternalExecutorAdapterKind.COMFY_API_V2,
] as const;

const LOCALITY_OPTIONS = [
  ExternalExecutorLocality.SAME_HOST,
  ExternalExecutorLocality.LAN,
  ExternalExecutorLocality.CLOUD,
] as const;

function createInitialFormValues(existing: ExternalExecutor | null): ExternalExecutorFormValues {
  if (existing) {
    return {
      displayName: existing.displayName,
      adapterKind: existing.adapterKind,
      locality: existing.locality,
      baseUrl: existing.baseUrl,
      authKind: existing.authKind === ExternalExecutorAuthKind.BEARER_TOKEN
        ? ExternalExecutorAuthKind.BEARER_TOKEN
        : ExternalExecutorAuthKind.NONE,
      bearerToken: '',
      clearCredential: false,
      status: existing.status === ExternalExecutorStatus.DISABLED
        ? ExternalExecutorStatus.DISABLED
        : ExternalExecutorStatus.ACTIVE,
    };
  }
  const adapterKind = ExternalExecutorAdapterKind.COMFYUI_SERVER;
  const locality = defaultLocalityForExternalAdapter(adapterKind);
  return {
    displayName: '',
    adapterKind,
    locality,
    baseUrl: defaultBaseUrlForExternalAdapter(adapterKind, locality),
    authKind: defaultAuthKindForExternalAdapter(adapterKind),
    bearerToken: '',
    clearCredential: false,
    status: ExternalExecutorStatus.ACTIVE,
  };
}

export function ExternalExecutorFormDialog(props: {
  readonly open: boolean;
  readonly existing: ExternalExecutor | null;
  readonly saving: boolean;
  readonly submitError: string;
  readonly onClose: () => void;
  readonly onSubmit: (values: ExternalExecutorFormValues) => Promise<void>;
}) {
  const { t } = useTranslation();
  const mode = props.existing ? 'edit' : 'create';
  const [values, setValues] = useState<ExternalExecutorFormValues>(() => createInitialFormValues(props.existing));
  const [baseUrlEdited, setBaseUrlEdited] = useState(Boolean(props.existing));
  const [showBearerToken, setShowBearerToken] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const displayNameId = useId();
  const adapterSelectId = useId();
  const localitySelectId = useId();
  const baseUrlId = useId();
  const authKindId = useId();
  const bearerTokenId = useId();
  const statusSelectId = useId();

  useEffect(() => {
    if (!props.open) return;
    setValues(createInitialFormValues(props.existing));
    setBaseUrlEdited(Boolean(props.existing));
    setShowBearerToken(false);
    setSubmitted(false);
  }, [props.open, props.existing]);

  const validationErrors = useMemo(
    () => validateExternalExecutorForm(values, {
      mode,
      existingHasCredential: props.existing?.hasCredential,
    }),
    [mode, props.existing?.hasCredential, values],
  );

  const fieldError = (field: 'displayName' | 'adapterKind' | 'locality' | 'baseUrl' | 'bearerToken'): string => {
    if (!submitted) return '';
    const match = validationErrors.find((item) => item.field === field);
    if (!match) return '';
    return translateFormError(match.code, t);
  };

  const destinationDisplay = extractExternalDestinationDisplay(values.baseUrl)
    || t('runtimeConfig.externalExecutors.form.destinationUnset');
  const localityText = externalLocalityLabel(values.locality, t);

  const handleAdapterChange = (raw: string) => {
    if (mode === 'edit') return;
    const nextAdapter = Number(raw) as ExternalExecutorAdapterKind;
    const nextLocality = defaultLocalityForExternalAdapter(nextAdapter);
    const nextAuthKind = defaultAuthKindForExternalAdapter(nextAdapter);
    setValues((prev) => ({
      ...prev,
      adapterKind: nextAdapter,
      locality: nextLocality,
      authKind: nextAuthKind,
      baseUrl: baseUrlEdited ? prev.baseUrl : defaultBaseUrlForExternalAdapter(nextAdapter, nextLocality),
      bearerToken: nextAuthKind === ExternalExecutorAuthKind.NONE ? '' : prev.bearerToken,
    }));
  };

  const handleLocalityChange = (raw: string) => {
    const nextLocality = Number(raw) as ExternalExecutorLocality;
    setValues((prev) => ({
      ...prev,
      locality: nextLocality,
      baseUrl: baseUrlEdited ? prev.baseUrl : defaultBaseUrlForExternalAdapter(prev.adapterKind, nextLocality),
    }));
  };

  const handleAuthKindChange = (raw: string) => {
    const nextAuth = Number(raw) as ExternalExecutorAuthKind;
    setValues((prev) => ({
      ...prev,
      authKind: nextAuth,
      bearerToken: nextAuth === ExternalExecutorAuthKind.NONE ? '' : prev.bearerToken,
      clearCredential: nextAuth === ExternalExecutorAuthKind.NONE && Boolean(props.existing?.hasCredential),
    }));
  };

  const handleSubmit = async () => {
    setSubmitted(true);
    if (validationErrors.length > 0 || props.saving) {
      return;
    }
    await props.onSubmit(values);
  };

  return (
    <OverlayShell
      open={props.open}
      kind="dialog"
      size="md"
      onClose={props.saving ? undefined : props.onClose}
      closeOnBackdrop={!props.saving}
      closeLabel={t('Common.close')}
      data-testid="external-executor-form-dialog"
      title={t(
        mode === 'edit'
          ? 'runtimeConfig.externalExecutors.form.editTitle'
          : 'runtimeConfig.externalExecutors.form.createTitle',
      )}
      description={t('runtimeConfig.externalExecutors.form.description')}
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={props.onClose} disabled={props.saving}>
            {t('Common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={props.saving}
            disabled={props.saving}
            onClick={() => { void handleSubmit(); }}
            data-testid="external-executor-form-submit"
          >
            {t(
              mode === 'edit'
                ? 'runtimeConfig.externalExecutors.form.saveAction'
                : 'runtimeConfig.externalExecutors.form.registerAction',
            )}
          </Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <InlineAlert
          tone="warning"
          icon={<ShieldAlert size={16} aria-hidden="true" />}
          data-testid="external-executor-form-privacy-notice"
        >
          <p className="font-medium text-[var(--nimi-text-primary)]">
            {t('runtimeConfig.externalExecutors.privacy.formTitle', {
              locality: localityText,
              destination: destinationDisplay,
            })}
          </p>
          <p className="mt-1 text-xs text-[var(--nimi-text-secondary)]">
            {t('runtimeConfig.externalExecutors.privacy.body')}
          </p>
        </InlineAlert>

        {props.submitError ? (
          <InlineAlert tone="danger" data-testid="external-executor-form-error">
            <p>{props.submitError}</p>
          </InlineAlert>
        ) : null}

        <div className="space-y-3">
          <div>
            <label htmlFor={displayNameId} className="mb-1.5 block text-xs font-medium text-[var(--nimi-text-secondary)]">
              {t('runtimeConfig.externalExecutors.form.displayNameLabel')}
            </label>
            <TextField
              id={displayNameId}
              value={values.displayName}
              onChange={(event) => setValues((prev) => ({ ...prev, displayName: event.target.value }))}
              placeholder={t('runtimeConfig.externalExecutors.form.displayNamePlaceholder')}
              disabled={props.saving}
              aria-invalid={Boolean(fieldError('displayName'))}
              data-testid="external-executor-display-name-input"
            />
            {fieldError('displayName') ? (
              <p className="mt-1 text-xs text-[var(--nimi-status-danger)]">{fieldError('displayName')}</p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={adapterSelectId} className="mb-1.5 block text-xs font-medium text-[var(--nimi-text-secondary)]">
                {t('runtimeConfig.externalExecutors.form.adapterLabel')}
              </label>
              {mode === 'edit' ? (
                <div className="flex min-h-10 items-center rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-3 text-sm text-[var(--nimi-text-primary)]">
                  {externalAdapterLabel(values.adapterKind, t)}
                </div>
              ) : (
                <RuntimeSelect
                  id={adapterSelectId}
                  value={String(values.adapterKind)}
                  onChange={handleAdapterChange}
                  disabled={props.saving}
                  ariaLabel={t('runtimeConfig.externalExecutors.form.adapterLabel')}
                  options={ADAPTER_OPTIONS.map((kind) => ({
                    value: String(kind),
                    label: externalAdapterLabel(kind, t),
                  }))}
                />
              )}
            </div>

            <div>
              <label htmlFor={localitySelectId} className="mb-1.5 block text-xs font-medium text-[var(--nimi-text-secondary)]">
                {t('runtimeConfig.externalExecutors.form.localityLabel')}
              </label>
              <RuntimeSelect
                id={localitySelectId}
                value={String(values.locality)}
                onChange={handleLocalityChange}
                disabled={props.saving}
                ariaLabel={t('runtimeConfig.externalExecutors.form.localityLabel')}
                options={LOCALITY_OPTIONS.map((loc) => ({
                  value: String(loc),
                  label: externalLocalityLabel(loc, t),
                }))}
              />
              <p className="mt-1 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                {t('runtimeConfig.externalExecutors.form.localityHint')}
              </p>
            </div>
          </div>

          <div>
            <label htmlFor={baseUrlId} className="mb-1.5 block text-xs font-medium text-[var(--nimi-text-secondary)]">
              {t('runtimeConfig.externalExecutors.form.baseUrlLabel')}
            </label>
            <TextField
              id={baseUrlId}
              value={values.baseUrl}
              onChange={(event) => {
                setBaseUrlEdited(true);
                setValues((prev) => ({ ...prev, baseUrl: event.target.value }));
              }}
              placeholder={defaultBaseUrlForExternalAdapter(values.adapterKind, values.locality)}
              disabled={props.saving}
              aria-invalid={Boolean(fieldError('baseUrl'))}
              data-testid="external-executor-base-url-input"
            />
            <p className="mt-1 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
              {t('runtimeConfig.externalExecutors.form.baseUrlHint')}
            </p>
            {fieldError('baseUrl') ? (
              <p className="mt-1 text-xs text-[var(--nimi-status-danger)]">{fieldError('baseUrl')}</p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={authKindId} className="mb-1.5 block text-xs font-medium text-[var(--nimi-text-secondary)]">
                {t('runtimeConfig.externalExecutors.form.authKindLabel')}
              </label>
              <RuntimeSelect
                id={authKindId}
                value={String(values.authKind)}
                onChange={handleAuthKindChange}
                disabled={props.saving}
                ariaLabel={t('runtimeConfig.externalExecutors.form.authKindLabel')}
                options={[
                  {
                    value: String(ExternalExecutorAuthKind.NONE),
                    label: t('runtimeConfig.externalExecutors.auth.none'),
                  },
                  {
                    value: String(ExternalExecutorAuthKind.BEARER_TOKEN),
                    label: t('runtimeConfig.externalExecutors.auth.bearerToken'),
                  },
                ]}
              />
            </div>

            {mode === 'edit' ? (
              <div>
                <label htmlFor={statusSelectId} className="mb-1.5 block text-xs font-medium text-[var(--nimi-text-secondary)]">
                  {t('runtimeConfig.externalExecutors.form.statusLabel')}
                </label>
                <RuntimeSelect
                  id={statusSelectId}
                  value={String(values.status)}
                  onChange={(raw) => setValues((prev) => ({ ...prev, status: Number(raw) as ExternalExecutorStatus }))}
                  disabled={props.saving}
                  ariaLabel={t('runtimeConfig.externalExecutors.form.statusLabel')}
                  options={[
                    {
                      value: String(ExternalExecutorStatus.ACTIVE),
                      label: t('runtimeConfig.externalExecutors.status.active'),
                    },
                    {
                      value: String(ExternalExecutorStatus.DISABLED),
                      label: t('runtimeConfig.externalExecutors.status.disabled'),
                    },
                  ]}
                />
              </div>
            ) : null}
          </div>

          {values.authKind === ExternalExecutorAuthKind.BEARER_TOKEN ? (
            <div className="space-y-2 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={bearerTokenId} className="text-xs font-medium text-[var(--nimi-text-secondary)]">
                  {t('runtimeConfig.externalExecutors.form.bearerTokenLabel')}
                </label>
                {mode === 'edit' ? (
                  <StatusBadge
                    tone={props.existing?.hasCredential && !values.clearCredential ? 'success' : 'neutral'}
                    shape="dot"
                    data-testid="external-executor-credential-status"
                  >
                    {t(
                      props.existing?.hasCredential && !values.clearCredential
                        ? 'runtimeConfig.externalExecutors.auth.credentialStored'
                        : 'runtimeConfig.externalExecutors.auth.credentialAbsent',
                    )}
                  </StatusBadge>
                ) : null}
              </div>
              <TextField
                id={bearerTokenId}
                type={showBearerToken ? 'text' : 'password'}
                autoComplete="new-password"
                value={values.bearerToken}
                onChange={(event) => {
                  const nextToken = event.target.value;
                  setValues((prev) => ({
                    ...prev,
                    bearerToken: nextToken,
                    clearCredential: nextToken.trim() ? false : prev.clearCredential,
                  }));
                }}
                placeholder={t(
                  mode === 'edit' && props.existing?.hasCredential
                    ? 'runtimeConfig.externalExecutors.form.bearerTokenRotatePlaceholder'
                    : 'runtimeConfig.externalExecutors.form.bearerTokenPlaceholder',
                )}
                disabled={props.saving}
                aria-invalid={Boolean(fieldError('bearerToken'))}
                data-testid="external-executor-bearer-token-input"
                trailing={(
                  <button
                    type="button"
                    onClick={() => setShowBearerToken((current) => !current)}
                    aria-label={t(
                      showBearerToken
                        ? 'runtimeConfig.externalExecutors.form.hideToken'
                        : 'runtimeConfig.externalExecutors.form.showToken',
                    )}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--nimi-text-muted)] hover:text-[var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
                  >
                    {showBearerToken ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                )}
              />
              <p className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                {t('runtimeConfig.externalExecutors.form.bearerTokenWriteOnlyHint')}
              </p>
              {mode === 'edit' && props.existing?.hasCredential ? (
                <Checkbox
                  checked={values.clearCredential}
                  disabled={props.saving || Boolean(values.bearerToken.trim())}
                  onChange={(event) => setValues((prev) => ({ ...prev, clearCredential: event.target.checked }))}
                  label={t('runtimeConfig.externalExecutors.form.clearCredentialLabel')}
                />
              ) : null}
              {fieldError('bearerToken') ? (
                <p className="text-xs text-[var(--nimi-status-danger)]">{fieldError('bearerToken')}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </OverlayShell>
  );
}

function translateFormError(
  code: ExternalExecutorFormErrorCode,
  t: (key: string) => string,
): string {
  switch (code) {
    case 'display_name_required':
      return t('runtimeConfig.externalExecutors.errors.displayNameRequired');
    case 'adapter_kind_required':
      return t('runtimeConfig.externalExecutors.errors.adapterKindRequired');
    case 'locality_required':
      return t('runtimeConfig.externalExecutors.errors.localityRequired');
    case 'base_url_required':
      return t('runtimeConfig.externalExecutors.errors.baseUrlRequired');
    case 'base_url_invalid':
      return t('runtimeConfig.externalExecutors.errors.baseUrlInvalid');
    case 'cloud_requires_https':
      return t('runtimeConfig.externalExecutors.errors.cloudRequiresHttps');
    case 'bearer_token_required':
      return t('runtimeConfig.externalExecutors.errors.bearerTokenRequired');
  }
}
