import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CANONICAL_CAPABILITY_IDS } from '@nimiplatform/kit/core/runtime-capabilities';
import {
  ModelConfigAIConfigSurface,
  type ModelConfigCapabilitySection,
  type ModelConfigCopy,
} from '@nimiplatform/kit/features/model-config';
import type { NimiAIConfigOverwriteInput } from '@nimiplatform/sdk/ai';

import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import {
  partitionAppsAIConfigCapabilities,
  useAppsModelConfigCopy,
} from '../apps/apps-ai-config-section.js';
import {
  formatNimiErrorTechnicalDetail,
  listLiveDiscoverySupportByProvider,
  refreshLiveCloudTargetOptions,
} from './runtime-config-error-diagnostic.js';

export const ACCOUNT_DEFAULT_AI_CONFIG_OWNER_KEY = 'nimi.account-default';
export const ACCOUNT_DEFAULT_AI_CONFIG_QUERY_KEY = ['account-default-ai-config'] as const;

export function useDesktopAccountDefaultAIConfig() {
  const sdk = useDesktopRendererSdk();
  return useQuery({
    queryKey: ACCOUNT_DEFAULT_AI_CONFIG_QUERY_KEY,
    queryFn: () => sdk.accountProduct().accountDefaultAIConfig.get(),
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
}

export function useOverwriteDesktopAccountDefaultAIConfig() {
  const sdk = useDesktopRendererSdk();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: NimiAIConfigOverwriteInput) => (
      sdk.accountProduct().accountDefaultAIConfig.overwrite(input)
    ),
    onSuccess(result) {
      queryClient.setQueryData(ACCOUNT_DEFAULT_AI_CONFIG_QUERY_KEY, {
        config: result.config,
        revision: result.revision,
        effectiveSelections: [],
      });
      void queryClient.invalidateQueries({ queryKey: ACCOUNT_DEFAULT_AI_CONFIG_QUERY_KEY });
    },
  });
}

export interface RuntimeAccountDefaultModelsSectionProps {
  readonly runtimeWritesDisabled?: boolean;
  readonly onOpenCapability: (capabilityContract: string) => void;
}

export function RuntimeAccountDefaultModelsSection({
  runtimeWritesDisabled = false,
  onOpenCapability,
}: RuntimeAccountDefaultModelsSectionProps) {
  const sdk = useDesktopRendererSdk();
  const { t, i18n } = useTranslation();
  const accountDefaults = useDesktopAccountDefaultAIConfig();
  const overwriteAccountDefaults = useOverwriteDesktopAccountDefaultAIConfig();
  const [liveDiscoveryByProvider, setLiveDiscoveryByProvider] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  useEffect(() => {
    let active = true;
    void listLiveDiscoverySupportByProvider(sdk.connectorAdmin())
      .then((byProvider) => {
        if (active) setLiveDiscoveryByProvider(byProvider);
      })
      .catch(() => {
        // Keep conservative default (hidden) when provider catalog is unavailable.
      });
    return () => { active = false; };
  }, [sdk]);

  const copyOverrides = useMemo<Partial<ModelConfigCopy>>(() => ({
    title: t('runtimeConfig.accountDefaults.title', { defaultValue: 'Account default models' }),
    description: t('runtimeConfig.accountDefaults.description', {
      defaultValue: 'Choose the default Local, Cloud, or External model for each capability across your account. New apps inherit these defaults when initialized without changing your per-capability Machine Local active model.',
    }),
    configuredSummary: t('runtimeConfig.accountDefaults.configuredSummary', {
      defaultValue: 'Account default configured',
    }),
    emptySummary: t('runtimeConfig.accountDefaults.emptySummary', {
      defaultValue: 'No account default set',
    }),
    loadFailed: t('runtimeConfig.accountDefaults.loadFailed', {
      defaultValue: 'Account default models could not be loaded from Runtime.',
    }),
    saveFailed: t('runtimeConfig.accountDefaults.saveFailed', {
      defaultValue: 'Runtime could not save account default models.',
    }),
  }), [t]);

  const copy = useAppsModelConfigCopy(ACCOUNT_DEFAULT_AI_CONFIG_OWNER_KEY, copyOverrides);

  const capabilities = accountDefaults.data?.config?.capabilities ?? (accountDefaults.isPending ? undefined : null);
  const capabilitySections = useMemo<readonly ModelConfigCapabilitySection[] | undefined>(() => {
    if (capabilities === undefined) return undefined;
    const plan = partitionAppsAIConfigCapabilities({
      declaredRefs: [],
      configuredContracts: (capabilities ?? []).map((entry) => entry.capabilityContract),
    });
    const sections: ModelConfigCapabilitySection[] = [];
    if (plan.configuredOthers.length > 0) {
      sections.push({
        id: 'configured-defaults',
        title: t('runtimeConfig.accountDefaults.configuredSection', {
          count: plan.configuredOthers.length,
          defaultValue: 'Configured defaults ({{count}})',
        }),
        contracts: plan.configuredOthers,
        collapsible: false,
      });
    }
    if (plan.rest.length > 0) {
      sections.push({
        id: 'rest',
        title: t('runtimeConfig.accountDefaults.restSection', {
          count: plan.rest.length,
          defaultValue: 'All capabilities ({{count}})',
        }),
        contracts: plan.rest,
        defaultExpanded: plan.configuredOthers.length === 0,
      });
    }
    return sections;
  }, [capabilities, t]);

  return (
    <section className="min-w-0 space-y-4" data-testid="runtime-account-default-models-section">
      <header className="space-y-1">
        <h1 className="m-0 text-[length:var(--nimi-type-heading-lg-size)] font-semibold text-[var(--nimi-text-primary)]">
          {copy.title}
        </h1>
        <p className="m-0 max-w-3xl text-[length:var(--nimi-type-body-sm-size)] leading-relaxed text-[var(--nimi-text-muted)]">
          {copy.description}
        </p>
      </header>
      <ModelConfigAIConfigSurface
        context={{ owner: 'app-ai-config', appId: ACCOUNT_DEFAULT_AI_CONFIG_OWNER_KEY }}
        capabilityContracts={CANONICAL_CAPABILITY_IDS}
        capabilitySections={capabilitySections}
        allowedRoutes={['local', 'cloud', 'external']}
        capabilities={capabilities}
        revision={accountDefaults.data?.revision}
        effectiveSelections={accountDefaults.data?.effectiveSelections}
        listOptions={(query) => sdk.accountProduct().accountDefaultAIConfig.listOptions(query)}
        onRefreshLiveCloudModels={(input) => refreshLiveCloudTargetOptions({
          connectors: sdk.connectorAdmin(),
          connectorRef: input.connectorRef,
          capabilityContract: input.capabilityContract,
        })}
        supportsLiveCloudDiscovery={(connector) => (
          liveDiscoveryByProvider.get(connector.provider.trim().toLowerCase().replaceAll('-', '_')) === true
        )}
        loading={accountDefaults.isPending}
        disabled={runtimeWritesDisabled}
        loadError={accountDefaults.isError ? copy.loadFailed : null}
        onRetry={() => { void accountDefaults.refetch(); }}
        onOverwrite={(input) => overwriteAccountDefaults.mutateAsync(input)}
        onOpenMachineLoadout={onOpenCapability}
        formatError={(error) => ({
          message: copy.saveFailed || 'Runtime could not save account default models.',
          technicalDetail: formatNimiErrorTechnicalDetail(error),
        })}
        copy={copy}
        language={i18n.resolvedLanguage || i18n.language}
        showTitle={false}
      />
    </section>
  );
}
