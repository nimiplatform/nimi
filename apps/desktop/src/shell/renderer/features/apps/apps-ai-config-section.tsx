import { useCallback, useEffect, useMemo, useState as useRecordState } from 'react';
import { useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, ConfirmDialog, InlineAlert, TextField } from '@nimiplatform/kit/ui';
import { CANONICAL_CAPABILITY_IDS } from '@nimiplatform/kit/core/runtime-capabilities';
import { type NimiAIConfigOverwriteResult } from '@nimiplatform/kit/core/sdk-contract';
import {
  validateAIConfigSlotId,
  type NimiAIConfigRecord,
  type NimiAIConfigSnapshot,
} from '@nimiplatform/sdk/ai';
import { ModelConfigAIConfigSurface, type ModelConfigCapabilitySection, type ModelConfigCopy } from '@nimiplatform/kit/features/model-config';

import { useDesktopRendererCommands, useDesktopRendererSdk } from '../../renderer/binding-context.js';
import {
  useDeleteDesktopNimiAppAIConfigSlot,
  useDesktopNimiAppAIConfig,
  useOverwriteDesktopNimiAppAIConfig,
} from '../chat/chat-nimi-app-ai-config.js';
import { getRuntimeSetupTaskStore } from '../runtime-config/runtime-setup-task-store.js';
import { openOrCreateRuntimeSetupTask } from '../runtime-config/runtime-setup-task-open.js';
import { currentDesktopAccountIdForSetup } from '../runtime-config/runtime-setup-task-ports.js';
import {
  formatNimiErrorTechnicalDetail,
  listLiveDiscoverySupportByProvider,
  refreshLiveCloudTargetOptions,
} from '../runtime-config/runtime-config-error-diagnostic.js';

export const APPS_AI_CONFIG_APP_ACCESS_DOMAIN = 'runtime.consume';

