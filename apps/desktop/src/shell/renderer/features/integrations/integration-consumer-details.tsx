import { useState } from 'react';
import { IconButton } from '@nimiplatform/kit/ui';
import { Check, Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { registrationTime } from '../apps/registration-time.js';
import type { NimiIntegrationConsumer, NimiIntegrationManagement } from '@nimiplatform/sdk/app';

// Match the local time used by App Center, with enough precision for two
// registrations created close together. The submitted reference stays opaque.
export function registrationLabel(snapshot: NimiIntegrationManagement | null, ref: string, locale: string) {
  const entry = snapshot?.appRegistrations?.[ref];
  if (!entry) return '';
  const date = registrationTime(entry.registeredAt, locale);
  return entry.appId + ' · ' + date;
}

export function ambiguousConsumer(snapshot: NimiIntegrationManagement, app: NimiIntegrationConsumer) {
  const shell = snapshot.developmentConsumerShells;
  const info = snapshot.appRegistrations;
  return snapshot.consumers.some(other => other.consumerRef !== app.consumerRef &&
    other.displayName === app.displayName && other.appId === app.appId && other.sourceKind === app.sourceKind &&
    shell?.[other.consumerRef] === shell?.[app.consumerRef] &&
    (!info?.[app.consumerRef] || info[other.consumerRef]?.registeredAt === info[app.consumerRef]?.registeredAt));
}

export function RegistrationLine({snapshot, id, fallback}: {
  snapshot: NimiIntegrationManagement | null; id: string; fallback?: string;
}) {
  const {t, i18n} = useTranslation();
  const label = registrationLabel(snapshot, id, i18n.language);
  if (!label && !fallback) return null;
  return <span className="mt-1 block break-words text-xs leading-5 text-[var(--nimi-text-secondary)]">
    {label ? t('Integrations.registration', { label }) : fallback}
  </span>;
}

export function integrationConsumerSourceLabel(consumer: NimiIntegrationConsumer | undefined, shells: NimiIntegrationManagement['developmentConsumerShells']) {
  if (consumer?.sourceKind === 'development') {
    const shell = shells?.[consumer.consumerRef];
    if (shell === 'web') return 'Integrations.sourceKinds.developmentWeb';
    if (shell === 'electron') return 'Integrations.sourceKinds.developmentElectron';
  }
  return `Integrations.sourceKinds.${consumer?.sourceKind || 'unknown'}`;
}

export function IntegrationConsumerDetails({ consumerRef, targetRef, operations }: {
  consumerRef: string;
  targetRef?: string;
  operations?: readonly string[];
}) {
  const { t } = useTranslation();
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');

  const copy = async () => {
    setCopyStatus('copying');
    try {
      await navigator.clipboard.writeText(consumerRef);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
  };

  return (
    <details className="mt-2 text-xs text-[var(--nimi-text-muted)]">
      <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]">{t('Integrations.technicalDetails')}</summary>
      <div className="mt-2 max-w-72 space-y-2">
        <p>{t('Integrations.consumerIdentifier')}</p>
        <div className="flex items-start gap-1">
          <code className="block min-w-0 flex-1 select-text break-all">{consumerRef}</code>
          <IconButton
            tone="ghost"
            size="sm"
            aria-label={t('Integrations.copyIdentifier')}
            disabled={copyStatus === 'copying'}
            onClick={() => void copy()}
            icon={copyStatus === 'copied'
              ? <Check className="h-4 w-4" aria-hidden="true" />
              : <Copy className="h-4 w-4" aria-hidden="true" />}
          />
        </div>
        <p role="status" aria-live="polite">
          {copyStatus === 'copied' ? t('Integrations.identifierCopied') : null}
          {copyStatus === 'failed' ? t('Integrations.identifierCopyFailed') : null}
        </p>
        {targetRef ? <>
          <p>{t('Integrations.connectionReference')}</p>
          <code className="block select-text break-all">{targetRef}</code>
        </> : null}
        {operations?.length ? <>
          <p>{t('Integrations.operationIdentifiers')}</p>
          <ul className="space-y-1">
            {operations.map(name => <li key={name}><code className="select-text break-all">{name}</code></li>)}
          </ul>
        </> : null}
      </div>
    </details>
  );
}
