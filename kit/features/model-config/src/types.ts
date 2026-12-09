import type {
  NimiAIConfigEffectiveSelection,
  NimiAIConfigOptionsQuery,
  NimiAIConfigOptionsResult,
  NimiAIConfigOverwriteInput,
  NimiAIConfigOverwriteResult,
  NimiPortableAppAIConfigIntent,
} from '@nimiplatform/kit/core/sdk-contract';

export type ModelConfigOwnerContext =
  | {
      readonly owner: 'app-ai-config';
      readonly appId: string;
    }
  | {
      readonly owner: 'shared-local-agent-ai-config';
    }
  | {
      readonly owner: 'account-default-ai-config';
    }
  | {
      readonly owner: 'machine-loadouts';
    };

export type ModelConfigAIConfigOwnerContext = Exclude<
  ModelConfigOwnerContext,
  { readonly owner: 'machine-loadouts' }
>;

export type ModelConfigEffectiveSelectionProjection = NimiAIConfigEffectiveSelection;

export type ModelConfigCapabilityPosture =
  | 'not-configured'
  | 'local-selection-missing'
  | 'local-configuration-blocked'
  | 'local-configuration-unavailable'
  | 'local-feature-mismatch'
  | 'local-configured'
  | 'cloud-selection-missing'
  | 'cloud-configuration-blocked'
  | 'cloud-configuration-unavailable'
  | 'cloud-configured'
  | 'external-selection-missing'
  | 'external-configuration-blocked'
  | 'external-configuration-unavailable'
  | 'external-configured';

export type ModelConfigFormattedError = {
  readonly message: string;
  readonly technicalDetail?: string;
};

/**
 * Optional list grouping for the AIConfig surface. The host owns the grouping
 * policy and localized titles; each contract still renders through the same
 * row/editor pipeline. Sections render expanded unless defaultExpanded is
 * false, and stay collapsible unless collapsible is false; a non-collapsible
 * section renders its heading as a static label with the rows always visible.
 * Contracts absent from every section render unsectioned after the last
 * section.
 */
export type ModelConfigCapabilitySection = {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly contracts: readonly string[];
  readonly defaultExpanded?: boolean;
  readonly collapsible?: boolean;
};