export const CAPABILITY_COPY_KEYS: Readonly<Record<string, {
  readonly label: string;
  readonly description: string;
}>> = Object.freeze({
  'audio.synthesize': {
    label: 'Apps.aiConfig.capability.audioSynthesize.label',
    description: 'Apps.aiConfig.capability.audioSynthesize.description',
  },
  'audio.transcribe': {
    label: 'Apps.aiConfig.capability.audioTranscribe.label',
    description: 'Apps.aiConfig.capability.audioTranscribe.description',
  },
  'audio.speaker.embed': { label: 'Apps.aiConfig.capability.audioSpeakerEmbed.label', description: 'Apps.aiConfig.capability.audioSpeakerEmbed.description' },
  'audio.separate': {
    label: 'Apps.aiConfig.capability.audioSeparate.label',
    description: 'Apps.aiConfig.capability.audioSeparate.description',
  },
  'image.generate': {
    label: 'Apps.aiConfig.capability.imageGenerate.label',
    description: 'Apps.aiConfig.capability.imageGenerate.description',
  },
  'image.upscale': {
    label: 'Apps.aiConfig.capability.imageUpscale.label',
    description: 'Apps.aiConfig.capability.imageUpscale.description',
  },
  'music.generate': {
    label: 'Apps.aiConfig.capability.musicGenerate.label',
    description: 'Apps.aiConfig.capability.musicGenerate.description',
  },
  'music.transcribe': {
    label: 'Apps.aiConfig.capability.musicTranscribe.label',
    description: 'Apps.aiConfig.capability.musicTranscribe.description',
  },
  'audio.voice.convert': {
    label: 'Apps.aiConfig.capability.audioVoiceConvert.label',
    description: 'Apps.aiConfig.capability.audioVoiceConvert.description',
  },
  'text.embed': {
    label: 'Apps.aiConfig.capability.textEmbed.label',
    description: 'Apps.aiConfig.capability.textEmbed.description',
  },
  'text.annotate': {
    label: 'Apps.aiConfig.capability.textAnnotate.label',
    description: 'Apps.aiConfig.capability.textAnnotate.description',
  },
  'audio.sound_effect.generate': {
    label: 'Apps.aiConfig.capability.soundEffectGenerate.label',
    description: 'Apps.aiConfig.capability.soundEffectGenerate.description',
  },
  'text.rerank': {
    label: 'Apps.aiConfig.capability.textRerank.label',
    description: 'Apps.aiConfig.capability.textRerank.description',
  },
  'text.decide': {
    label: 'Apps.aiConfig.capability.textDecide.label',
    description: 'Apps.aiConfig.capability.textDecide.description',
  },
  'text.generate': {
    label: 'Apps.aiConfig.capability.textGenerate.label',
    description: 'Apps.aiConfig.capability.textGenerate.description',
  },
  'video.generate': {
    label: 'Apps.aiConfig.capability.videoGenerate.label',
    description: 'Apps.aiConfig.capability.videoGenerate.description',
  },
  'video.upscale': {
    label: 'Apps.aiConfig.capability.videoUpscale.label',
    description: 'Apps.aiConfig.capability.videoUpscale.description',
  },
  'voice.create': {
    label: 'Apps.aiConfig.capability.voiceCreate.label',
    description: 'Apps.aiConfig.capability.voiceCreate.description',
  },
  'world.generate': {
    label: 'Apps.aiConfig.capability.worldGenerate.label',
    description: 'Apps.aiConfig.capability.worldGenerate.description',
  },
  'image.face_swap': {
    label: 'Apps.aiConfig.capability.imageFaceSwap.label',
    description: 'Apps.aiConfig.capability.imageFaceSwap.description',
  },
  'video.portrait.animate': {
    label: 'Apps.aiConfig.capability.videoPortraitAnimate.label',
    description: 'Apps.aiConfig.capability.videoPortraitAnimate.description',
  },
  'video.transform': {
    label: 'Apps.aiConfig.capability.videoTransform.label',
    description: 'Apps.aiConfig.capability.videoTransform.description',
  },
  'video.face_swap': {
    label: 'Apps.aiConfig.capability.videoFaceSwap.label',
    description: 'Apps.aiConfig.capability.videoFaceSwap.description',
  },
  'realtime.interact': {
    label: 'Apps.aiConfig.capability.realtimeInteract.label',
    description: 'Apps.aiConfig.capability.realtimeInteract.description',
  },
  'vision.locate': {
    label: 'Apps.aiConfig.capability.visionLocate.label',
    description: 'Apps.aiConfig.capability.visionLocate.description',
  },
  'vision.hand_landmarks': {
    label: 'Apps.aiConfig.capability.handLandmarks.label',
    description: 'Apps.aiConfig.capability.handLandmarks.description',
  },
  'image.normal_map': {
    label: 'Apps.aiConfig.capability.normalMap.label',
    description: 'Apps.aiConfig.capability.normalMap.description',
  },
  'document.layout': {
    label: 'Apps.aiConfig.capability.documentLayout.label',
    description: 'Apps.aiConfig.capability.documentLayout.description',
  },
  'document.ocr': {
    label: 'Apps.aiConfig.capability.documentOcr.label',
    description: 'Apps.aiConfig.capability.documentOcr.description',
  },
});

export function appsAIConfigCapabilityContracts(
  appAccess: readonly string[],
): readonly string[] {
  return appAccess.includes(APPS_AI_CONFIG_APP_ACCESS_DOMAIN)
    ? CANONICAL_CAPABILITY_IDS
    : [];
}

export type AppsAIConfigCapabilitySectionPlan = {
  /** Canonical capabilities the App declares in capability_contract_refs. */
  readonly declared: readonly string[];
  /** Saved per-app intents outside the declared set, including non-canonical contracts. */
  readonly configuredOthers: readonly string[];
  /** Everything else; collapsed by default unless it is the only group. */
  readonly rest: readonly string[];
};

/**
 * Presentation grouping for the Apps AI models tab: declared capabilities
 * first, saved overrides visible, the remaining catalog out of the way, all
 * in canonical catalog order. Pure presentation; editing scope is unchanged.
 */
export function partitionAppsAIConfigCapabilities(input: {
  readonly declaredRefs: readonly string[];
  readonly configuredContracts: readonly string[];
}): AppsAIConfigCapabilitySectionPlan {
  const declaredRefs = new Set(input.declaredRefs.map((entry) => entry.trim()).filter(Boolean));
  const configured = new Set(input.configuredContracts.map((entry) => entry.trim()).filter(Boolean));
  const declared: string[] = [];
  const configuredOthers: string[] = [];
  const rest: string[] = [];
  for (const contract of CANONICAL_CAPABILITY_IDS) {
    if (declaredRefs.has(contract)) declared.push(contract);
    else if (configured.has(contract)) configuredOthers.push(contract);
    else rest.push(contract);
  }
  for (const contract of configured) {
    if (!CANONICAL_CAPABILITY_IDS.includes(contract)) configuredOthers.push(contract);
  }
  return { declared, configuredOthers, rest };
}

