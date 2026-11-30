import { useTranslation } from 'react-i18next';
import { InlineAlert, StatusBadge } from '@nimiplatform/kit/ui';
import type { ExternalTarget } from '@nimiplatform/sdk/runtime/wire-types';
import { Cpu, RefreshCw } from 'lucide-react';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import { Button } from './runtime-config-primitives';
import { displayRuntimeConfigCapabilityLabel } from './runtime-config-capability-labels.js';
import { formatProtoTimestamp, formatShortSha256 } from './runtime-config-external-executor-presentation';

function formatModelSize(sizeBytes: string): string {
  const bytes = Number(sizeBytes);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`;
}

export function ExternalOllamaTargetsSection(props: {
  readonly executorDisabled: boolean;
  readonly targets: readonly ExternalTarget[];
  readonly warnings: readonly string[];
  readonly discoveredAt?: { readonly seconds?: string; readonly nanos?: number };
  readonly loading: boolean;
  readonly error: string;
  readonly onDiscover: (forceRefresh: boolean) => void;
}) {
  const { t } = useTranslation();
  const discoveredAtText = formatProtoTimestamp(props.discoveredAt);

  return (
    <DesktopRecessedWell padding="md">
      <div className="space-y-3" data-testid="external-ollama-targets-section">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[var(--nimi-text-primary)]">
              {t('runtimeConfig.externalExecutors.ollama.title')}
            </h3>
            <p className="mt-0.5 text-xs text-[var(--nimi-text-secondary)]">
              {t('runtimeConfig.externalExecutors.ollama.description')}
            </p>
            {discoveredAtText ? (
              <p className="mt-1 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                {t('runtimeConfig.externalExecutors.ollama.lastDiscovered', { time: discoveredAtText })}
              </p>
            ) : null}
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={props.loading}
            disabled={props.loading || props.executorDisabled}
            onClick={() => props.onDiscover(true)}
            data-testid="external-ollama-discover-button"
          >
            <RefreshCw size={14} aria-hidden="true" />
            {t('runtimeConfig.externalExecutors.ollama.discoverAction')}
          </Button>
        </div>

        {props.executorDisabled ? (
          <InlineAlert tone="neutral">
            <p>{t('runtimeConfig.externalExecutors.ollama.disabledHint')}</p>
          </InlineAlert>
        ) : null}

        {props.error ? (
          <InlineAlert tone="danger" data-testid="external-ollama-discover-error">
            <p>{props.error}</p>
          </InlineAlert>
        ) : null}

        {props.warnings.length > 0 ? (
          <InlineAlert tone="warning" data-testid="external-ollama-discover-warnings">
            <ul className="list-disc space-y-1 pl-4 text-xs">
              {props.warnings.map((warning, index) => (
                <li key={`warning-${index}`}>{warning}</li>
              ))}
            </ul>
          </InlineAlert>
        ) : null}

        {props.targets.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 border-t border-[var(--nimi-border-subtle)] px-4 py-6 text-center">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-muted)]">
              <Cpu size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-[var(--nimi-text-primary)]">
                {t(
                  props.loading
                    ? 'runtimeConfig.externalExecutors.ollama.discoveringTitle'
                    : 'runtimeConfig.externalExecutors.ollama.emptyTitle',
                )}
              </p>
              <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
                {t('runtimeConfig.externalExecutors.ollama.emptyDescription')}
              </p>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--nimi-border-subtle)] border-t border-[var(--nimi-border-subtle)]" role="list" aria-label={t('runtimeConfig.externalExecutors.ollama.title')}>
            {props.targets.map((target) => {
              const meta = target.spec.oneofKind === 'ollamaModel' ? target.spec.ollamaModel : null;
              const modelName = meta?.modelName || target.displayName || target.targetId;
              const digest = meta?.digest || target.contentSha256;
              const shortDigest = formatShortSha256(digest);
              const declared = meta?.declaredCapabilities ?? [];
              const supported = meta?.supportedCapabilities?.length
                ? meta.supportedCapabilities
                : (target.capabilityContract ? [target.capabilityContract] : []);
              const sizeText = meta?.sizeBytes ? formatModelSize(meta.sizeBytes) : '';
              const specs = [
                meta?.family,
                meta?.parameterSize,
                meta?.quantizationLevel,
                sizeText,
                meta?.contextLength ? t('runtimeConfig.externalExecutors.ollama.contextLength', { count: meta.contextLength }) : '',
                meta?.embeddingDimensions ? t('runtimeConfig.externalExecutors.ollama.embeddingDims', { count: meta.embeddingDimensions }) : '',
              ].filter(Boolean);

              return (
                <div
                  key={`${target.targetId}:${target.capabilityContract}`}
                  role="listitem"
                  data-testid={`external-ollama-model:${target.targetId}`}
                  className="py-3 last:pb-0"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-sm font-semibold text-[var(--nimi-text-primary)]">
                        {modelName}
                      </p>
                      {specs.length > 0 ? (
                        <p className="mt-0.5 text-xs text-[var(--nimi-text-secondary)]">
                          {specs.join(' · ')}
                        </p>
                      ) : null}
                    </div>
                    {shortDigest ? (
                      <span
                        title={digest}
                        className="rounded-md border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-2 py-0.5 font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]"
                      >
                        {t('runtimeConfig.externalExecutors.ollama.digestLabel', { digest: shortDigest })}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <p className="text-[length:var(--nimi-type-caption-size)] font-medium text-[var(--nimi-text-muted)]">
                        {t('runtimeConfig.externalExecutors.ollama.supportedCapabilitiesLabel')}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {supported.length > 0 ? supported.map((cap) => (
                          <StatusBadge key={`sup-${cap}`} tone="success" shape="soft">
                            {`${displayRuntimeConfigCapabilityLabel(cap, t)} (${cap})`}
                          </StatusBadge>
                        )) : (
                          <StatusBadge tone="neutral" shape="soft">
                            {t('runtimeConfig.externalExecutors.ollama.noneSupported')}
                          </StatusBadge>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <p className="text-[length:var(--nimi-type-caption-size)] font-medium text-[var(--nimi-text-muted)]">
                        {t('runtimeConfig.externalExecutors.ollama.declaredCapabilitiesLabel')}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {declared.length > 0 ? declared.map((token) => (
                          <StatusBadge key={`dec-${token}`} tone="neutral" shape="outline">
                            {token}
                          </StatusBadge>
                        )) : (
                          <span className="text-xs text-[var(--nimi-text-muted)]">
                            {t('runtimeConfig.externalExecutors.ollama.noneDeclared')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </DesktopRecessedWell>
  );
}