export type ModelConfigCopy = Partial<{
  readonly title: string;
  readonly description: string;
  readonly backLabel: string;
  readonly detailTitle: (capabilityLabel: string) => string;
  readonly activeModelLabel: string;
  readonly activeModelHint: string;
  readonly activeModelConfiguredLabel: string;
  readonly activeModelSetupPendingLabel: string;
  readonly modelPickerTitle: string;
  readonly modelPickerSearchPlaceholder: string;
  readonly modelPickerLoadingLabel: string;
  readonly modelPickerEmptyLabel: string;
  readonly configuredSummary: string;
  readonly emptySummary: string;
  readonly routeLabel: string;
  readonly localLabel: string;
  readonly cloudLabel: string;
  readonly externalLabel: string;
  readonly saveLocalLabel: string;
  readonly saveCloudLabel: string;
  readonly saveExternalLabel: string;
  readonly savingLabel: string;
  readonly savedLabel: string;
  readonly clearLabel: string;
  readonly clearingLabel: string;
  readonly conflictLabel: string;
  readonly conflictDescription: string;
  readonly conflictCurrentLabel: (revision: string, summary: string) => string;
  readonly advancedLabel: string;
  readonly advancedHint: string;
  readonly requiredFeaturesLabel: string;
  readonly requiredFeaturesPlaceholder: string;
  readonly defaultsLabel: string;
  readonly defaultsPlaceholder: string;
  readonly defaultsUnsetLabel: string;
  readonly defaultsTrueLabel: string;
  readonly defaultsFalseLabel: string;
  readonly defaultsListPlaceholder: string;
  readonly defaultsLocalEffectivePlaceholder: (value: string) => string;
  readonly defaultsCloudEffectivePlaceholder: string;
  readonly defaultsExternalEffectivePlaceholder: string;
  readonly defaultsRandomValue: string;
  readonly localChoiceDescription: string;
  readonly localSelectedLabel: string;
  readonly localMissingLabel: string;
  readonly localBrokenLabel: string;
  readonly localUnavailableLabel: string;
  readonly localMismatchLabel: (features: string) => string;
  readonly openMachineLabel: string;
  readonly cloudConnectorPickerLabel: string;
  readonly cloudConnectorPickerPlaceholder: string;
  readonly cloudConnectorSelectionRequired: string;
  readonly cloudNoConnectorsLabel: string;
  readonly openCloudConnectorsLabel: string;
  readonly cloudImplementationLabel: string;
  readonly cloudImplementationPlaceholder: string;
  readonly cloudTargetLabel: string;
  readonly cloudTargetPlaceholder: string;
  readonly cloudTargetDialogTitle: string;
  readonly cloudTargetDialogDescription: string;
  readonly cloudNoticeLabel: string;
  readonly cloudNoticeDescription: string;
  readonly cloudChatGPTPlanLabel: string;
  readonly cloudChatGPTPlanDescription: string;
  readonly cloudConnectorLabel: string;
  readonly cloudConnectorPlaceholder: string;
  readonly cloudLoadFailed: string;
  readonly cloudBlockedLabel: string;
  readonly cloudCatalogStaleLabel: string;
  readonly verificationStatusLabel: string;
  readonly verificationVerifiedLabel: string;
  readonly verificationUnverifiedLabel: string;
  readonly cloudSourceCatalogLabel: string;
  readonly cloudSourceDiscoveredLabel: string;
  readonly cloudSourceDirectLabel: string;
  readonly cloudRefreshLiveModelsLabel: string;
  readonly cloudRefreshingLiveModelsLabel: string;
  readonly cloudLiveRefreshFailed: string;
  readonly cloudCustomModelSectionLabel: string;
  readonly cloudCustomModelIdPlaceholder: string;
  readonly cloudCustomModelApplyLabel: string;
  readonly cloudWireDialectAdvancedLabel: string;
  readonly cloudWireDialectLabel: string;
  readonly cloudWireDialectDefaultLabel: string;
  readonly cloudContextWindowLabel: string;
  readonly externalExecutorPickerLabel: string;
  readonly externalExecutorPickerPlaceholder: string;
  readonly externalExecutorSelectionRequired: string;
  readonly externalNoExecutorsLabel: string;
  readonly externalNoticeLabel: string;
  readonly externalNoticeDescription: string;
  readonly externalLocalitySameHostLabel: string;
  readonly externalLocalityLanLabel: string;
  readonly externalLocalityCloudLabel: string;
  readonly externalAdapterComfyuiServerLabel: string;
  readonly externalAdapterComfyApiV2Label: string;
  readonly externalAdapterOllamaLabel: string;
  readonly externalLoadFailed: string;
  readonly externalBlockedLabel: string;
  readonly retryLabel: string;
  readonly loadFailed: string;
  readonly saveFailed: string;
  readonly technicalDetailsLabel: string;
  readonly unsupportedCapabilityLabel: string;
  readonly notConfiguredLabel: string;
  readonly configuredLabel: string;
  readonly selectionRequiredLabel: string;
  readonly blockedLabel: string;
  readonly unavailableLabel: string;
  readonly mismatchLabel: string;
  readonly cancelLabel: string;
  readonly confirmSelectionLabel: string;
  readonly capabilityLabel: (capabilityContract: string, fallback: string) => string;
  readonly capabilityDescription: (capabilityContract: string, fallback: string) => string;
}>;

export type ModelConfigOverwrite = (
  input: NimiAIConfigOverwriteInput,
) => Promise<NimiAIConfigOverwriteResult>;

export type ModelConfigListOptions = (
  query: NimiAIConfigOptionsQuery,
) => Promise<NimiAIConfigOptionsResult>;

export type ModelConfigCurrentMachineLocalActionCopy = Readonly<{
  readonly title: string;
  readonly label: string;
  readonly appliedLabel: string;
  readonly hint: string;
  readonly loadingLabel: string;
  readonly retryLabel: string;
  readonly noSelectionLabel: string;
  readonly savingLabel: string;
  readonly committedLabel: string;
  readonly conflictLabel: string;
  readonly conflictCurrentLabel: string;
  readonly currentConfigEmptyLabel: string;
  readonly currentConfigLocalLabel: string;
  readonly currentConfigCloudLabel: string;
  readonly currentConfigExternalLabel: string;
  readonly currentConfigUnsetLabel: string;
  readonly failedLabel: string;
  readonly unavailableLabel: string;
  readonly technicalDetailsLabel: string;
}>;