export function useAppsModelConfigCopy(
  overrides?: Partial<ModelConfigCopy>,
): ModelConfigCopy {
  const { t } = useTranslation();
  return useMemo(() => ({
    title: t('Apps.aiConfig.title', { defaultValue: 'AI models' }),
    description: t('Apps.aiConfig.description', {
      defaultValue: 'Choose the Local, Cloud, or External executor implementation Nimi uses when this app calls an AI capability.',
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
    configuredSummary: t('Apps.aiConfig.configuredSummary', {
      defaultValue: 'Model settings complete',
    }),
    emptySummary: t('Apps.aiConfig.emptySummary', { defaultValue: 'No model selected' }),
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
    openCloudConnectorsLabel: t('Chat.settingsOpenCloudConnectors', {
      defaultValue: 'Configure Cloud Connectors',
    }),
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
    loadFailed: t('Apps.aiConfig.loadFailed', {
      defaultValue: 'This app\'s AI configuration could not be loaded from Runtime.',
    }),
    saveFailed: t('Apps.aiConfig.saveFailed', {
      defaultValue: 'Runtime could not save this app\'s AI configuration.',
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
    capabilityLabel: (capabilityContract: string, fallback: string) => {
      const key = CAPABILITY_COPY_KEYS[capabilityContract]?.label;
      return key ? t(key, { defaultValue: fallback }) : fallback;
    },
    capabilityDescription: (capabilityContract: string, fallback: string) => {
      const key = CAPABILITY_COPY_KEYS[capabilityContract]?.description;
      return key ? t(key, { defaultValue: fallback }) : fallback;
    },
    ...overrides,
  }), [overrides, t]);
}

const DEFAULT_AI_CONFIG_SLOT_ID = 'main';

export function orderedAIConfigSlotRecords(
  records: readonly NimiAIConfigRecord[] | undefined,
  activeSlotId: string,
): readonly string[] {
  const seen = new Set<string>([DEFAULT_AI_CONFIG_SLOT_ID]);
  const named: string[] = [];
  for (const record of records ?? []) {
    const slotId = record.slotId.trim();
    if (!slotId || seen.has(slotId)) continue;
    seen.add(slotId);
    named.push(slotId);
  }
  if (activeSlotId && !seen.has(activeSlotId)) {
    seen.add(activeSlotId);
    named.push(activeSlotId);
  }
  named.sort((left, right) => left.localeCompare(right));
  return [DEFAULT_AI_CONFIG_SLOT_ID, ...named];
}

export interface AppAIConfigSlotControlsProps {
  readonly snapshot: NimiAIConfigSnapshot;
  readonly selectedSlotId?: string;
  readonly busy: boolean;
  readonly readPending: boolean;
  readonly onSelect: (slotId: string | undefined) => void;
  readonly onCreateSlot: (slotId: string, copyCapabilities: boolean) => Promise<boolean>;
  readonly onDeleteSlot: (slotId: string) => Promise<boolean>;
}

export function AppAIConfigSlotControls({
  snapshot,
  selectedSlotId,
  busy,
  readPending,
  onSelect,
  onCreateSlot,
  onDeleteSlot,
}: AppAIConfigSlotControlsProps) {
  const { t } = useTranslation();
  const activeSlotId = selectedSlotId ?? snapshot.record?.slotId ?? DEFAULT_AI_CONFIG_SLOT_ID;
  const slots = useMemo(
    () => orderedAIConfigSlotRecords(snapshot.records, activeSlotId),
    [activeSlotId, snapshot.records],
  );
  const [creating, setCreating] = useRecordState(false);
  const [draftSlotId, setDraftSlotId] = useRecordState('');
  const [copyCurrent, setCopyCurrent] = useRecordState(true);
  const [validationError, setValidationError] = useRecordState('');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useRecordState(false);
  const canDeleteActive = activeSlotId !== DEFAULT_AI_CONFIG_SLOT_ID
    && Boolean(snapshot.records?.some((record) => record.slotId === activeSlotId));

  const submitCreate = async () => {
    const trimmed = draftSlotId.trim();
    let validated: string;
    try {
      validated = validateAIConfigSlotId(trimmed);
    } catch {
      setValidationError(t('Apps.aiConfig.slots.invalidSlotId', {
        defaultValue: 'Enter a valid slot ID (lowercase letters, digits, hyphens, or underscores).',
      }));
      return;
    }
    if (slots.includes(validated)) {
      setValidationError(t('Apps.aiConfig.slots.duplicateSlotId', {
        slotId: validated,
        defaultValue: 'Slot "{{slotId}}" already exists.',
      }));
      return;
    }
    setValidationError('');
    const ok = await onCreateSlot(validated, copyCurrent);
    if (ok) {
      setCreating(false);
      setDraftSlotId('');
      setCopyCurrent(true);
    }
  };

  return (
    <div
      className="mb-4 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3"
      data-testid="apps-ai-config-slot-controls"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="tablist" aria-label={t('Apps.aiConfig.slots.label', { defaultValue: 'Configuration slots' })}>
          {slots.map((slotId) => {
            const active = slotId === activeSlotId;
            return (
              <Button
                key={slotId}
                type="button"
                role="tab"
                aria-selected={active}
                size="sm"
                tone={active ? 'primary' : 'secondary'}
                disabled={busy}
                data-testid={`apps-ai-config-slot:${slotId}`}
                onClick={() => {
                  setValidationError('');
                  onSelect(slotId === DEFAULT_AI_CONFIG_SLOT_ID ? undefined : slotId);
                }}
              >
                {slotId === DEFAULT_AI_CONFIG_SLOT_ID
                  ? t('Apps.aiConfig.slots.mainLabel', { defaultValue: 'main (default)' })
                  : slotId}
              </Button>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            tone="secondary"
            disabled={busy || readPending}
            data-testid="apps-ai-config-slot-add"
            onClick={() => {
              setValidationError('');
              setCreating((open) => !open);
            }}
          >
            {t('Apps.aiConfig.slots.addAction', { defaultValue: 'Add slot' })}
          </Button>
          {canDeleteActive ? (
            <Button
              type="button"
              size="sm"
              tone="ghost"
              disabled={busy || readPending}
              data-testid="apps-ai-config-slot-delete"
              onClick={() => setConfirmDeleteOpen(true)}
            >
              {t('Apps.aiConfig.slots.deleteAction', { defaultValue: 'Delete slot' })}
            </Button>
          ) : null}
        </div>
      </div>

      {creating ? (
        <div className="mt-3 space-y-2 border-t border-[var(--nimi-border-subtle)] pt-3" data-testid="apps-ai-config-slot-create-form">
          <div className="flex flex-wrap items-center gap-2">
            <TextField
              value={draftSlotId}
              onChange={(event) => {
                setDraftSlotId(event.target.value);
                if (validationError) setValidationError('');
              }}
              placeholder={t('Apps.aiConfig.slots.addPlaceholder', { defaultValue: 'Slot ID (e.g. fast, vision)' })}
              aria-label={t('Apps.aiConfig.slots.addPlaceholder', { defaultValue: 'Slot ID (e.g. fast, vision)' })}
              tone={validationError ? 'danger' : 'default'}
              className="min-w-[14rem] flex-1"
              disabled={busy}
              data-testid="apps-ai-config-slot-input"
            />
            <Button
              type="button"
              size="sm"
              tone="primary"
              disabled={busy || !draftSlotId.trim()}
              data-testid="apps-ai-config-slot-create-submit"
              onClick={() => { void submitCreate(); }}
            >
              {t('Apps.aiConfig.slots.createConfirm', { defaultValue: 'Create slot' })}
            </Button>
            <Button
              type="button"
              size="sm"
              tone="ghost"
              disabled={busy}
              onClick={() => {
                setCreating(false);
                setDraftSlotId('');
                setValidationError('');
              }}
            >
              {t('Apps.aiConfig.slots.createCancel', { defaultValue: 'Cancel' })}
            </Button>
          </div>
          <p className="m-0 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
            {t('Apps.aiConfig.slots.addHint', { defaultValue: 'Use 1–32 lowercase letters, digits, hyphens, or underscores.' })}
          </p>
          <Checkbox
            checked={copyCurrent}
            onChange={(event) => setCopyCurrent(event.target.checked)}
            disabled={busy}
            label={t('Apps.aiConfig.slots.copyCurrentLabel', { defaultValue: 'Copy current models into this slot' })}
          />
          {validationError ? <InlineAlert tone="danger">{validationError}</InlineAlert> : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={t('Apps.aiConfig.slots.deleteConfirmTitle', {
          slotId: activeSlotId,
          defaultValue: 'Delete slot "{{slotId}}"?',
        })}
        message={t('Apps.aiConfig.slots.deleteConfirmBody', {
          slotId: activeSlotId,
          defaultValue: 'Remove this named AI configuration slot? Apps requesting "{{slotId}}" will fall back to unset until configured again.',
        })}
        confirmLabel={t('Apps.aiConfig.slots.deleteConfirmAction', { defaultValue: 'Delete slot' })}
        cancelLabel={t('Apps.aiConfig.slots.createCancel', { defaultValue: 'Cancel' })}
        confirmTone="danger"
        loading={busy}
        onConfirm={() => {
          void onDeleteSlot(activeSlotId).then((ok) => {
            if (ok) setConfirmDeleteOpen(false);
          });
        }}
        onClose={() => setConfirmDeleteOpen(false)}
      />
    </div>
  );
}

export interface AppsAIConfigSectionProps {
  readonly appId: string;
  readonly allowedRoutes: readonly ('local' | 'cloud' | 'external')[];
  /** App-declared capability_contract_refs; empty means the App declares none. */
  readonly declaredCapabilityRefs?: readonly string[];
  readonly onAIConfigChanged: (result: NimiAIConfigOverwriteResult) => void;
}

// @nimi-authority: rule.nimi.desktop.shell-ui.r102
export function AppsAIConfigSection({
  appId,
  allowedRoutes,
  declaredCapabilityRefs = [],
  onAIConfigChanged,
}: AppsAIConfigSectionProps) {
  const navigation = useHomeNavigation();
  const runtimeConfigNavigation = useDesktopRendererCommands().runtimeConfigNavigation;
  const sdk = useDesktopRendererSdk();

  const destination = useHomeDestination();
  const recordRef = destination.appId === appId ? destination.appConfigRef : undefined;
  const setRecordRef = (ref: string | undefined) => {
    if (navigation.getSnapshot().current.destination !== destination) return;
    void navigation.replace({ id: 'apps', appId, appSection: 'ai-models', appEntryKey: destination.appEntryKey, appConfigRef: ref });
  };
  const [recordError, setRecordError] = useRecordState('');
  const appAIConfig = useDesktopNimiAppAIConfig(appId, { includeRecords: true, ...(recordRef ? { slotId: recordRef } : {}) });
  // Retain the last records snapshot for this app so switching to a cold slotId
  // keeps AppAIConfigSlotControls mounted and preserves keyboard focus while fetching.
  const [recordsSnapshotState, setRecordsSnapshotState] = useRecordState<{
    readonly appId: string;
    readonly snapshot: typeof appAIConfig.data;
  } | null>(null);
  useEffect(() => {
    if (appAIConfig.data?.records) {
      setRecordsSnapshotState({ appId, snapshot: appAIConfig.data });
    }
  }, [appId, appAIConfig.data]);
  const recordsSnapshot = appAIConfig.data?.records
    ? appAIConfig.data
    : (recordsSnapshotState?.appId === appId ? recordsSnapshotState.snapshot : undefined);
  const activeConfigRef = recordRef ?? appAIConfig.data?.record?.slotId;
  const returnFocus = 'home:' + encodeURIComponent(JSON.stringify({
    id: 'apps', appId, appSection: 'ai-models', appEntryKey: destination.appEntryKey, appConfigRef: activeConfigRef,
  }));
  const overwriteAppAIConfig = useOverwriteDesktopNimiAppAIConfig(appId);
  const deleteAppAIConfigSlot = useDeleteDesktopNimiAppAIConfigSlot(appId);
  const { t, i18n } = useTranslation();
  const copy = useAppsModelConfigCopy();
  const capabilities = appAIConfig.data?.config?.capabilities ?? (appAIConfig.isPending ? undefined : null);
  const capabilitySections = useMemo<readonly ModelConfigCapabilitySection[] | undefined>(() => {
    if (capabilities === undefined) return undefined;
    const plan = partitionAppsAIConfigCapabilities({
      declaredRefs: declaredCapabilityRefs,
      configuredContracts: (capabilities ?? []).map((entry) => entry.capabilityContract),
    });
    const sections: ModelConfigCapabilitySection[] = [];
    if (plan.declared.length > 0) {
      sections.push({
        id: 'declared',
        title: t('Apps.aiConfig.sections.declared', {
          count: plan.declared.length,
          defaultValue: 'Required by this app ({{count}})',
        }),
        contracts: plan.declared,
        collapsible: false,
      });
    }
    if (plan.configuredOthers.length > 0) {
      sections.push({
        id: 'configured-others',
        title: t('Apps.aiConfig.sections.configuredOthers', {
          count: plan.configuredOthers.length,
          defaultValue: 'Other configured capabilities ({{count}})',
        }),
        contracts: plan.configuredOthers,
        collapsible: false,
      });
    }
    if (plan.rest.length > 0) {
      sections.push({
        id: 'rest',
        title: t('Apps.aiConfig.sections.rest', {
          count: plan.rest.length,
          defaultValue: 'All capabilities ({{count}})',
        }),
        contracts: plan.rest,
        defaultExpanded: plan.declared.length === 0 && plan.configuredOthers.length === 0,
      });
    }
    return sections;
  }, [capabilities, declaredCapabilityRefs, t]);
  const overwriteAndRefreshSummary = useCallback(async (
    input: Parameters<typeof overwriteAppAIConfig.mutateAsync>[0],
  ) => {
    const targetSlotId = input.slotId ?? recordRef ?? appAIConfig.data?.record?.slotId;
    const result = await overwriteAppAIConfig.mutateAsync({
      ...input,
      ...(targetSlotId ? { slotId: targetSlotId } : {}),
    });
    if (!result.record || result.record.slotId === DEFAULT_AI_CONFIG_SLOT_ID) onAIConfigChanged(result);
    return result;
  }, [onAIConfigChanged, overwriteAppAIConfig, recordRef, appAIConfig.data?.record?.slotId]);
  const handleCreateSlot = useCallback(async (slotId: string, copyCapabilities: boolean) => {
    try {
      setRecordError('');
      const targetSnapshot = appAIConfig.data ?? recordsSnapshot;
      const result = await overwriteAndRefreshSummary({
        slotId,
        expectedRevision: '0',
        capabilities: copyCapabilities ? targetSnapshot?.config?.capabilities ?? [] : [],
      });
      if (result.outcome === 'conflict') {
        setRecordError(t('Apps.aiConfig.slots.conflictError', {
          defaultValue: 'This slot changed elsewhere. Review the latest configuration and try again.',
        }));
        return false;
      }
      setRecordRef(result.record?.slotId === DEFAULT_AI_CONFIG_SLOT_ID ? undefined : result.record?.slotId ?? slotId);
      return true;
    } catch (caught) {
      setRecordError(caught instanceof Error ? caught.message : String(caught));
      return false;
    }
  }, [appAIConfig.data, overwriteAndRefreshSummary, recordsSnapshot, setRecordRef, t]);
  const handleDeleteSlot = useCallback(async (slotId: string) => {
    try {
      setRecordError('');
      const targetSnapshot = appAIConfig.data ?? recordsSnapshot;
      const record = targetSnapshot?.records?.find((entry) => entry.slotId === slotId);
      const expectedRevision = record?.revision ?? targetSnapshot?.revision ?? '0';
      const result = await deleteAppAIConfigSlot.mutateAsync({ slotId, expectedRevision });
      if (result.outcome === 'conflict') {
        setRecordError(t('Apps.aiConfig.slots.conflictError', {
          defaultValue: 'This slot changed elsewhere. Review the latest configuration and try again.',
        }));
        return false;
      }
      setRecordRef(undefined);
      return true;
    } catch (caught) {
      setRecordError(caught instanceof Error ? caught.message : String(caught));
      return false;
    }
  }, [appAIConfig.data, deleteAppAIConfigSlot, recordsSnapshot, setRecordRef, t]);
  const openMachineLoadout = useCallback((capabilityContract: string) => {
    // Consumer entries open the shared setup task with the exact owner,
    // account snapshot, configRef, and return handle; the task view owns the route from
    // here and never re-sends app input.
    void currentDesktopAccountIdForSetup().then((accountId) => {
      openOrCreateRuntimeSetupTask(getRuntimeSetupTaskStore(), {
        capabilityContract,
        source: {
          kind: 'app',
          ownerAppId: appId,
          ...(activeConfigRef ? { configRef: activeConfigRef } : {}),
          accountId,
          returnFocus,
        },
        openTask: (taskId) => {

          runtimeConfigNavigation.openSetupTask(taskId);
        },
      });
    });
  }, [activeConfigRef, appId, runtimeConfigNavigation, returnFocus]);

  const openProfileUse = useCallback(() => {
    // The profile library opens in this app's owner context (including active configRef):
    // the selected capabilities prepare on this machine and the app routes save once.

    runtimeConfigNavigation.openProfileUse({
      kind: 'app',
      ownerAppId: appId,
      ...(activeConfigRef ? { configRef: activeConfigRef } : {}),
      returnFocus,
    });
  }, [activeConfigRef, appId, runtimeConfigNavigation, returnFocus]);
  const [liveDiscoveryByProvider, setLiveDiscoveryByProvider] = useRecordState<ReadonlyMap<string, boolean>>(() => new Map());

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

  return (
    <section data-testid={`apps-ai-config-${appId}`}>
      {recordsSnapshot?.records ? (
        <AppAIConfigSlotControls
          snapshot={recordsSnapshot}
          selectedSlotId={recordRef}
          busy={overwriteAppAIConfig.isPending || deleteAppAIConfigSlot.isPending}
          readPending={appAIConfig.isFetching || !appAIConfig.data}
          onSelect={(slotId) => {
            setRecordError('');
            setRecordRef(slotId);
          }}
          onCreateSlot={handleCreateSlot}
          onDeleteSlot={handleDeleteSlot}
        />
      ) : null}
      {recordError ? <InlineAlert tone="danger" className="mb-3">{recordError}</InlineAlert> : null}
      <ModelConfigAIConfigSurface key={recordRef ?? DEFAULT_AI_CONFIG_SLOT_ID}
        context={{ owner: 'app-ai-config', appId }}
        capabilityContracts={CANONICAL_CAPABILITY_IDS}
        capabilitySections={capabilitySections}
        allowedRoutes={allowedRoutes}
        capabilities={appAIConfig.data?.config?.capabilities ?? (appAIConfig.isPending ? undefined : null)}
        revision={appAIConfig.data?.revision}
        effectiveSelections={appAIConfig.data?.effectiveSelections}
        listOptions={(query) => (
          appId === sdk.appId() ? sdk.appProduct().aiConfig : sdk.accountProduct().appAIConfig(appId)
        ).listOptions(
          query.kind === 'preset-voices' && activeConfigRef
            ? { ...query, slotId: activeConfigRef }
            : query,
        )}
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
        onOverwrite={overwriteAndRefreshSummary}
        onOpenMachineLoadout={openMachineLoadout}
        formatError={(error) => ({
          message: copy.saveFailed || 'Runtime could not save this app\'s AI configuration.',
          technicalDetail: formatNimiErrorTechnicalDetail(error),
        })}
        copy={copy}
        language={i18n.resolvedLanguage || i18n.language}
        showTitle={false}
        modelSourceSlot={(
          <div
            className="flex flex-wrap items-center gap-3 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3"
            data-testid={`apps-ai-config-profile-source:${appId}`}
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_10%,transparent)] text-[var(--nimi-action-primary-bg)]">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m12 3 9 5-9 5-9-5 9-5Z" />
                <path d="m3 13 9 5 9-5" />
              </svg>
            </span>
            <div className="min-w-0 flex-1 basis-56">
              <div className="text-[length:var(--nimi-type-body-sm-size)] font-semibold text-[var(--nimi-text-primary)]">
                {t('Apps.aiConfig.profileSource.title', { defaultValue: 'Model setups' })}
              </div>
              <p className="m-0 mt-0.5 text-[length:var(--nimi-type-caption-size)] leading-relaxed text-[var(--nimi-text-muted)]">
                {t('Apps.aiConfig.profileSource.hint', { defaultValue: 'Choose a saved or imported model setup, then review, prepare and apply it.' })}
              </p>
            </div>
            <Button
              tone="secondary"
              size="sm"
              className="shrink-0"
              onClick={openProfileUse}
              data-testid={`apps-ai-config-use-profile:${appId}`}
            >
              {t('Apps.aiConfig.profileSource.action', { defaultValue: 'Choose setup' })}
            </Button>
          </div>
        )}
      />
    </section>
  );
}
