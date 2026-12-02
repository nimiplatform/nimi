import { useState } from 'react';
import { IconButton } from '@nimiplatform/kit/ui';
import { Check, Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { NimiIntegrationConsumer, NimiIntegrationManagement } from '@nimiplatform/sdk/app';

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
