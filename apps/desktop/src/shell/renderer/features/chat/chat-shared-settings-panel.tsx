import { useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { InlineAlert, Surface } from '@nimiplatform/kit/ui';
import { ModelConfigAIConfigSurface, type ModelConfigCopy } from '@nimiplatform/kit/features/model-config';

import { useDesktopRendererCommands, useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { DESKTOP_NIMI_APP_ID, useDesktopNimiAppAIConfig, useOverwriteDesktopNimiAppAIConfig } from './chat-nimi-app-ai-config.js';
import { getRuntimeSetupTaskStore } from '../runtime-config/runtime-setup-task-store.js';
import { openRuntimeSetupTaskFromEntry } from '../runtime-config/runtime-setup-task-open.js';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { currentDesktopAccountIdForSetup } from '../runtime-config/runtime-setup-task-ports.js';
import { resolveChatSettingsCapabilityDescription, resolveChatSettingsCapabilityLabel } from './chat-model-config-copy.js';
import { toChatUserFacingRuntimeError } from './chat-runtime-error-message.js';
import {
  formatNimiErrorTechnicalDetail,
  listLiveDiscoverySupportByProvider,
  refreshLiveCloudTargetOptions,
} from '../runtime-config/runtime-config-error-diagnostic.js';

export type ChatSettingsPanelProps = {
  mode?: 'ai' | 'human';
  headerSlot?: ReactNode;
  diagnosticsContent?: ReactNode;
  presenceContent?: ReactNode;
  unavailableReason?: string;
  onDiagnosticsVisibilityChange?: (visible: boolean) => void;
  showPresenceContent?: boolean;
  showDiagnosticsFooter?: boolean;
};

export function DisabledSettingsNote(props: { label: string }) {
  return <InlineAlert tone="info">{props.label}</InlineAlert>;
}

function HumanModeSettings(props: {
  diagnosticsContent?: ReactNode;
  unavailableReason: string;
  onDiagnosticsVisibilityChange?: (visible: boolean) => void;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    props.onDiagnosticsVisibilityChange?.(true);
    return () => { props.onDiagnosticsVisibilityChange?.(false); };
  }, [props.onDiagnosticsVisibilityChange]);

  return (
    <Surface tone="card" className="space-y-3 p-4">
      <div className="text-sm font-semibold text-[var(--nimi-text-primary)]">
        {t('Chat.diagnosticsTitle', { defaultValue: 'Diagnostics' })}
      </div>
      {props.diagnosticsContent || <DisabledSettingsNote label={props.unavailableReason} />}
    </Surface>
  );
}

function useNimiChatModelConfigCopy(): ModelConfigCopy {
  const { t } = useTranslation();
  return useMemo(() => ({
    title: t('Chat.settingsAIModelTitle', { defaultValue: 'AI Model' }),
    description: t('Chat.settingsAppAIConfigOwnerHint', {
      defaultValue: 'Nimi stores capability intent. Runtime validates the committed Local or Cloud choice when execution starts.',
    }),
    backLabel: t('Chat.settingsModelConfigBack', { defaultValue: 'Back' }),
    detailTitle: (capabilityLabel: string) => t('Chat.settingsModelConfigTitle', {
      defaultValue: '{{capability}} Configuration',
      capability: capabilityLabel,
    }),
    activeModelLabel: t('Chat.settingsActiveModel', { defaultValue: 'Active Model' }),
    activeModelHint: t('Chat.settingsActiveModelHint', { defaultValue: 'Click to change model' }),
    activeModelConfiguredLabel: t('Chat.settingsModelConfigured', { defaultValue: 'configured' }),
    activeModelSetupPendingLabel: t('Chat.settingsModelSetupPending', { defaultValue: 'setup pending' }),
    modelPickerTitle: t('Chat.settingsModelPickerTitle', { defaultValue: 'Select Model' }),
    modelPickerSearchPlaceholder: t('Chat.settingsModelPickerSearch', { defaultValue: 'Search models' }),
    modelPickerLoadingLabel: t('Chat.settingsModelPickerLoading', { defaultValue: 'Loading models…' }),
    modelPickerEmptyLabel: t('Chat.settingsModelPickerEmpty', {
      defaultValue: 'No models are available for this capability.',
    }),
    routeLabel: t('Chat.settingsExecutionIntent', { defaultValue: 'Execution intent' }),
    localLabel: t('Chat.settingsIntentLocal', { defaultValue: 'Local' }),
    cloudLabel: t('Chat.settingsIntentCloud', { defaultValue: 'Cloud' }),
    saveLocalLabel: t('Chat.settingsSaveIntent', { defaultValue: 'Save intent' }),
    saveCloudLabel: t('Chat.settingsSaveIntent', { defaultValue: 'Save intent' }),
    savingLabel: t('Chat.settingsSavingIntent', { defaultValue: 'Saving…' }),
    savedLabel: t('Chat.settingsSavedIntent', { defaultValue: 'Saved' }),
    clearLabel: t('Chat.settingsClearIntent', { defaultValue: 'Clear configuration' }),
    clearingLabel: t('Chat.settingsClearingIntent', { defaultValue: 'Clearing…' }),
    conflictLabel: t('Chat.settingsConfigConflict', { defaultValue: 'Configuration changed elsewhere' }),
    conflictDescription: t('Chat.settingsConfigConflictDescription', {
      defaultValue: 'Your draft was kept. Review the current configuration, then save again to replace it.',
    }),
    conflictCurrentLabel: (revision: string, summary: string) => t('Chat.settingsConfigConflictCurrent', {
      defaultValue: 'Current revision {{revision}}: {{summary}}', revision, summary,
    }),
    advancedLabel: t('Chat.settingsAdvanced', { defaultValue: 'Advanced intent' }),
    advancedHint: t('Chat.settingsAdvancedHint', {
      defaultValue: 'Required features and default parameters travel with this App AIConfig intent.',
    }),
    requiredFeaturesLabel: t('Chat.settingsRequiredFeatures', { defaultValue: 'Required features' }),
    requiredFeaturesPlaceholder: t('Chat.settingsRequiredFeaturesPlaceholder', {
      defaultValue: 'Comma-separated CapabilityContract features',
    }),
    defaultsLabel: t('Chat.settingsPortableDefaults', { defaultValue: 'Default parameters' }),
    defaultsPlaceholder: t('Chat.settingsPortableDefaultsPlaceholder', {
      defaultValue: 'Leave a field empty to keep that parameter unset.',
    }),
    defaultsUnsetLabel: t('Chat.settingsDefaultsUnset', { defaultValue: 'Not set' }),
    defaultsTrueLabel: t('Chat.settingsDefaultsTrue', { defaultValue: 'True' }),
    defaultsFalseLabel: t('Chat.settingsDefaultsFalse', { defaultValue: 'False' }),
    defaultsListPlaceholder: t('Chat.settingsDefaultsListPlaceholder', { defaultValue: 'One value per line' }),
    defaultsLocalEffectivePlaceholder: (value: string) => t('Chat.settingsDefaultsLocalEffectivePlaceholder', {
      defaultValue: 'Not set · Engine default {{value}}',
      value,
    }),
    defaultsCloudEffectivePlaceholder: t('Chat.settingsDefaultsCloudEffectivePlaceholder', {
      defaultValue: 'Not set · Provider decides',
    }),
    defaultsRandomValue: t('Chat.settingsDefaultsRandomValue', { defaultValue: 'random' }),
    localChoiceDescription: t('Chat.settingsLocalChoiceDescription', {
      defaultValue: 'Use the model selected in Loadouts.',
    }),
    localSelectedLabel: t('Chat.settingsLocalSelectionSelected', { defaultValue: 'Selected on this machine' }),
    localMissingLabel: t('Chat.settingsLocalSelectionMissing', {
      defaultValue: 'Local intent is saved, but this machine has no selected configuration for this capability.',
    }),
    localBrokenLabel: t('Chat.settingsLocalSelectionBroken', {
      defaultValue: 'The selected machine configuration is blocked:',
    }),
    localUnavailableLabel: t('Chat.settingsLocalSelectionUnavailable', {
      defaultValue: 'Machine-local configuration status is currently unavailable.',
    }),
    cloudBlockedLabel: t('Chat.settingsCloudSelectionBlocked', {
      defaultValue: 'This Cloud selection cannot run right now. Choose the model again or choose another model.',
    }),
    cloudCatalogStaleLabel: t('Chat.settingsCloudCatalogStale', {
      defaultValue: 'The Cloud model list changed after this model was selected. Choose the model again from the current list.',
    }),
    localMismatchLabel: (features: string) => t('Chat.settingsLocalSelectionMismatch', {
      defaultValue: 'The selected machine configuration does not provide required features: {{features}}',
      features,
    }),
    openMachineLabel: t('Chat.settingsOpenLocalConfigurations', {
      defaultValue: 'Open Loadouts',
    }),
    cloudConnectorPickerLabel: t('Chat.settingsCloudConnectorPicker', { defaultValue: 'Cloud Connector' }),
    cloudConnectorPickerPlaceholder: t('Chat.settingsCloudConnectorPickerPlaceholder', {
      defaultValue: 'Select a configured Connector',
    }),
    cloudConnectorSelectionRequired: t('Chat.settingsCloudConnectorSelectionRequired', {
      defaultValue: 'Select a configured Connector before choosing a model.',
    }),
    cloudNoConnectorsLabel: t('Chat.settingsCloudNoConnectors', {
      defaultValue: 'No configured Cloud Connector is available.',
    }),
    openCloudConnectorsLabel: t('Chat.settingsOpenCloudConnectors', { defaultValue: 'Configure Cloud Connectors' }),
    cloudImplementationLabel: t('Chat.settingsCloudImplementation', { defaultValue: 'Cloud implementation' }),
    cloudImplementationPlaceholder: t('Chat.settingsCloudImplementationPlaceholder', {
      defaultValue: 'Choose an existing implementation',
    }),
    cloudTargetLabel: t('Chat.settingsCloudTarget', { defaultValue: 'Provider-model target' }),
    cloudTargetPlaceholder: t('Chat.settingsCloudTargetPlaceholder', { defaultValue: 'Choose an existing target' }),
    cloudTargetDialogTitle: t('Chat.settingsCloudTargetDialogTitle', { defaultValue: 'Choose a Cloud target' }),
    cloudTargetDialogDescription: t('Chat.settingsCloudTargetDialogDescription', {
      defaultValue: 'Review the provider-model details, then confirm the target explicitly.',
    }),
    cloudNoticeLabel: t('Chat.settingsCloudExecutionRoute', { defaultValue: 'Cloud execution' }),
    cloudNoticeDescription: t('Chat.settingsCloudConnectorResolution', {
      defaultValue: 'Requests may leave this device and incur provider charges.',
    }),
    cloudChatGPTPlanLabel: t('Chat.settingsCloudChatGPTPlan', { defaultValue: 'Using ChatGPT plan' }),
    cloudChatGPTPlanDescription: t('Chat.settingsCloudChatGPTPlanDescription', {
      defaultValue: 'Eligible usage with this model counts toward the signed-in ChatGPT plan limits, not a Nimi charge.',
    }),
    cloudConnectorLabel: t('Chat.settingsCloudConnector', { defaultValue: 'Configured Connector' }),
    cloudConnectorPlaceholder: t('Chat.settingsCloudConnectorPlaceholder', {
      defaultValue: 'Choose a connector for this provider',
    }),
    cloudLoadFailed: t('Chat.settingsCloudChoicesLoadFailed', {
      defaultValue: 'Cloud service, model, or Connector choices could not be loaded.',
    }),
    verificationVerifiedLabel: t('Chat.settingsVerificationVerified', { defaultValue: 'Catalog Verified' }),
    verificationUnverifiedLabel: t('Chat.settingsVerificationUnverified', { defaultValue: 'Unverified' }),
    cloudSourceCatalogLabel: t('Chat.settingsCloudSourceCatalog', { defaultValue: 'Catalog' }),
    cloudSourceDiscoveredLabel: t('Chat.settingsCloudSourceDiscovered', { defaultValue: 'Live' }),
    cloudSourceDirectLabel: t('Chat.settingsCloudSourceDirect', { defaultValue: 'Custom' }),
    cloudRefreshLiveModelsLabel: t('Chat.settingsCloudRefreshLiveModels', { defaultValue: 'Refresh live models' }),
    cloudRefreshingLiveModelsLabel: t('Chat.settingsCloudRefreshingLiveModels', { defaultValue: 'Refreshing live models…' }),
    cloudLiveRefreshFailed: t('Chat.settingsCloudLiveRefreshFailed', { defaultValue: 'Live models could not be refreshed.' }),
    cloudCustomModelSectionLabel: t('Chat.settingsCloudCustomModelSection', { defaultValue: 'Custom Model ID' }),
    cloudCustomModelIdPlaceholder: t('Chat.settingsCloudCustomModelIdPlaceholder', { defaultValue: 'Enter model ID (e.g. gpt-5.4)' }),
    cloudCustomModelApplyLabel: t('Chat.settingsCloudCustomModelApply', { defaultValue: 'Use custom model' }),
    cloudWireDialectAdvancedLabel: t('Chat.settingsCloudWireDialectAdvanced', { defaultValue: 'Wire Dialect (Advanced)' }),
    cloudWireDialectLabel: t('Chat.settingsCloudWireDialectLabel', { defaultValue: 'Wire Dialect' }),
    cloudWireDialectDefaultLabel: t('Chat.settingsCloudWireDialectDefault', { defaultValue: 'Capability default' }),
    cloudContextWindowLabel: t('Chat.settingsCloudContextWindow', { defaultValue: 'Context window' }),
    retryLabel: t('Common.retry', { defaultValue: 'Retry' }),
    loadFailed: t('Chat.settingsAppAIConfigUnavailable', {
      defaultValue: 'Nimi AI intent could not be loaded from Runtime.',
    }),
    saveFailed: t('Chat.settingsAppAIConfigSaveFailed', {
      defaultValue: 'Runtime could not save the Nimi AI intent.',
    }),
    technicalDetailsLabel: t('Chat.settingsTechnicalDetails', { defaultValue: 'Technical details' }),
    unsupportedCapabilityLabel: t('Chat.settingsModelUnsupportedCapability', {
      defaultValue: 'This capability is unavailable.',
    }),
    notConfiguredLabel: t('Chat.settingsModelNotConfigured', { defaultValue: 'Not configured' }),
    configuredLabel: t('Chat.settingsModelConfigured', { defaultValue: 'Configured' }),
    selectionRequiredLabel: t('Chat.settingsModelSelectionRequired', { defaultValue: 'Selection required' }),
    blockedLabel: t('Chat.settingsModelBlocked', { defaultValue: 'Blocked' }),
    unavailableLabel: t('Chat.settingsModelUnavailable', { defaultValue: 'Unavailable' }),
    mismatchLabel: t('Chat.settingsModelFeatureMismatch', { defaultValue: 'Feature mismatch' }),
    cancelLabel: t('Chat.settingsModelPickerCancel', { defaultValue: 'Cancel' }),
    confirmSelectionLabel: t('Chat.settingsUseModelSelection', { defaultValue: 'Use selection' }),
    capabilityLabel: (capabilityContract: string, fallback?: string) => (
      resolveChatSettingsCapabilityLabel(capabilityContract, fallback, t)
    ),
    capabilityDescription: (capabilityContract: string, fallback?: string) => (
      resolveChatSettingsCapabilityDescription(capabilityContract, fallback, t)
    ),
  }), [t]);
}

function AiModeSettings(props: {
  headerSlot?: ReactNode;
  presenceContent?: ReactNode;
  diagnosticsContent?: ReactNode;
  unavailableReason: string;
  onDiagnosticsVisibilityChange?: (visible: boolean) => void;
  showPresenceContent?: boolean;
  showDiagnosticsFooter?: boolean;
}) {
  const navigation = useHomeNavigation();
  const runtimeConfigNavigation = useDesktopRendererCommands().runtimeConfigNavigation;
  const sdk = useDesktopRendererSdk();
  const { t, i18n } = useTranslation();
  const copy = useNimiChatModelConfigCopy();

  const appAIConfig = useDesktopNimiAppAIConfig(DESKTOP_NIMI_APP_ID);
  const overwriteAppAIConfig = useOverwriteDesktopNimiAppAIConfig(DESKTOP_NIMI_APP_ID);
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

  useEffect(() => {
    props.onDiagnosticsVisibilityChange?.(true);
    return () => { props.onDiagnosticsVisibilityChange?.(false); };
  }, [props.onDiagnosticsVisibilityChange]);

  const openMachineLoadout = useCallback((capabilityContract: string) => {
    void openRuntimeSetupTaskFromEntry(getRuntimeSetupTaskStore(), {
      navigation, capabilityContract,
      loadSource: async origin => ({
        kind: 'app', ownerAppId: DESKTOP_NIMI_APP_ID,
        accountId: await currentDesktopAccountIdForSetup(),
        returnFocus: 'home:' + encodeURIComponent(JSON.stringify(origin)),
      }),
      openTask: taskId => runtimeConfigNavigation.openSetupTask(taskId),
    }).catch(error => emitFeedbackToast({ kind: 'error', message: toChatUserFacingRuntimeError(error, copy.loadFailed || t('Chat.settingsAppAIConfigUnavailable'), t).message }));
  }, [runtimeConfigNavigation, navigation, copy.loadFailed, t]);

  const footer = props.showDiagnosticsFooter === false ? null : (
    <div className="space-y-2 border-t border-[color-mix(in_srgb,var(--nimi-border-subtle)_70%,transparent)] pt-3">
      {props.diagnosticsContent ? (
        <div data-chat-settings-module="diagnostics" className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--nimi-text-muted)]">
            {t('Chat.diagnosticsTitle', { defaultValue: 'Diagnostics' })}
          </div>
          {props.diagnosticsContent}
        </div>
      ) : (
        <DisabledSettingsNote label={props.unavailableReason} />
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {props.headerSlot}
      {props.showPresenceContent !== false && props.presenceContent ? (
        <div data-chat-settings-module="avatar">{props.presenceContent}</div>
      ) : null}
      <div data-testid="nimi-app-ai-config">
        <ModelConfigAIConfigSurface
          context={{ owner: 'app-ai-config', appId: DESKTOP_NIMI_APP_ID }}
          capabilityContracts={['text.generate']}
          capabilities={appAIConfig.data?.config?.capabilities ?? (appAIConfig.isPending ? undefined : null)}
          revision={appAIConfig.data?.revision}
          effectiveSelections={appAIConfig.data?.effectiveSelections}
          listOptions={(query) => sdk.appProduct().aiConfig.listOptions(query)}
          onRefreshLiveCloudModels={(input) => refreshLiveCloudTargetOptions({
            connectors: sdk.connectorAdmin(),
            connectorRef: input.connectorRef,
            capabilityContract: input.capabilityContract,
          })}
          supportsLiveCloudDiscovery={(connector) => (
            liveDiscoveryByProvider.get(connector.provider.trim().toLowerCase().replaceAll('-', '_')) === true
          )}
          loading={appAIConfig.isPending}
          loadError={appAIConfig.isError ? copy.loadFailed : null}
          onRetry={() => { void appAIConfig.refetch(); }}
          onOverwrite={(input) => overwriteAppAIConfig.mutateAsync(input)}
          onOpenMachineLoadout={openMachineLoadout}
          formatError={(error) => {
            const fallback = copy.saveFailed || 'Runtime could not save the Nimi AI intent.';
            const userFacing = toChatUserFacingRuntimeError(error, fallback, t);
            return {
              message: userFacing.message,
              technicalDetail: formatNimiErrorTechnicalDetail(error),
            };
          }}
          copy={copy}
          language={i18n.resolvedLanguage || i18n.language}
          footer={footer}
        />
      </div>
    </div>
  );
}

export function ChatSettingsPanel({
  mode = 'ai',
  headerSlot,
  diagnosticsContent,
  presenceContent,
  unavailableReason,
  onDiagnosticsVisibilityChange,
  showPresenceContent,
  showDiagnosticsFooter,
}: ChatSettingsPanelProps) {
  const { t } = useTranslation();
  const resolvedUnavailableReason = unavailableReason || t('Chat.settingsUnavailableReason', {
    defaultValue: 'This source does not expose runtime inspect yet.',
  });

  if (mode === 'ai') {
    return (
      <AiModeSettings
        headerSlot={headerSlot}
        presenceContent={presenceContent}
        diagnosticsContent={diagnosticsContent}
        unavailableReason={resolvedUnavailableReason}
        onDiagnosticsVisibilityChange={onDiagnosticsVisibilityChange}
        showPresenceContent={showPresenceContent}
        showDiagnosticsFooter={showDiagnosticsFooter}
      />
    );
  }

  return (
    <div className="space-y-5">
      {headerSlot}
      <HumanModeSettings
        diagnosticsContent={diagnosticsContent}
        unavailableReason={resolvedUnavailableReason}
        onDiagnosticsVisibilityChange={onDiagnosticsVisibilityChange}
      />
    </div>
  );
}
