import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  createNimiCloudAIConfigCapabilityIntent,
  createNimiExternalAIConfigCapabilityIntent,
  createNimiLocalAIConfigCapabilityIntent,
  nimiProviderUsesChatGPTPlan,
  projectPlainCloudModelTarget,
  ReasonCode,
  runtimeAIConfigStructToJson,
  type NimiAIConfigCloudConnectorOption,
  type NimiAIConfigCloudTargetOption,
  type NimiAIConfigExternalAdapterKind,
  type NimiAIConfigExternalExecutorOption,
  type NimiAIConfigExternalLocality,
  type NimiAIConfigExternalTargetOption,
  type NimiCapabilityProfile,
  type NimiCloudModelTarget,
  type NimiCloudModelTargetSource,
  type NimiPortableAppAIConfigIntent,
} from '@nimiplatform/kit/core/sdk-contract';
import {
  CANONICAL_CAPABILITY_CATALOG_BY_ID,
  type CanonicalCapabilityDescriptor,
} from '@nimiplatform/kit/core/runtime-capabilities';
import {
  Button,
  InlineAlert,
  LoadingSkeleton,
  SelectField,
  StatusBadge,
  TextField,
  capabilityIcon,
  cn,
} from '@nimiplatform/kit/ui';
import { FOCUS_RING_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import {
  ModelPickerDialog,
  ModelSelectorTrigger,
  type ModelPickerCandidateAdapter,
} from '@nimiplatform/kit/features/model-picker';
import {
  appRoutePolicyNotice,
  partnerCallModeNotice,
  resolveModelConfigCopy,
  resolveModelConfigOwnerConfigurationLabel,
} from '../copy.js';
import {
  modelConfigCapabilityFallbackLabel,
  modelConfigCapabilityPosture,
  modelConfigHasExactCloudTarget,
  modelConfigHasExactExternalTarget,
  modelConfigJsonHasExactCloudTarget,
  modelConfigMissingRequiredFeatures,
} from '@nimiplatform/kit/core/sdk-contract';
import type {
  ModelConfigAIConfigOwnerContext,
  ModelConfigCapabilityPosture,
  ModelConfigCapabilitySection,
  ModelConfigCopy,
  ModelConfigEffectiveSelectionProjection,
  ModelConfigFormattedError,
  ModelConfigListOptions,
  ModelConfigOverwrite,
} from '../types.js';
import { normalizeCapabilityDefaultNames, sanitizeCapabilityDefaults } from '../capability-defaults.js';
import { CapabilityDefaultsEditor } from './capability-defaults-editor.js';
import { ModelConfigCurrentMachineLocalAction } from './model-config-current-machine-local-action.js';
import { ModelConfigOwnerBoundary } from './model-config-owner-boundary.js';

type ResolvedCopy = ReturnType<typeof resolveModelConfigCopy>;

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => (
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right)))
      : entry
  ));
}

type PostureBadge = {
  readonly label: string;
  readonly tone: 'neutral' | 'success' | 'warning';
};

// A continuous-only Cloud target cannot accept the Agent owner's response
// controls. A missing declaration says nothing about runtime admission.
function continuousOnlyPartnerTarget(
  context: ModelConfigAIConfigOwnerContext, contract: string, profile?: NimiCapabilityProfile,
): boolean {
  if (context.owner !== 'shared-local-agent-ai-config' || contract !== 'realtime.interact'
    || profile?.detail?.oneofKind !== 'realtime') return false;
  const modes = profile.detail.realtime.supportedInteractionModes;
  return modes.length > 0 && modes.every(mode => mode === 'continuous');
}

type ModelConfigRouteChoice =
  | {
      readonly id: string;
      readonly route: 'local';
      readonly label: string;
      readonly description: string;
      readonly state?: ModelConfigEffectiveSelectionProjection['state'];
    }
  | {
      readonly id: string;
      readonly route: 'cloud';
      readonly label: string;
      readonly description: string;
      readonly provider: string;
      readonly connectorRef: string;
      readonly connectorLabel: string;
      readonly target: NimiAIConfigCloudTargetOption;
    }
  | {
      readonly id: string;
      readonly route: 'external';
      readonly label: string;
      readonly description: string;
      readonly executorRef: string;
      readonly executorLabel: string;
      readonly targetRef: string;
      readonly adapterKind?: NimiAIConfigExternalAdapterKind;
      readonly locality?: NimiAIConfigExternalLocality;
      readonly target?: NimiAIConfigExternalTargetOption;
    };

export type ModelConfigAllowedRoute = ModelConfigRouteChoice['route'];

export type { ModelConfigCapabilitySection } from '../types.js';

const DEFAULT_ALLOWED_ROUTES: readonly ModelConfigAllowedRoute[] = ['local', 'cloud', 'external'];

export type ModelConfigAIConfigSurfaceProps = {
  readonly context: ModelConfigAIConfigOwnerContext;
  readonly capabilityContracts: readonly string[];
  /**
   * Optional presentation grouping for the capability list. Row behavior,
   * editing, and overwrite scope are unchanged; contracts not covered by any
   * section render unsectioned after the last section.
   */
  readonly capabilitySections?: readonly ModelConfigCapabilitySection[];
  /** App product policy may narrow the editor without changing AIConfig authority or wire shape. */
  readonly allowedRoutes?: readonly ModelConfigAllowedRoute[];
  /** Opens one requested capability detail on first mount when it is in capabilityContracts. */
  readonly initialCapabilityContract?: string | null;
  /** Null is canonical absence/not configured; undefined is an unavailable read. */
  readonly capabilities: readonly NimiPortableAppAIConfigIntent[] | null | undefined;
  readonly revision?: string;
  /** Route-neutral Runtime effective facts; undefined means this host cannot observe them. */
  readonly effectiveSelections?: readonly ModelConfigEffectiveSelectionProjection[];
  readonly listOptions?: ModelConfigListOptions;
  /** Optional custom list of selectable wire dialects for inline Custom Model ID (`direct`) entry. */
  readonly cloudWireDialectOptions?: (input: {
    readonly provider: string;
    readonly capabilityContract: string;
  }) => readonly string[];
  readonly loading?: boolean;
  readonly disabled?: boolean;
  readonly loadError?: string | null;
  readonly onRetry?: () => void;
  readonly onOverwrite?: ModelConfigOverwrite;
  /** Optional centralized-management handoff. It never gates editing in this surface. */
  readonly onOpenOwnerConfiguration?: () => void;
  readonly onOpenMachineLoadout?: (capabilityContract: string) => void;
  readonly formatError?: (error: unknown) => ModelConfigFormattedError;
  readonly copy?: ModelConfigCopy;
  readonly language?: string | null;
  readonly className?: string;
  /**
   * Hides the surface heading when the surrounding host already labels the
   * surface, such as a tab that carries the same name. Defaults to true.
   */
  readonly showTitle?: boolean;
  readonly titleId?: string;
  readonly headerSlot?: ReactNode;
  /**
   * Another way to choose models, laid out as a peer card beside the
   * on-device action so both sources read as equal choices.
   */
  readonly modelSourceSlot?: ReactNode;
  readonly footer?: ReactNode;
};

function uniqueContracts(
  requested: readonly string[],
  capabilities: readonly NimiPortableAppAIConfigIntent[] | null | undefined,
): readonly string[] {
  return [...new Set([
    ...requested.map((entry) => entry.trim()).filter(Boolean),
    ...(capabilities || []).map((entry) => entry.capabilityContract.trim()).filter(Boolean),
  ])];
}

function statusBadge(
  posture: ReturnType<typeof modelConfigCapabilityPosture>,
  copy: ResolvedCopy,
  missingFeatures: readonly string[] = [],
): PostureBadge {
  const withMissingFeatures = (label: string) => missingFeatures.length ? `${label} · ${missingFeatures.join(', ')}` : label;
  switch (posture) {
    case 'local-configured':
    case 'cloud-configured':
    case 'external-configured':
      return { label: copy.configuredLabel, tone: 'success' };
    case 'local-selection-missing':
    case 'cloud-selection-missing':
    case 'external-selection-missing':
      return { label: copy.selectionRequiredLabel, tone: 'warning' };
    case 'local-configuration-blocked':
    case 'cloud-configuration-blocked':
    case 'external-configuration-blocked':
      return { label: withMissingFeatures(copy.blockedLabel), tone: 'warning' };
    case 'local-configuration-unavailable':
    case 'cloud-configuration-unavailable':
    case 'external-configuration-unavailable':
      return { label: copy.unavailableLabel, tone: 'warning' };
    case 'local-feature-mismatch':
      return { label: withMissingFeatures(copy.mismatchLabel), tone: 'warning' };
    case 'not-configured':
      return { label: copy.notConfiguredLabel, tone: 'neutral' };
  }
}

function descriptorLabel(
  capabilityContract: string,
  descriptor: CanonicalCapabilityDescriptor | undefined,
  copy: ResolvedCopy,
): string {
  return copy.capabilityLabel(
    capabilityContract,
    modelConfigCapabilityFallbackLabel(descriptor?.capabilityId || capabilityContract),
  );
}

function descriptorDescription(
  capabilityContract: string,
  descriptor: CanonicalCapabilityDescriptor | undefined,
  copy: ResolvedCopy,
): string {
  const fallback = descriptor ? copy.description : copy.emptySummary;
  return copy.capabilityDescription(capabilityContract, fallback);
}

const DEFAULT_WIRE_DIALECT_SENTINEL = '__capability_default__';

function shouldExpandWireDialectByDefault(provider: string | undefined): boolean {
  const normalized = (provider || '').trim().toLowerCase().replaceAll('-', '_');
  return normalized === 'openai_compatible' || normalized === 'nimillm';
}

function cloudTargetSourceLabel(source: NimiCloudModelTargetSource, copy: ResolvedCopy): string {
  switch (source) {
    case 'catalog': return copy.cloudSourceCatalogLabel;
    case 'discovered': return copy.cloudSourceDiscoveredLabel;
    case 'direct': return copy.cloudSourceDirectLabel;
  }
}

function formatContextWindowTokens(profile: NimiCapabilityProfile | undefined): string | null {
  const tokens = profile?.contextWindowTokens;
  if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens <= 0) return null;
  return tokens.toLocaleString('en-US');
}

function summarizeCapabilityProfileDetails(
  profile: NimiCapabilityProfile | undefined,
): readonly { readonly label: string; readonly value: string }[] {
  if (!profile) return [];
  const rows: { label: string; value: string }[] = [];
  if (profile.inputRoles.length > 0) {
    rows.push({
      label: 'Inputs',
      value: profile.inputRoles
        .map((role) => `${role.role}:${role.mediaKind}${role.maxItems !== undefined && role.maxItems > 1 ? `×${role.maxItems}` : ''}`)
        .join(', '),
    });
  }
  const detail = profile.detail;
  if (!detail) return rows;
  switch (detail.oneofKind) {
    case 'text': {
      const features: string[] = [];
      if (detail.text.supportsStreaming) features.push('stream');
      if (detail.text.toolUse && detail.text.toolUse.supportedToolSpecKinds.length > 0) features.push('tools');
      if (detail.text.structuredOutput?.strictJsonSchemaSync || detail.text.structuredOutput?.strictJsonSchemaStream) features.push('json-schema');
      if (detail.text.reasoning && (detail.text.reasoning.supportsAdaptive || detail.text.reasoning.supportsRequired)) features.push('reasoning');
      if (detail.text.acceptedAttachmentMimes.length > 0) features.push(`media:${detail.text.acceptedAttachmentMimes.length}`);
      if (features.length > 0) rows.push({ label: 'Text', value: features.join(', ') });
      break;
    }
    case 'image': {
      const parts: string[] = [];
      if (detail.image.supportedOutputFormats.length > 0) parts.push(detail.image.supportedOutputFormats.join('/'));
      if (detail.image.supportedAspectRatios.length > 0) parts.push(detail.image.supportedAspectRatios.slice(0, 4).join(', '));
      if (detail.image.supportedControlTypes.length > 0) parts.push('control');
      if (detail.image.supportsStrength) parts.push('strength');
      if (parts.length > 0) rows.push({ label: 'Image', value: parts.join(' · ') });
      break;
    }
    case 'video': {
      const parts: string[] = [];
      if (detail.video.supportedModes.length > 0) parts.push(detail.video.supportedModes.join('/'));
      if (detail.video.supportedResolutions.length > 0) parts.push(detail.video.supportedResolutions.join(', '));
      if (detail.video.supportedDurationSeconds.length > 0) parts.push(`${detail.video.supportedDurationSeconds.join('/')}s`);
      if (detail.video.supportsGenerateAudio) parts.push('audio');
      if (parts.length > 0) rows.push({ label: 'Video', value: parts.join(' · ') });
      break;
    }
    case 'embed': {
      const parts: string[] = [];
      if (detail.embed.outputDimension !== undefined) parts.push(`${detail.embed.outputDimension}d`);
      if (detail.embed.supportsCustomDimensions) parts.push('custom-dim');
      if (detail.embed.maxBatchSize !== undefined) parts.push(`batch≤${detail.embed.maxBatchSize}`);
      if (parts.length > 0) rows.push({ label: 'Embed', value: parts.join(' · ') });
      break;
    }
    case 'speech': {
      const parts: string[] = [];
      if (detail.speech.supportedAudioFormats.length > 0) parts.push(detail.speech.supportedAudioFormats.join('/'));
      if (detail.speech.supportsTimestamps) parts.push('timestamps');
      if (detail.speech.supportsDiarization) parts.push('diarization');
      if (detail.speech.supportsVoiceCloning) parts.push('voice-clone');
      if (parts.length > 0) rows.push({ label: 'Speech', value: parts.join(' · ') });
      break;
    }
    case 'realtime': {
      const parts: string[] = [];
      if (detail.realtime.supportedInteractionModes.length > 0) parts.push(detail.realtime.supportedInteractionModes.join('/'));
      if (detail.realtime.supportedInputCodecs.length > 0) parts.push(`in:${detail.realtime.supportedInputCodecs.join(',')}`);
      if (detail.realtime.supportedOutputCodecs.length > 0) parts.push(`out:${detail.realtime.supportedOutputCodecs.join(',')}`);
      if (detail.realtime.supportedTurnDetections.length > 0) parts.push(detail.realtime.supportedTurnDetections.join('/'));
      if (parts.length > 0) rows.push({ label: 'Realtime', value: parts.join(' · ') });
      break;
    }
    case 'music': {
      const parts: string[] = [];
      if (detail.music.supportedOutputFormats.length > 0) parts.push(detail.music.supportedOutputFormats.join('/'));
      if (detail.music.lyricsMode) parts.push(`lyrics:${detail.music.lyricsMode}`);
      if (detail.music.scoreMode) parts.push(`score:${detail.music.scoreMode}`);
      if (detail.music.maxDurationSeconds !== undefined) parts.push(`max:${detail.music.maxDurationSeconds}s`);
      if (detail.music.supportsInstrumental) parts.push('instrumental');
      if (detail.music.supportsGeneratedScore) parts.push('generated-score');
      if (detail.music.transcriptionParts.length > 0) parts.push(`parts:${detail.music.transcriptionParts.join(',')}`);
      if (parts.length > 0) rows.push({ label: 'Music', value: parts.join(' · ') });
      break;
    }
  }
  return rows;
}

function parseIntentCloudTarget(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
): NimiCloudModelTarget | null {
  if (intent?.route.oneofKind !== 'cloud' || !intent.route.cloud.target) return null;
  try {
    return projectPlainCloudModelTarget(intent.route.cloud.target);
  } catch {
    return null;
  }
}

function cloudChoiceId(input: {
  readonly connectorRef: string;
  readonly capabilityContract: string;
  readonly target: NimiCloudModelTarget;
}): string {
  return JSON.stringify([
    'cloud',
    input.connectorRef,
    input.capabilityContract,
    input.target.provider,
    input.target.modelId,
    input.target.wireDialect,
    input.target.targetSource,
    input.target.providerBindingId ?? '',
  ]);
}

function localChoice(
  selection: ModelConfigEffectiveSelectionProjection | null | undefined,
  copy: ResolvedCopy,
  hasCommittedLocalIntent: boolean,
  intent?: NimiPortableAppAIConfigIntent | null,
): Extract<ModelConfigRouteChoice, { readonly route: 'local' }> {
  const local = selection?.resource?.oneofKind === 'local' ? selection.resource.local : null;
  const effectiveIntent = intent ?? (
    selection?.capabilityContract
      ? createNimiLocalAIConfigCapabilityIntent({ capabilityContract: selection.capabilityContract, requiredFeatures: [] })
      : null
  );
  const posture = effectiveIntent ? modelConfigCapabilityPosture(effectiveIntent, selection) : undefined;
  const missingFeatures = effectiveIntent ? modelConfigMissingRequiredFeatures(effectiveIntent, selection) : [];
  let description = copy.localChoiceDescription;
  let state = selection?.state;
  if (posture === 'local-feature-mismatch' && missingFeatures.length > 0) {
    description = copy.localMismatchLabel(missingFeatures.join(', '));
    state = 'blocked';
  } else if (selection?.state === 'ready' && local) {
    description = copy.localSelectedLabel;
  } else if (selection?.state === 'missing') {
    description = copy.localMissingLabel;
  } else if (selection?.state === 'blocked') {
    description = missingFeatures.length > 0
      ? `${copy.localBrokenLabel} ${copy.localMismatchLabel(missingFeatures.join(', '))}`
      : copy.localBrokenLabel;
  } else if (selection !== undefined && (selection !== null || hasCommittedLocalIntent)) {
    description = copy.localUnavailableLabel;
  }
  return {
    id: 'local',
    route: 'local',
    label: local?.label || copy.localLabel,
    description,
    state,
  };
}

function cloudOptionChoice(
  connector: NimiAIConfigCloudConnectorOption,
  target: NimiAIConfigCloudTargetOption,
): Extract<ModelConfigRouteChoice, { readonly route: 'cloud' }> {
  const provider = target.target.provider;
  const contextWindow = formatContextWindowTokens(target.capabilityProfile);
  const modelId = target.target.targetSource === 'discovered' && target.label !== target.target.modelId
    ? target.target.modelId
    : null;
  return {
    id: cloudChoiceId({
      connectorRef: connector.connectorRef,
      capabilityContract: target.capabilityContract,
      target: target.target,
    }),
    route: 'cloud',
    label: target.label,
    description: [connector.label, modelId, contextWindow].filter(Boolean).join(' · '),
    provider,
    connectorRef: connector.connectorRef,
    connectorLabel: connector.label,
    target,
  };
}

function externalChoiceId(input: {
  readonly executorRef: string;
  readonly targetRef: string;
  readonly capabilityContract: string;
}): string {
  return JSON.stringify([
    'external',
    input.executorRef,
    input.targetRef,
    input.capabilityContract,
  ]);
}

function externalAdapterLabel(
  adapterKind: NimiAIConfigExternalAdapterKind | undefined,
  copy: ResolvedCopy,
): string {
  switch (adapterKind) {
    case 'comfyui_server': return copy.externalAdapterComfyuiServerLabel;
    case 'comfy_api_v2': return copy.externalAdapterComfyApiV2Label;
    case 'ollama': return copy.externalAdapterOllamaLabel;
    default: return copy.externalLabel;
  }
}

function externalLocalityLabel(
  locality: NimiAIConfigExternalLocality | undefined,
  copy: ResolvedCopy,
): string {
  switch (locality) {
    case 'same_host': return copy.externalLocalitySameHostLabel;
    case 'lan': return copy.externalLocalityLanLabel;
    case 'cloud': return copy.externalLocalityCloudLabel;
    default: return copy.externalLabel;
  }
}

function externalOptionChoice(
  executor: NimiAIConfigExternalExecutorOption,
  target: NimiAIConfigExternalTargetOption,
  copy: ResolvedCopy,
): Extract<ModelConfigRouteChoice, { readonly route: 'external' }> {
  return {
    id: externalChoiceId({
      executorRef: executor.executorRef,
      targetRef: target.targetRef,
      capabilityContract: target.capabilityContract,
    }),
    route: 'external',
    label: target.displayName,
    description: `${executor.displayName} · ${externalLocalityLabel(executor.locality, copy)}`,
    executorRef: executor.executorRef,
    executorLabel: executor.displayName,
    targetRef: target.targetRef,
    adapterKind: target.adapterKind,
    locality: target.locality,
    target,
  };
}

function currentRouteChoice(
  intent: NimiPortableAppAIConfigIntent | null,
  selection: ModelConfigEffectiveSelectionProjection | null | undefined,
  copy: ResolvedCopy,
): ModelConfigRouteChoice | null {
  if (intent?.route.oneofKind === 'local') return localChoice(selection, copy, true, intent);
  if (intent?.route.oneofKind === 'external') {
    if (!modelConfigHasExactExternalTarget(intent)) return null;
    const { executorRef, targetRef } = intent.route.external;
    const effectiveExternal = selection?.resource?.oneofKind === 'external' ? selection.resource.external : null;
    const executorLabel = effectiveExternal?.executor.displayName || executorRef;
    const label = effectiveExternal?.target.displayName || targetRef;
    const adapterKind = effectiveExternal?.target.adapterKind ?? effectiveExternal?.executor.adapterKind;
    const locality = effectiveExternal?.target.locality ?? effectiveExternal?.executor.locality;
    return {
      id: externalChoiceId({
        executorRef,
        targetRef,
        capabilityContract: intent.capabilityContract,
      }),
      route: 'external',
      label,
      description: locality
        ? `${executorLabel} · ${externalLocalityLabel(locality, copy)}`
        : executorLabel,
      executorRef,
      executorLabel,
      targetRef,
      adapterKind,
      locality,
      ...(effectiveExternal?.target ? { target: effectiveExternal.target } : {}),
    };
  }
  if (intent?.route.oneofKind !== 'cloud') return null;
  const cloud = intent.route.cloud;
  const parsedTarget = parseIntentCloudTarget(intent);
  const connectorRef = cloud.connectorRef;
  const effectiveCloud = selection?.resource?.oneofKind === 'cloud' ? selection.resource.cloud : null;
  const connectorLabel = effectiveCloud?.connector.label || connectorRef;
  if (!modelConfigHasExactCloudTarget(intent) || !parsedTarget || !connectorRef) return null;
  const capabilityProfile = effectiveCloud?.target.capabilityProfile ?? selection?.capabilityProfile;
  return {
    id: cloudChoiceId({
      connectorRef,
      capabilityContract: intent.capabilityContract,
      target: parsedTarget,
    }),
    route: 'cloud',
    label: effectiveCloud?.target.label || parsedTarget.modelId,
    description: `${parsedTarget.provider} · ${connectorLabel}`,
    provider: parsedTarget.provider,
    connectorRef,
    connectorLabel,
    target: {
      connectorRef,
      label: effectiveCloud?.target.label || parsedTarget.modelId,
      capabilityContract: intent.capabilityContract,
      target: parsedTarget,
      supportedFeatures: [...(effectiveCloud?.target.supportedFeatures || [])],
      state: selection?.state === 'blocked' || selection?.state === 'missing'
        ? 'blocked'
        : selection?.state === 'unavailable' ? 'blocked' : 'ready',
      reasons: [...(selection?.reasons || [])],
      ...(capabilityProfile ? { capabilityProfile } : {}),
    },
  };
}

function cloudModelLabel(intent: NimiPortableAppAIConfigIntent | null): string | null {
  if (!modelConfigHasExactCloudTarget(intent) || intent?.route.oneofKind !== 'cloud') return null;
  return parseIntentCloudTarget(intent)?.modelId || null;
}

function capabilitySummary(
  intent: NimiPortableAppAIConfigIntent | null,
  selection: ModelConfigEffectiveSelectionProjection | null | undefined,
  descriptor: CanonicalCapabilityDescriptor | undefined,
  copy: ResolvedCopy,
): string {
  const posture = modelConfigCapabilityPosture(intent, selection);
  if (posture === 'local-configured') {
    const local = selection?.resource?.oneofKind === 'local' ? selection.resource.local : null;
    return local?.label || local?.loadoutRef || copy.configuredLabel;
  }
  if (posture === 'cloud-configured') {
    return cloudModelLabel(intent) || statusBadge(posture, copy).label;
  }
  if (posture === 'external-configured') {
    const external = selection?.resource?.oneofKind === 'external' ? selection.resource.external : null;
    const fallbackRef = intent?.route.oneofKind === 'external' ? intent.route.external.targetRef : null;
    return external?.target.displayName || fallbackRef || statusBadge(posture, copy).label;
  }
  if (posture !== 'not-configured') return statusBadge(posture, copy, modelConfigMissingRequiredFeatures(intent, selection)).label;
  return descriptorDescription(intent?.capabilityContract || descriptor?.capabilityId || '', descriptor, copy);
}

function statusDotClass(tone: PostureBadge['tone']): string {
  if (tone === 'success') return 'bg-[var(--nimi-status-success)]';
  if (tone === 'warning') return 'bg-[var(--nimi-status-warning)]';
  return 'bg-[var(--nimi-text-muted)]';
}

function CapabilityIcon(props: { readonly contract: string; readonly tone: PostureBadge['tone'] }) {
  const Icon = capabilityIcon(props.contract);
  const toneClass = props.tone === 'success'
    ? 'bg-[color-mix(in_srgb,var(--nimi-status-success)_10%,transparent)] text-[var(--nimi-status-success)]'
    : props.tone === 'warning'
      ? 'bg-[color-mix(in_srgb,var(--nimi-status-warning)_12%,transparent)] text-[var(--nimi-status-warning)]'
      : 'bg-[var(--nimi-surface-panel)] text-[var(--nimi-text-muted)]';
  return (
    <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-[10px]', toneClass)}>
      <Icon size={16} aria-hidden="true" />
    </span>
  );
}

function defaultFormatError(error: unknown, fallback: string): ModelConfigFormattedError {
  return {
    message: fallback,
    technicalDetail: error instanceof Error ? error.message : String(error),
  };
}

type CapabilityEntry = {
  readonly contract: string;
  readonly descriptor: CanonicalCapabilityDescriptor | undefined;
  readonly intent: NimiPortableAppAIConfigIntent | null;
  readonly selection: ModelConfigEffectiveSelectionProjection | null | undefined;
  readonly badge: PostureBadge;
};

function CapabilityRowButton(props: {
  readonly entry: CapabilityEntry;
  readonly copy: ResolvedCopy;
  readonly onOpen: (contract: string) => void;
}) {
  const { entry, copy } = props;
  return (
    <button
      type="button"
      onClick={() => props.onOpen(entry.contract)}
      className={cn(
        'flex w-full min-w-0 items-center gap-3 rounded-[var(--nimi-radius-md)] border p-3 text-left transition-colors',
        FOCUS_RING_CLASS_NAME,
        entry.badge.tone === 'warning'
          ? 'border-[color-mix(in_srgb,var(--nimi-status-warning)_35%,var(--nimi-border-subtle))] bg-[color-mix(in_srgb,var(--nimi-status-warning)_5%,var(--nimi-surface-card))] hover:border-[var(--nimi-status-warning)]'
          : 'border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] hover:border-[var(--nimi-border-strong)]',
      )}
      data-nimi-model-config-capability={entry.contract}
    >
      <CapabilityIcon contract={entry.contract} tone={entry.badge.tone} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[length:var(--nimi-type-body-sm-size)] font-semibold text-[var(--nimi-text-primary)]">
          {descriptorLabel(entry.contract, entry.descriptor, copy)}
        </span>
        <span className={cn(
          'mt-1 flex items-center gap-1.5 truncate text-[length:var(--nimi-type-caption-size)]',
          entry.badge.tone === 'success'
            ? 'text-[var(--nimi-status-success)]'
            : entry.badge.tone === 'warning'
              ? 'text-[var(--nimi-status-warning)]'
              : 'text-[var(--nimi-text-muted)]',
        )}>
          <span className={cn('h-[5px] w-[5px] shrink-0 rounded-[var(--nimi-radius-full)]', statusDotClass(entry.badge.tone))} />
          <span className="truncate">{capabilitySummary(entry.intent, entry.selection, entry.descriptor, copy)}</span>
        </span>
      </span>
      <svg className="h-4 w-4 shrink-0 text-[var(--nimi-text-muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
    </button>
  );
}

function CapabilitySectionGroup(props: {
  readonly section: ModelConfigCapabilitySection;
  readonly entries: readonly CapabilityEntry[];
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly copy: ResolvedCopy;
  readonly onOpen: (contract: string) => void;
}) {
  const collapsible = props.section.collapsible !== false;
  const expanded = collapsible ? props.expanded : true;
  return (
    <section className="space-y-2" data-nimi-model-config-section={props.section.id}>
      {collapsible ? (
        <button
          type="button"
          onClick={props.onToggle}
          aria-expanded={expanded}
          data-nimi-model-config-section-toggle={props.section.id}
          className={cn('flex w-full min-w-0 items-center gap-2 rounded-[var(--nimi-radius-sm)] py-1 text-left', FOCUS_RING_CLASS_NAME)}
        >
          <svg
            className={cn('h-3.5 w-3.5 shrink-0 text-[var(--nimi-text-muted)] transition-transform', expanded ? 'rotate-90' : '')}
            viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
          ><path d="m9 5 7 7-7 7" /></svg>
          <span className="min-w-0 flex-1 truncate text-[length:var(--nimi-type-body-sm-size)] font-semibold text-[var(--nimi-text-primary)]">
            {props.section.title}
          </span>
        </button>
      ) : (
        <div className="flex w-full min-w-0 items-center gap-2 py-1">
          <span className="min-w-0 flex-1 truncate text-[length:var(--nimi-type-body-sm-size)] font-semibold text-[var(--nimi-text-primary)]">
            {props.section.title}
          </span>
        </div>
      )}
      {expanded && props.section.description ? (
        <p className="m-0 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">{props.section.description}</p>
      ) : null}
      {expanded ? (
        <div className="space-y-2">
          {props.entries.map((entry) => (
            <CapabilityRowButton key={entry.contract} entry={entry} copy={props.copy} onOpen={props.onOpen} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function ModelConfigAIConfigSurface(props: ModelConfigAIConfigSurfaceProps) {
  const copy = useMemo(
    () => resolveModelConfigCopy(props.copy, props.language),
    [props.copy, props.language],
  );
  const contracts = useMemo(
    () => uniqueContracts(props.capabilityContracts, props.capabilities),
    [props.capabilities, props.capabilityContracts],
  );
  const [activeContract, setActiveContract] = useState<string | null>(() => {
    const initial = props.initialCapabilityContract?.trim() || '';
    return initial && contracts.includes(initial) ? initial : null;
  });

  useEffect(() => {
    if (activeContract && !contracts.includes(activeContract)) setActiveContract(null);
  }, [activeContract, contracts]);

  const entries: readonly CapabilityEntry[] = contracts.map((contract) => {
    const descriptor = CANONICAL_CAPABILITY_CATALOG_BY_ID[contract];
    const intent = props.capabilities?.find((entry) => entry.capabilityContract === contract) ?? null;
    const selection = props.effectiveSelections === undefined
      ? undefined
      : props.effectiveSelections.find((entry) => entry.capabilityContract === contract) ?? null;
    const modeMismatch = selection?.resource?.oneofKind === 'cloud'
      && continuousOnlyPartnerTarget(props.context, contract, selection.resource.cloud.target.capabilityProfile ?? selection.capabilityProfile);
    const badge = statusBadge(modeMismatch ? 'cloud-configuration-blocked' : modelConfigCapabilityPosture(intent, selection),
      copy, modelConfigMissingRequiredFeatures(intent, selection));
    return { contract, descriptor, intent, selection, badge };
  });
  const configuredCount = entries.filter((entry) => entry.badge.tone === 'success').length;
  const aggregateBadge: PostureBadge = configuredCount > 0 && configuredCount < entries.length
    ? { label: `${configuredCount}/${entries.length} ${copy.configuredLabel}`, tone: 'warning' }
    : entries.some((entry) => entry.badge.tone === 'warning')
      ? { label: copy.selectionRequiredLabel, tone: 'warning' }
      : configuredCount === entries.length && entries.length > 0
      ? { label: copy.configuredLabel, tone: 'success' }
      : { label: copy.notConfiguredLabel, tone: 'neutral' };
  const activeEntry = entries.find((entry) => entry.contract === activeContract) || null;
  const configurationObserved = props.capabilities !== undefined;
  const allowedRoutes = props.allowedRoutes || DEFAULT_ALLOWED_ROUTES;
  const loadError = props.loadError || (configurationObserved && allowedRoutes.length === 0
    ? appRoutePolicyNotice(false, props.language) : null);
  const currentMachineOwnerKey = props.context.owner === 'app-ai-config'
    ? `app-ai-config:${props.context.appId}`
    : props.context.owner;
  const sections = props.capabilitySections && props.capabilitySections.length > 0
    ? props.capabilitySections
    : null;
  const [sectionExpandedOverrides, setSectionExpandedOverrides] = useState<Readonly<Record<string, boolean>>>({});
  const sectionedGroups = sections
    ? (() => {
        const assigned = new Set<string>();
        const groups = sections.map((section) => {
          const wanted = new Set(section.contracts.map((entry) => entry.trim()).filter(Boolean));
          const sectionEntries = entries.filter((entry) => wanted.has(entry.contract));
          for (const entry of sectionEntries) assigned.add(entry.contract);
          return { section, entries: sectionEntries };
        }).filter((group) => group.entries.length > 0);
        const leftover = entries.filter((entry) => !assigned.has(entry.contract));
        return { groups, leftover };
      })()
    : null;

  return (
    <ModelConfigOwnerBoundary context={props.context} className={cn('min-w-0 space-y-5', props.className)}>
      {props.headerSlot}
      {allowedRoutes.includes('local') || props.modelSourceSlot ? (
        <div
          className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3"
          data-nimi-model-config-model-sources="true"
        >
          {allowedRoutes.includes('local') && (!props.loading || configurationObserved) ? (
            <ModelConfigCurrentMachineLocalAction
              capabilityContracts={props.capabilityContracts}
              ownerKey={currentMachineOwnerKey}
              capabilities={props.capabilities}
              revision={props.revision}
              listOptions={props.listOptions}
              onOverwrite={props.onOverwrite}
              onOpenOwnerConfiguration={props.onOpenOwnerConfiguration}
              disabled={props.disabled}
              language={props.language}
            />
          ) : null}
          {props.modelSourceSlot}
        </div>
      ) : null}
      {loadError ? (
        <div className="flex flex-wrap items-center gap-2">
          <InlineAlert tone="warning">{loadError}</InlineAlert>
          {props.onRetry ? <Button size="sm" tone="secondary" onClick={props.onRetry}>{copy.retryLabel}</Button> : null}
        </div>
      ) : null}
      {props.loading && props.capabilities === undefined ? (
        <LoadingSkeleton lines={2} label={copy.modelPickerLoadingLabel} />
      ) : null}
      {!props.loading && !configurationObserved && !props.loadError ? (
        <InlineAlert tone="warning" data-nimi-model-config-unavailable="true">{copy.loadFailed}</InlineAlert>
      ) : null}

      {!configurationObserved ? null : activeEntry ? (
        <div className="space-y-4" data-nimi-model-config-detail={activeEntry.contract}>
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveContract(null)}
              aria-label={copy.backLabel}
              className={cn('inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--nimi-radius-sm)] px-2 text-xs font-medium text-[var(--nimi-text-secondary)] transition-colors hover:bg-[var(--nimi-surface-panel)] hover:text-[var(--nimi-text-primary)]', FOCUS_RING_CLASS_NAME)}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 19-7-7 7-7" /></svg>
              <span>{copy.backLabel}</span>
            </button>
            <h2 id={props.titleId} className="m-0 min-w-0 flex-1 truncate text-[length:var(--nimi-type-label-size)] font-semibold tracking-tight text-[var(--nimi-text-primary)]">
              {copy.detailTitle(descriptorLabel(activeEntry.contract, activeEntry.descriptor, copy))}
            </h2>
            {activeEntry.badge.tone === 'success' ? null : (
              <StatusBadge tone={activeEntry.badge.tone} className="shrink-0 text-[length:var(--nimi-type-overline-size)]">{activeEntry.badge.label}</StatusBadge>
            )}
          </div>
          <CapabilityIntentEditor
            key={activeEntry.contract}
            capabilityContract={activeEntry.contract}
            allowedRoutes={allowedRoutes}
            descriptor={activeEntry.descriptor}
            currentIntent={activeEntry.intent}
            allCapabilities={props.capabilities || []}
            selection={activeEntry.selection}
            context={props.context}
            revision={props.revision}
            listOptions={props.listOptions}
            cloudWireDialectOptions={props.cloudWireDialectOptions}
            onOverwrite={props.onOverwrite}
            onOpenOwnerConfiguration={props.onOpenOwnerConfiguration}
            onOpenMachineLoadout={props.onOpenMachineLoadout}
            formatError={props.formatError}
            copy={copy}
            language={props.language}
            disabled={props.disabled || allowedRoutes.length === 0}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {props.showTitle === false && sectionedGroups ? null : (
            <div className="flex min-w-0 items-baseline justify-between gap-4">
              {props.showTitle === false ? null : (
                <h2 id={props.titleId} className="m-0 text-[length:var(--nimi-type-body-size)] font-semibold tracking-tight text-[var(--nimi-text-primary)]">{copy.title}</h2>
              )}
              {sectionedGroups ? null : (
                <div className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-[var(--nimi-text-secondary)]">
                  <span className={cn('h-1.5 w-1.5 rounded-[var(--nimi-radius-full)]', statusDotClass(aggregateBadge.tone))} />
                  <span>{aggregateBadge.label}</span>
                </div>
              )}
            </div>
          )}

          {props.capabilities !== undefined ? (
            sectionedGroups ? (
              <div className="space-y-4" data-nimi-model-config-capability-grid="true">
                {sectionedGroups.groups.map((group) => {
                  const expanded = sectionExpandedOverrides[group.section.id]
                    ?? group.section.defaultExpanded !== false;
                  return (
                    <CapabilitySectionGroup
                      key={group.section.id}
                      section={group.section}
                      entries={group.entries}
                      expanded={expanded}
                      onToggle={() => setSectionExpandedOverrides((current) => ({
                        ...current,
                        [group.section.id]: !expanded,
                      }))}
                      copy={copy}
                      onOpen={setActiveContract}
                    />
                  );
                })}
                {sectionedGroups.leftover.length > 0 ? (
                  <div className="space-y-2">
                    {sectionedGroups.leftover.map((entry) => (
                      <CapabilityRowButton key={entry.contract} entry={entry} copy={copy} onOpen={setActiveContract} />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2" data-nimi-model-config-capability-grid="true">
                {entries.map((entry) => (
                  <CapabilityRowButton key={entry.contract} entry={entry} copy={copy} onOpen={setActiveContract} />
                ))}
              </div>
            )
          ) : null}
        </div>
      )}
      {props.footer}
    </ModelConfigOwnerBoundary>
  );
}

type CapabilityIntentEditorProps = {
  readonly capabilityContract: string;
  readonly allowedRoutes: readonly ModelConfigAllowedRoute[];
  readonly descriptor?: CanonicalCapabilityDescriptor;
  readonly currentIntent: NimiPortableAppAIConfigIntent | null;
  readonly allCapabilities: readonly NimiPortableAppAIConfigIntent[];
  readonly selection: ModelConfigEffectiveSelectionProjection | null | undefined;
  readonly context: ModelConfigAIConfigOwnerContext;
  readonly revision?: string;
  readonly listOptions?: ModelConfigListOptions;
  readonly cloudWireDialectOptions?: ModelConfigAIConfigSurfaceProps['cloudWireDialectOptions'];
  readonly onOverwrite?: ModelConfigOverwrite;
  readonly onOpenOwnerConfiguration?: () => void;
  readonly onOpenMachineLoadout?: (capabilityContract: string) => void;
  readonly formatError?: (error: unknown) => ModelConfigFormattedError;
  readonly copy: ResolvedCopy;
  readonly language?: string | null;
  readonly disabled?: boolean;
};

function CapabilityIntentEditor(props: CapabilityIntentEditorProps) {
  if (!props.onOverwrite || props.revision === undefined || !props.listOptions) {
    return <ReadOnlyCapabilityIntentView {...props} />;
  }
  return <EditableCapabilityIntentEditor {...props} />;
}

function ReadOnlyCapabilityIntentView(props: CapabilityIntentEditorProps) {
  const posture = modelConfigCapabilityPosture(props.currentIntent, props.selection);
  const badge = statusBadge(posture, props.copy, modelConfigMissingRequiredFeatures(props.currentIntent, props.selection));
  return (
    <div className="min-w-0 space-y-4" data-nimi-model-config-capability={props.capabilityContract} data-nimi-model-config-read-only="true">
      {!props.descriptor ? <InlineAlert tone="warning">{props.copy.unsupportedCapabilityLabel}</InlineAlert> : null}
      <div className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--nimi-text-primary)]">{props.copy.activeModelLabel}</div>
            <p className="m-0 mt-1 truncate text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-muted)]">
              {capabilitySummary(props.currentIntent, props.selection, props.descriptor, props.copy)}
            </p>
          </div>
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
        </div>
      </div>
      {props.onOpenOwnerConfiguration ? (
        <div className="flex justify-end">
          <Button tone="primary" onClick={props.onOpenOwnerConfiguration} data-nimi-model-config-owner-handoff="true">
            {props.copy.openCloudConnectorsLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function EditableCapabilityIntentEditor(props: CapabilityIntentEditorProps) {
  const currentChoice = useMemo(
    () => currentRouteChoice(props.currentIntent, props.selection, props.copy),
    [props.copy, props.currentIntent, props.selection],
  );
  // Runtime checks the App's route policy before resolving the selected resource.
  const routeNotice = props.context.owner === 'app-ai-config' && currentChoice
    && props.selection?.state === 'blocked' && props.selection.resource === null
    && props.selection.reasons.length === 1 && props.selection.reasons[0] === ReasonCode.AI_ROUTE_UNSUPPORTED
    ? appRoutePolicyNotice(currentChoice.route === 'local', props.language)
    : undefined;
  const localRouteNotice = currentChoice?.route === 'local' ? routeNotice : undefined;
  const committedDefaults = useMemo(
    () => normalizeCapabilityDefaultNames(
      props.capabilityContract,
      runtimeAIConfigStructToJson(props.currentIntent?.defaults),
    ),
    [props.capabilityContract, props.currentIntent?.defaults],
  );
  const currentDefaults = useMemo(
    () => sanitizeCapabilityDefaults(props.capabilityContract, committedDefaults),
    [props.capabilityContract, committedDefaults],
  );
  const syncKey = useMemo(() => JSON.stringify({
    choice: currentChoice?.id || null,
    requiredFeatures: props.currentIntent?.requiredFeatures || [],
    defaults: currentDefaults,
  }), [currentChoice?.id, currentDefaults, props.currentIntent?.requiredFeatures]);
  const lastSyncKey = useRef('');
  const preserveDraftAcrossSync = useRef(false);
  const [draftChoice, setDraftChoice] = useState<ModelConfigRouteChoice | null>(currentChoice);
  const [draftDefaults, setDraftDefaults] = useState(currentDefaults);
  // The effective profile can change without a write to the saved intent.
  useEffect(() => {
    if (currentChoice?.route === 'cloud') {
      setDraftChoice((draft) => draft?.id === currentChoice.id ? currentChoice : draft);
    }
  }, [currentChoice]);
  const [connectors, setConnectors] = useState<readonly NimiAIConfigCloudConnectorOption[]>([]);
  const [connectorRef, setConnectorRef] = useState(currentChoice?.route === 'cloud' ? currentChoice.connectorRef : '');
  const [pickerConnectorRef, setPickerConnectorRef] = useState(currentChoice?.route === 'cloud' ? currentChoice.connectorRef : '');
  const [executors, setExecutors] = useState<readonly NimiAIConfigExternalExecutorOption[]>([]);
  const [executorRef, setExecutorRef] = useState(currentChoice?.route === 'external' ? currentChoice.executorRef : '');
  const [pickerExecutorRef, setPickerExecutorRef] = useState(currentChoice?.route === 'external' ? currentChoice.executorRef : '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerLocalSelection, setPickerLocalSelection] = useState<ModelConfigEffectiveSelectionProjection>();
  const [saving, setSaving] = useState(false);
  const [mutationKind, setMutationKind] = useState<'save' | 'clear' | null>(null);
  const [cloudError, setCloudError] = useState('');
  const [liveRefreshError, setLiveRefreshError] = useState('');
  const [refreshingLiveModels, setRefreshingLiveModels] = useState(false);
  const [optionsVersion, setOptionsVersion] = useState(0);
  const liveRequest = useRef(0);
  const [connectorObservedDialects, setConnectorObservedDialects] = useState<readonly string[]>([]);
  const [customModelId, setCustomModelId] = useState('');
  const [customWireDialect, setCustomWireDialect] = useState('');
  const [wireDialectExpanded, setWireDialectExpanded] = useState(false);
  const lastWireDialectConnectorKeyRef = useRef('');
  const [externalError, setExternalError] = useState('');
  const [saveFailure, setSaveFailure] = useState<ModelConfigFormattedError | null>(null);
  const [conflictCurrent, setConflictCurrent] = useState<{
    readonly revision: string;
    readonly intent: NimiPortableAppAIConfigIntent | null;
  } | null>(null);

  useEffect(() => {
    if (lastSyncKey.current === syncKey) return;
    lastSyncKey.current = syncKey;
    if (preserveDraftAcrossSync.current) return;
    const preserveConnector = currentChoice?.route === 'cloud'
      && draftChoice?.route === 'cloud'
      && currentChoice.id === draftChoice.id;
    const preserveExecutor = currentChoice?.route === 'external'
      && draftChoice?.route === 'external'
      && currentChoice.id === draftChoice.id;
    setDraftChoice(currentChoice);
    setDraftDefaults(currentDefaults);
    if (!preserveConnector) {
      setConnectorRef(currentChoice?.route === 'cloud' ? currentChoice.connectorRef : '');
      setPickerConnectorRef(currentChoice?.route === 'cloud' ? currentChoice.connectorRef : '');
    }
    if (!preserveExecutor) {
      setExecutorRef(currentChoice?.route === 'external' ? currentChoice.executorRef : '');
      setPickerExecutorRef(currentChoice?.route === 'external' ? currentChoice.executorRef : '');
    }
    setSaveFailure(null);
    setConflictCurrent(null);
  }, [currentChoice, currentDefaults, draftChoice, syncKey]);

  // Read the latest host bindings when opening or changing the picker scope.
  // Background snapshot updates must not replace an open list with loading UI.
  const choicesProps = useRef({ props, connectors });
  useLayoutEffect(() => { choicesProps.current = { props, connectors }; });
  const allowedRoutesKey = props.allowedRoutes.join(',');
  const listChoices = useCallback(async (search?: string): Promise<readonly ModelConfigRouteChoice[]> => {
    const { props, connectors: loadedConnectors } = choicesProps.current;
    // A search only queries the selected cloud source. Other routes use local filtering.
    const includeLocal = !search && props.allowedRoutes.includes('local');
    let localSelection: ModelConfigEffectiveSelectionProjection | undefined;
    if (includeLocal) {
      try {
        const result = await props.listOptions!({ kind: 'local-loadouts', capabilityContract: props.capabilityContract });
        if (result.kind !== 'local-loadouts' || result.truncated || result.options.length > 1) {
          throw new Error('Current Local selection projection is incomplete');
        }
        const local = result.options[0];
        if (local && (local.capabilityContract !== props.capabilityContract || !['ready', 'blocked'].includes(local.state))) {
          throw new Error('Current Local selection does not match the capability');
        }
        localSelection = {
          capabilityContract: props.capabilityContract,
          state: local?.state || 'missing',
          resource: local ? { oneofKind: 'local', local } : null,
          reasons: local?.reasons || [],
        };
      } catch {
        localSelection = { capabilityContract: props.capabilityContract, state: 'unavailable', resource: null, reasons: [] };
      }
      setPickerLocalSelection(localSelection);
    }
    const pickerLocalIntent = props.currentIntent?.route.oneofKind === 'local'
      ? props.currentIntent
      : createNimiLocalAIConfigCapabilityIntent({
          capabilityContract: props.capabilityContract,
          requiredFeatures: [...(props.currentIntent?.requiredFeatures || [])],
        });
    const choices: ModelConfigRouteChoice[] = includeLocal
      ? [localChoice(
          localSelection,
          props.copy,
          props.currentIntent?.route.oneofKind === 'local',
          pickerLocalIntent,
        )]
      : [];
    setCloudError('');
    if (props.allowedRoutes.includes('cloud')) {
      try {
        let available = loadedConnectors;
        if (!search) {
          const result = await props.listOptions!({
            kind: 'cloud-connectors', capabilityContract: props.capabilityContract,
          });
          if (result.kind !== 'cloud-connectors') throw new Error('Cloud Connector options mismatch');
          available = result.options;
          setConnectors(available);
        }
        const connector = available.find((entry) => entry.connectorRef === pickerConnectorRef && entry.state === 'ready');
        if (connector) {
          const result = await props.listOptions!({
            kind: 'cloud-targets', capabilityContract: props.capabilityContract,
            connectorRef: connector.connectorRef, ...(search ? { search } : {}),
          });
          if (result.kind !== 'cloud-targets') throw new Error('Cloud target options mismatch');
          const targets = result.options.filter((target) => target.state === 'ready');
          if (!search) setConnectorObservedDialects(targets.map((target) => target.target.wireDialect));
          choices.push(...targets.map((target) => cloudOptionChoice(connector, target)));
        } else {
          setConnectorObservedDialects([]);
        }
      } catch {
        setCloudError(props.copy.cloudLoadFailed);
      }
    }
    if (search) return choices;
    setExternalError('');
    if (props.allowedRoutes.includes('external')) {
      try {
        const executorResult = await props.listOptions!({
          kind: 'external-executors', capabilityContract: props.capabilityContract,
        });
        if (executorResult.kind !== 'external-executors') throw new Error('External executor options mismatch');
        setExecutors(executorResult.options);
        const executor = executorResult.options.find((entry) => entry.executorRef === pickerExecutorRef && entry.state === 'ready');
        if (executor) {
          const targetResult = await props.listOptions!({
            kind: 'external-targets', capabilityContract: props.capabilityContract,
            executorRef: executor.executorRef,
          });
          if (targetResult.kind !== 'external-targets') throw new Error('External target options mismatch');
          choices.push(
            ...targetResult.options
              .filter((target) => target.state === 'ready')
              .map((target) => externalOptionChoice(executor, target, props.copy)),
          );
        }
      } catch {
        setExternalError(props.copy.externalLoadFailed);
      }
    }
    return choices;
  }, [pickerConnectorRef, pickerExecutorRef, allowedRoutesKey, props.capabilityContract, optionsVersion]);

  const pickerAdapter = useMemo<ModelPickerCandidateAdapter<ModelConfigRouteChoice>>(() => ({
    searchSource: 'cloud',
    listCandidates: listChoices,
    getId: (choice) => choice.id,
    getTitle: (choice) => choice.label,
    getDescription: (choice) => choice.route === 'local' && localRouteNotice ? localRouteNotice : choice.description,
    getSource: (choice) => choice.route,
    getBadges: (choice) => {
      if (choice.route === 'cloud') {
        const source = choice.target.target.targetSource;
        return source === 'catalog' ? [] : [{
          label: cloudTargetSourceLabel(source, props.copy),
          tone: 'neutral',
        }];
      }
      return [{
        label: choice.route === 'external'
          ? externalAdapterLabel(choice.adapterKind, props.copy)
          : props.copy.localLabel,
        tone: choice.route === 'local'
          ? (choice.state === 'ready' && !localRouteNotice ? 'success' : 'warning')
          : 'neutral',
      }];
    },
    getSearchText: (choice) => choice.route === 'cloud'
      ? `${choice.label} ${choice.provider} ${choice.target.target.modelId} ${choice.target.target.wireDialect} ${choice.target.target.targetSource}`
      : choice.route === 'external'
        ? `${choice.label} ${choice.executorLabel} ${choice.targetRef} ${choice.target?.modelName || ''}`
        : `${choice.label} ${choice.description}`,
    getDetailRows: (choice) => {
      if (choice.route === 'cloud') {
        const wireDialect = choice.target.capabilityProfile?.wireDialect || choice.target.target.wireDialect;
        const contextWindow = formatContextWindowTokens(choice.target.capabilityProfile);
        const profileRows = summarizeCapabilityProfileDetails(choice.target.capabilityProfile);
        return [
          { label: props.copy.cloudConnectorLabel, value: choice.connectorLabel },
          { label: props.copy.cloudTargetLabel, value: choice.target.target.modelId },
          { label: props.copy.routeLabel, value: cloudTargetSourceLabel(choice.target.target.targetSource, props.copy) },
          ...(wireDialect ? [{ label: props.copy.cloudWireDialectLabel, value: wireDialect }] : []),
          ...(contextWindow ? [{ label: props.copy.cloudContextWindowLabel, value: contextWindow }] : []),
          ...profileRows,
        ];
      }
      if (choice.route === 'external') {
        const extProfile = choice.target?.capabilityProfile;
        const extContext = formatContextWindowTokens(extProfile);
        const extProfileRows = summarizeCapabilityProfileDetails(extProfile);
        return [
          { label: props.copy.externalExecutorPickerLabel, value: choice.executorLabel },
          { label: props.copy.externalLabel, value: externalAdapterLabel(choice.adapterKind, props.copy) },
          ...(choice.locality ? [{ label: props.copy.routeLabel, value: externalLocalityLabel(choice.locality, props.copy) }] : []),
          ...(extContext ? [{ label: props.copy.cloudContextWindowLabel, value: extContext }] : []),
          ...extProfileRows,
        ];
      }
      return [];
    },
  }), [listChoices, localRouteNotice, props.copy]);

  // A committed Connector or ExternalExecutor that is no longer offered reads
  // as unselected so the owner is asked to choose another.
  const selectedPickerConnector = connectors.find((entry) => entry.connectorRef === pickerConnectorRef && entry.state === 'ready') || null;
  const pickerConnectorOffered = Boolean(selectedPickerConnector);
  const pickerExecutorOffered = executors.some((entry) => entry.executorRef === pickerExecutorRef && entry.state === 'ready');

  useEffect(() => {
    const key = `${pickerConnectorRef}::${selectedPickerConnector?.provider || ''}`;
    if (lastWireDialectConnectorKeyRef.current === key) return;
    lastWireDialectConnectorKeyRef.current = key;
    liveRequest.current += 1;
    setRefreshingLiveModels(false);
    setWireDialectExpanded(shouldExpandWireDialectByDefault(selectedPickerConnector?.provider));
    setCustomWireDialect('');
    setCustomModelId('');
    setLiveRefreshError('');
  }, [pickerConnectorRef, selectedPickerConnector?.provider]);

  const handleRefreshLiveModels = async (connector: NimiAIConfigCloudConnectorOption) => {
    const request = ++liveRequest.current;
    setLiveRefreshError('');
    setRefreshingLiveModels(true);
    try {
      const active = props.capabilityContract === 'text.generate' && draftChoice?.route === 'cloud'
        && draftChoice.connectorRef === connector.connectorRef ? draftChoice : undefined;
      const result = await props.listOptions!({
        kind: 'cloud-targets',
        connectorRef: connector.connectorRef,
        capabilityContract: props.capabilityContract,
        refreshLive: true,
        ...(active ? { search: active.target.target.modelId } : {}),
      });
      if (request !== liveRequest.current) return;
      if (result.kind !== 'cloud-targets') throw new Error('Cloud target options mismatch');
      if (active) {
        const target = active.target.target;
        const profile = result.options.find((item) =>
          item.target.modelId === target.modelId
          && item.target.wireDialect === (target.wireDialect || active.target.capabilityProfile?.wireDialect)
          && item.target.providerBindingId === target.providerBindingId)?.capabilityProfile;
        if (profile) {
          setDraftChoice((draft) => draft?.id === active.id
            ? { ...active, target: { ...active.target, capabilityProfile: profile } } : draft);
        }
      }
      // Reload with the current search only after a successful refresh. On failure
      // the picker retains the visible candidates and the user's selection.
      setOptionsVersion((version) => version + 1);
    } catch {
      if (request === liveRequest.current) setLiveRefreshError(props.copy.cloudLiveRefreshFailed);
    } finally {
      if (request === liveRequest.current) setRefreshingLiveModels(false);
    }
  };

  const applyCustomDirectModel = (connector: NimiAIConfigCloudConnectorOption) => {
    const trimmedId = customModelId.trim();
    if (!trimmedId || trimmedId.length > 256) return;
    const wireDialect = customWireDialect.trim();
    const directTarget: NimiAIConfigCloudTargetOption = {
      connectorRef: connector.connectorRef,
      label: trimmedId,
      capabilityContract: props.capabilityContract,
      target: {
        provider: connector.provider,
        modelId: trimmedId,
        wireDialect,
        targetSource: 'direct',
      },
      supportedFeatures: [],
      state: 'ready',
      reasons: [],
    };
    const choice = cloudOptionChoice(connector, directTarget);
    setDraftChoice(choice);
    setConnectorRef(connector.connectorRef);
    setExecutorRef('');
    setSaveFailure(null);
    setPickerOpen(false);
  };
  const selectedConnector = draftChoice?.route === 'cloud'
    ? connectors.find((entry) => entry.connectorRef === draftChoice.connectorRef) || {
        connectorRef: draftChoice.connectorRef,
        label: draftChoice.connectorLabel,
        provider: draftChoice.provider,
        state: 'ready' as const,
        reasons: [],
      }
    : null;
  const selectedExecutor = draftChoice?.route === 'external'
    ? executors.find((entry) => entry.executorRef === draftChoice.executorRef) || {
        executorRef: draftChoice.executorRef,
        displayName: draftChoice.executorLabel,
        adapterKind: draftChoice.adapterKind,
        locality: draftChoice.locality,
        state: 'ready' as const,
        reasons: [],
      }
    : null;
  const exactCloudSelection = draftChoice?.route === 'cloud'
    && modelConfigJsonHasExactCloudTarget(draftChoice.target.target as unknown as Record<string, unknown>);
  const exactExternalSelection = draftChoice?.route === 'external'
    && Boolean(draftChoice.executorRef.trim())
    && Boolean(draftChoice.targetRef.trim());
  const localDraftSelection = props.currentIntent?.route.oneofKind === 'local' ? props.selection : pickerLocalSelection;
  const draftProfile = draftChoice?.route === 'local'
    ? localDraftSelection?.capabilityProfile ?? (localDraftSelection?.resource?.oneofKind === 'local'
      ? localDraftSelection.resource.local.capabilityProfile : undefined)
    : draftChoice?.target?.capabilityProfile
      ?? (draftChoice?.id === currentChoice?.id ? props.selection?.capabilityProfile : undefined);
  const incompatibleCall = draftChoice?.route === 'cloud'
    && continuousOnlyPartnerTarget(props.context, props.capabilityContract, draftProfile);
  const localDraftIntent = draftChoice?.route === 'local'
    ? props.currentIntent?.route.oneofKind === 'local' ? props.currentIntent : createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: props.capabilityContract,
      requiredFeatures: [...(props.currentIntent?.requiredFeatures || [])],
    }) : null;
  const localDraftPosture = draftChoice?.route === 'local'
    ? modelConfigCapabilityPosture(localDraftIntent, localDraftSelection)
    : undefined;
  const missingFeatures = draftChoice?.route === 'local'
    ? modelConfigMissingRequiredFeatures(localDraftIntent, localDraftSelection)
    : [];

  const commit = async () => {
    if (saving || incompatibleCall || !props.descriptor || !draftChoice || !props.allowedRoutes.includes(draftChoice.route) || !props.onOverwrite) return;
    setSaveFailure(null);
    try {
      const requiredFeatures = [...(props.currentIntent?.requiredFeatures || [])];
      const defaults = Object.keys(draftDefaults).length > 0 ? draftDefaults : undefined;
      let intent: NimiPortableAppAIConfigIntent;
      if (draftChoice.route === 'local') {
        intent = createNimiLocalAIConfigCapabilityIntent({
          capabilityContract: props.capabilityContract,
          requiredFeatures,
          ...(defaults ? { defaults } : {}),
        });
      } else if (draftChoice.route === 'external') {
        if (!exactExternalSelection) return;
        intent = createNimiExternalAIConfigCapabilityIntent({
          capabilityContract: props.capabilityContract,
          executorRef: draftChoice.executorRef,
          targetRef: draftChoice.targetRef,
          requiredFeatures,
          ...(defaults ? { defaults } : {}),
        });
      } else {
        if (!selectedConnector || !exactCloudSelection) return;
        intent = createNimiCloudAIConfigCapabilityIntent({
          capabilityContract: props.capabilityContract,
          connectorRef: draftChoice.connectorRef,
          requiredFeatures,
          ...(defaults ? { defaults } : {}),
          target: draftChoice.target.target,
        });
      }
      const next = props.allCapabilities
        .filter((entry) => entry.capabilityContract !== props.capabilityContract)
        .concat(intent);
      preserveDraftAcrossSync.current = true;
      setMutationKind('save');
      setSaving(true);
      const result = await props.onOverwrite({
        expectedRevision: props.revision || '',
        capabilities: next,
      });
      if (result.outcome === 'conflict') {
        setConflictCurrent({
          revision: result.revision,
          intent: result.config?.capabilities.find(
            (entry) => entry.capabilityContract === props.capabilityContract,
          ) ?? null,
        });
        setSaveFailure({
          message: `${props.copy.conflictLabel}. ${props.copy.conflictDescription}`,
        });
        return;
      }
      preserveDraftAcrossSync.current = false;
      setConflictCurrent(null);
      setSaveFailure(null);
    } catch (error) {
      preserveDraftAcrossSync.current = false;
      setConflictCurrent(null);
      setSaveFailure(props.formatError?.(error) || defaultFormatError(error, props.copy.saveFailed));
    } finally {
      setSaving(false);
      setMutationKind(null);
    }
  };

  const clearIntent = async () => {
    if (saving || !props.currentIntent || !props.onOverwrite || !props.revision) return;
    preserveDraftAcrossSync.current = true;
    setSaveFailure(null);
    setMutationKind('clear');
    setSaving(true);
    try {
      const result = await props.onOverwrite({
        expectedRevision: props.revision,
        capabilities: props.allCapabilities.filter(
          (entry) => entry.capabilityContract !== props.capabilityContract,
        ),
      });
      if (result.outcome === 'conflict') {
        setConflictCurrent({
          revision: result.revision,
          intent: result.config?.capabilities.find(
            (entry) => entry.capabilityContract === props.capabilityContract,
          ) ?? null,
        });
        setSaveFailure({
          message: `${props.copy.conflictLabel}. ${props.copy.conflictDescription}`,
        });
        return;
      }
      preserveDraftAcrossSync.current = false;
      setDraftChoice(null);
      setDraftDefaults({});
      setConnectorRef('');
      setPickerConnectorRef('');
      setExecutorRef('');
      setPickerExecutorRef('');
      setConflictCurrent(null);
      setSaveFailure(null);
    } catch (error) {
      preserveDraftAcrossSync.current = false;
      setConflictCurrent(null);
      setSaveFailure(props.formatError?.(error) || defaultFormatError(error, props.copy.saveFailed));
    } finally {
      setSaving(false);
      setMutationKind(null);
    }
  };

  const draftPosture = draftChoice?.route === 'local'
    ? modelConfigCapabilityPosture(
        localDraftIntent,
        localDraftSelection,
      )
    : draftChoice?.route === 'cloud'
      ? currentChoice?.id === draftChoice.id
        ? modelConfigCapabilityPosture(props.currentIntent, props.selection)
        : exactCloudSelection ? 'cloud-configured' : 'not-configured'
      : draftChoice?.route === 'external'
        ? currentChoice?.id === draftChoice.id
          ? modelConfigCapabilityPosture(props.currentIntent, props.selection)
          : exactExternalSelection ? 'external-configured' : 'not-configured'
        : 'not-configured';
  const draftBadge = statusBadge(incompatibleCall ? 'cloud-configuration-blocked' : draftPosture, props.copy, missingFeatures);
  const routeDisabled = Boolean(props.disabled) || saving || !props.descriptor;
  const draftRouteAllowed = draftChoice ? props.allowedRoutes.includes(draftChoice.route) : true;
  const modelDetail = draftChoice?.route === 'local'
    ? props.copy.localLabel
    : draftChoice?.route === 'cloud'
      ? draftChoice.provider
      : draftChoice?.route === 'external'
        ? (draftChoice.adapterKind
            ? `${props.copy.externalLabel} · ${externalAdapterLabel(draftChoice.adapterKind, props.copy)}`
            : props.copy.externalLabel)
        : null;
  const draftRouteNotice = draftChoice?.id === currentChoice?.id ? routeNotice : undefined;
  const modelDetailStatus = !draftChoice ? null
    : draftRouteNotice ? draftBadge.label
    : draftBadge.tone === 'success' ? props.copy.activeModelConfiguredLabel : props.copy.activeModelSetupPendingLabel;
  const displayedChoice = draftChoice?.route === 'local'
    ? localChoice(
        localDraftSelection,
        props.copy,
        props.currentIntent?.route.oneofKind === 'local',
      )
    : draftChoice;
  // The committed Cloud target keeps its typed Runtime reasons so the owner can
  // see why it cannot run, for example after a catalog change, and choose again.
  const committedCloudBlocked = draftChoice?.route === 'cloud'
    && currentChoice?.route === 'cloud'
    && currentChoice.id === draftChoice.id
    && props.selection !== undefined
    && props.selection?.state !== 'ready';
  const committedCloudReasons = committedCloudBlocked ? props.selection?.reasons || [] : [];
  const committedCloudBlockedMessage = !committedCloudBlocked
    ? ''
    : committedCloudReasons.includes('AI_REMOTE_MODEL_CATALOG_STALE')
      ? props.copy.cloudCatalogStaleLabel
      : props.copy.cloudBlockedLabel;
  const committedExternalBlocked = draftChoice?.route === 'external'
    && currentChoice?.route === 'external'
    && currentChoice.id === draftChoice.id
    && props.selection !== undefined
    && props.selection?.state !== 'ready';
  const committedExternalReasons = committedExternalBlocked ? props.selection?.reasons || [] : [];
  const ownerConfigurationLabel = useMemo(
    () => resolveModelConfigOwnerConfigurationLabel(props.language),
    [props.language],
  );
  const showOwnerConfigurationCta = Boolean(props.onOpenOwnerConfiguration)
    && draftPosture !== 'local-configured'
    && draftPosture !== 'cloud-configured'
    && draftPosture !== 'external-configured';
  // The committed intent already matches the draft: Save reads as done until
  // the owner changes the model or a parameter. A blocked Cloud or External
  // target stays savable so the owner can choose it again from the current list.
  const draftMatchesCommitted = Boolean(props.currentIntent)
    && Boolean(draftChoice)
    && draftChoice?.id === currentChoice?.id
    && canonicalJson(draftDefaults) === canonicalJson(committedDefaults)
    && !committedCloudBlocked
    && !committedExternalBlocked
    && !saveFailure;

  return (
    <div className="min-w-0 space-y-4" data-nimi-model-config-capability={props.capabilityContract}>
      {!props.descriptor ? <InlineAlert tone="warning">{props.copy.unsupportedCapabilityLabel}</InlineAlert> : null}

      <div className="grid min-w-0 gap-2">
        <div className="grid min-w-0 gap-0.5">
          <span className="truncate nimi-type-overline uppercase text-[var(--nimi-text-muted)]">
            {props.copy.activeModelLabel}
          </span>
          <span className="truncate text-[length:var(--nimi-type-overline-size)] font-medium text-[var(--nimi-text-muted)]">
            {props.copy.activeModelHint}
          </span>
        </div>
        <ModelSelectorTrigger
          source={displayedChoice?.route || null}
          label={displayedChoice?.label || null}
          detail={modelDetail}
          detailStatus={modelDetailStatus}
          detailTone={draftBadge.tone === 'success' ? 'success' : draftBadge.tone === 'warning' ? 'warning' : 'neutral'}
          hoverBorderTone="success"
          placeholder={props.copy.notConfiguredLabel}
          disabled={routeDisabled}
          dataTestId={`model-config-model-trigger:${props.capabilityContract}`}
          onClick={() => {
            setPickerConnectorRef(connectorRef);
            setPickerExecutorRef(executorRef);
            // Another surface may have refreshed the same Connector since this dialog closed.
            setOptionsVersion((version) => version + 1);
            setLiveRefreshError('');
            setPickerOpen(true);
          }}
        />
        <ModelPickerDialog
          open={pickerOpen}
          presentation="route"
          title={props.copy.modelPickerTitle}
          description={descriptorLabel(props.capabilityContract, props.descriptor, props.copy)}
          adapter={pickerAdapter}
          selectedId={draftChoice?.id || ''}
          initialSourceFilter={draftChoice && props.allowedRoutes.includes(draftChoice.route)
            ? draftChoice.route
            : props.allowedRoutes[0] || 'local'}
          sourceOptions={props.allowedRoutes}
          copy={{
            searchPlaceholder: props.copy.modelPickerSearchPlaceholder,
            sourceFilterLabel: props.copy.routeLabel,
            loadingLabel: props.copy.modelPickerLoadingLabel,
            emptyLabel: props.copy.modelPickerEmptyLabel,
            sourceEmptyLabels: {
              cloud: cloudError || (connectors.length === 0
                ? props.copy.cloudNoConnectorsLabel
                : !pickerConnectorOffered
                  ? props.copy.cloudConnectorSelectionRequired
                  : props.copy.modelPickerEmptyLabel),
              external: externalError || (executors.length === 0
                ? props.copy.externalNoExecutorsLabel
                : !pickerExecutorOffered
                  ? props.copy.externalExecutorSelectionRequired
                  : props.copy.modelPickerEmptyLabel),
            },
            retryLabel: props.copy.retryLabel,
            sourceLabels: {
              local: props.copy.localLabel,
              cloud: props.copy.cloudLabel,
              external: props.copy.externalLabel,
            },
            cancelLabel: props.copy.cancelLabel,
            confirmLabel: props.copy.confirmSelectionLabel,
          }}
          renderSourceControls={({ source, isLoading, clearSelection }) => {
            if (source === 'external') {
              return (
                <div className="space-y-2.5">
                  <InlineAlert tone="warning" data-nimi-model-config-external-picker-notice="true">
                    {props.copy.externalNoticeDescription}
                  </InlineAlert>
                  {executors.length === 0 ? (
                    !isLoading && !externalError && props.onOpenOwnerConfiguration ? (
                      <Button
                        size="sm"
                        tone="secondary"
                        onClick={props.onOpenOwnerConfiguration}
                        data-nimi-model-config-owner-handoff="true"
                      >
                        {ownerConfigurationLabel}
                      </Button>
                    ) : null
                  ) : (
                    <label
                      className="grid gap-1.5 text-xs font-semibold text-[var(--nimi-text-primary)]"
                      data-nimi-model-config-external-executor-picker="true"
                    >
                      <span>{props.copy.externalExecutorPickerLabel}</span>
                      <SelectField
                        aria-label={props.copy.externalExecutorPickerLabel}
                        value={pickerExecutorOffered ? pickerExecutorRef : ''}
                        placeholder={props.copy.externalExecutorPickerPlaceholder}
                        contentLayer="dialog"
                        options={executors.filter((entry) => entry.state === 'ready').map((entry) => ({
                          value: entry.executorRef,
                          label: `${entry.displayName} · ${externalAdapterLabel(entry.adapterKind, props.copy)} · ${externalLocalityLabel(entry.locality, props.copy)}`,
                        }))}
                        onValueChange={(value) => {
                          clearSelection();
                          setPickerExecutorRef(value);
                          setExternalError('');
                        }}
                      />
                    </label>
                  )}
                </div>
              );
            }
            if (source !== 'cloud') return null;
            if (connectors.length === 0) {
              return !isLoading && !cloudError && props.onOpenOwnerConfiguration ? (
                <Button
                  size="sm"
                  tone="secondary"
                  onClick={props.onOpenOwnerConfiguration}
                  data-nimi-model-config-owner-handoff="true"
                >
                  {ownerConfigurationLabel}
                </Button>
              ) : null;
            }
            const connectorSelectableDialects = (selectedPickerConnector?.selectableDialects ?? [])
              .map((entry) => entry.trim())
              .filter(Boolean);
            const hostWireDialects = connectorSelectableDialects.length === 0
              ? (props.cloudWireDialectOptions?.({
                  provider: selectedPickerConnector?.provider || '',
                  capabilityContract: props.capabilityContract,
                }) ?? [])
                  .map((entry) => entry.trim())
                  .filter(Boolean)
              : [];
            const wireDialectChoices = selectedPickerConnector
              ? [...new Set(
                  connectorSelectableDialects.length > 0
                    ? connectorSelectableDialects
                    : [
                        ...hostWireDialects,
                        ...connectorObservedDialects,
                      ],
                )]
              : [];
            const canRefreshLiveModels = selectedPickerConnector?.supportsLiveDiscovery;
            return (
              <div className="space-y-2.5">
                <label
                  className="grid gap-1.5 text-xs font-semibold text-[var(--nimi-text-primary)]"
                  data-nimi-model-config-cloud-connector-picker="true"
                >
                  <span>{props.copy.cloudConnectorPickerLabel}</span>
                  <SelectField
                    aria-label={props.copy.cloudConnectorPickerLabel}
                    value={pickerConnectorOffered ? pickerConnectorRef : ''}
                    placeholder={props.copy.cloudConnectorPickerPlaceholder}
                    contentLayer="dialog"
                    options={connectors.filter((entry) => entry.state === 'ready').map((entry) => ({
                      value: entry.connectorRef,
                      label: `${entry.label} · ${entry.provider}`,
                    }))}
                    onValueChange={(value) => {
                      clearSelection();
                      setPickerConnectorRef(value);
                      setCloudError('');
                    }}
                  />
                </label>
                {selectedPickerConnector ? (
                  <div className="space-y-2.5">
                    {canRefreshLiveModels ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Button
                          size="sm"
                          tone="secondary"
                          disabled={refreshingLiveModels || isLoading}
                          data-nimi-model-config-refresh-live-models="true"
                          onClick={() => { void handleRefreshLiveModels(selectedPickerConnector); }}
                        >
                          {refreshingLiveModels
                            ? props.copy.cloudRefreshingLiveModelsLabel
                            : props.copy.cloudRefreshLiveModelsLabel}
                        </Button>
                      </div>
                    ) : null}
                    {canRefreshLiveModels && liveRefreshError ? <InlineAlert tone="warning">{liveRefreshError}</InlineAlert> : null}
                    <div
                      className="space-y-2 rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-2.5"
                      data-nimi-model-config-custom-model-form="true"
                    >
                      <div className="text-xs font-semibold text-[var(--nimi-text-primary)]">
                        {props.copy.cloudCustomModelSectionLabel}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <TextField
                          aria-label={props.copy.cloudCustomModelSectionLabel}
                          value={customModelId}
                          maxLength={256}
                          placeholder={props.copy.cloudCustomModelIdPlaceholder}
                          className="min-w-[180px] flex-1"
                          data-nimi-model-config-custom-model-id="true"
                          onChange={(event) => setCustomModelId(event.currentTarget.value)}
                        />
                        <Button
                          size="sm"
                          tone="secondary"
                          disabled={!customModelId.trim()}
                          data-nimi-model-config-custom-model-apply="true"
                          onClick={() => applyCustomDirectModel(selectedPickerConnector)}
                        >
                          {props.copy.cloudCustomModelApplyLabel}
                        </Button>
                      </div>
                      <div data-nimi-model-config-wire-dialect-advanced="true">
                        <button
                          type="button"
                          aria-expanded={wireDialectExpanded}
                          data-nimi-model-config-wire-dialect-toggle="true"
                          onClick={() => setWireDialectExpanded((expanded) => !expanded)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-[var(--nimi-radius-sm)] text-xs font-medium text-[var(--nimi-text-secondary)] hover:text-[var(--nimi-text-primary)]',
                            FOCUS_RING_CLASS_NAME,
                          )}
                        >
                          <svg
                            className={cn('h-3.5 w-3.5 shrink-0 transition-transform', wireDialectExpanded ? 'rotate-90' : '')}
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="m9 5 7 7-7 7" />
                          </svg>
                          <span>{props.copy.cloudWireDialectAdvancedLabel}</span>
                        </button>
                        {wireDialectExpanded ? (
                          <div className="mt-2" data-nimi-model-config-wire-dialect-select="true">
                            <SelectField
                              aria-label={props.copy.cloudWireDialectLabel}
                              value={customWireDialect || DEFAULT_WIRE_DIALECT_SENTINEL}
                              contentLayer="dialog"
                              options={[
                                { value: DEFAULT_WIRE_DIALECT_SENTINEL, label: props.copy.cloudWireDialectDefaultLabel },
                                ...wireDialectChoices.map((dialect) => ({
                                  value: dialect,
                                  label: dialect,
                                })),
                              ]}
                              onValueChange={(value) => setCustomWireDialect(
                                value === DEFAULT_WIRE_DIALECT_SENTINEL ? '' : value,
                              )}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          }}
          renderItemActions={(choice) => {
            if (choice.route !== 'local' || localRouteNotice) return null;
            if (props.onOpenMachineLoadout) {
              return (
                <Button
                  size="sm"
                  tone="secondary"
                  onClick={() => props.onOpenMachineLoadout?.(props.capabilityContract)}
                >
                  {props.copy.openMachineLabel}
                </Button>
              );
            }
            if (props.onOpenOwnerConfiguration && choice.state !== 'ready') {
              return (
                <Button
                  size="sm"
                  tone="secondary"
                  onClick={props.onOpenOwnerConfiguration}
                  data-nimi-model-config-owner-handoff="true"
                >
                  {ownerConfigurationLabel}
                </Button>
              );
            }
            return null;
          }}
          onClose={() => setPickerOpen(false)}
          onConfirm={(choice) => {
            setDraftChoice(choice);
            setConnectorRef(choice.route === 'cloud' ? choice.connectorRef : '');
            setExecutorRef(choice.route === 'external' ? choice.executorRef : '');
            setSaveFailure(null);
          }}
        />
      </div>

      {draftChoice?.route === 'local' ? (
        <LocalSelectionSummary
          selection={localDraftSelection}
          routeNotice={draftRouteNotice}
          posture={localDraftPosture}
          missingFeatures={missingFeatures}
          copy={props.copy}
          hasCommittedLocalIntent={props.currentIntent?.route.oneofKind === 'local'}
          onOpenMachineLoadout={props.onOpenMachineLoadout ? () => props.onOpenMachineLoadout?.(props.capabilityContract) : undefined}
          onOpenOwnerConfiguration={props.onOpenOwnerConfiguration}
          ownerConfigurationLabel={ownerConfigurationLabel}
        />
      ) : null}

      {draftChoice?.route === 'cloud' ? (
        <div className="space-y-3 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3" data-nimi-model-config-cloud="true">
          <div>
            <div className="text-xs font-semibold text-[var(--nimi-text-primary)]">{props.copy.cloudNoticeLabel}</div>
            <p className="m-0 mt-1 text-[length:var(--nimi-type-overline-size)] leading-relaxed text-[var(--nimi-text-muted)]">{props.copy.cloudNoticeDescription}</p>
          </div>
          {nimiProviderUsesChatGPTPlan(selectedConnector?.provider) ? (
            <div data-nimi-model-config-chatgpt-plan="true">
              <div className="text-xs font-semibold text-[var(--nimi-text-primary)]">{props.copy.cloudChatGPTPlanLabel}</div>
              <p className="m-0 mt-1 text-[length:var(--nimi-type-overline-size)] leading-relaxed text-[var(--nimi-text-muted)]">{props.copy.cloudChatGPTPlanDescription}</p>
            </div>
          ) : null}
          {cloudError ? <InlineAlert tone="warning">{cloudError}</InlineAlert> : null}
          <InlineAlert tone="info">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold">
                {selectedConnector ? `${selectedConnector.label} · ${selectedConnector.provider}` : props.copy.cloudConnectorSelectionRequired}
              </div>
              {draftChoice.target.target.targetSource !== 'catalog' ? (
                <StatusBadge tone="neutral" data-nimi-model-config-target-source={draftChoice.target.target.targetSource}>
                  {cloudTargetSourceLabel(draftChoice.target.target.targetSource, props.copy)}
                </StatusBadge>
              ) : null}
            </div>
            {(() => {
              const wireDialect = draftChoice.target.capabilityProfile?.wireDialect || draftChoice.target.target.wireDialect;
              const contextWindow = formatContextWindowTokens(draftChoice.target.capabilityProfile);
              const detailRows = summarizeCapabilityProfileDetails(draftChoice.target.capabilityProfile);
              if (!wireDialect && !contextWindow && detailRows.length === 0) return null;
              return (
                <div
                  className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-secondary)]"
                  data-nimi-model-config-capability-profile="true"
                >
                  {wireDialect ? <span>{`${props.copy.cloudWireDialectLabel}: ${wireDialect}`}</span> : null}
                  {contextWindow ? <span>{`${props.copy.cloudContextWindowLabel}: ${contextWindow}`}</span> : null}
                  {detailRows.map((row) => (
                    <span key={`${row.label}:${row.value}`}>{`${row.label}: ${row.value}`}</span>
                  ))}
                </div>
              );
            })()}
          </InlineAlert>
          {incompatibleCall ? (
            <InlineAlert tone="warning">{partnerCallModeNotice(props.language)}</InlineAlert>
          ) : committedCloudBlockedMessage ? (
            <div className="space-y-2" data-nimi-model-config-cloud-blocked="true">
              <InlineAlert tone="warning">{draftRouteNotice ?? committedCloudBlockedMessage}</InlineAlert>
              {committedCloudReasons.length > 0 ? (
                <details className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] p-2 text-xs text-[var(--nimi-text-secondary)]">
                  <summary className={cn('cursor-pointer rounded-sm font-semibold', FOCUS_RING_CLASS_NAME)}>{props.copy.technicalDetailsLabel}</summary>
                  <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[length:var(--nimi-type-overline-size)]">{committedCloudReasons.join('\n')}</pre>
                </details>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {draftChoice?.route === 'external' ? (
        <div
          className="space-y-3 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3"
          data-nimi-model-config-external="true"
        >
          <div data-nimi-model-config-external-privacy-notice="true">
            <div className="text-xs font-semibold text-[var(--nimi-text-primary)]">{props.copy.externalNoticeLabel}</div>
            <p className="m-0 mt-1 text-[length:var(--nimi-type-overline-size)] leading-relaxed text-[var(--nimi-text-muted)]">
              {props.copy.externalNoticeDescription}
            </p>
          </div>
          {externalError ? <InlineAlert tone="warning">{externalError}</InlineAlert> : null}
          <InlineAlert tone="info">
            <div className="font-semibold">
              {selectedExecutor
                ? [
                    selectedExecutor.displayName,
                    selectedExecutor.adapterKind ? externalAdapterLabel(selectedExecutor.adapterKind, props.copy) : null,
                    selectedExecutor.locality ? externalLocalityLabel(selectedExecutor.locality, props.copy) : null,
                  ].filter(Boolean).join(' · ')
                : props.copy.externalExecutorSelectionRequired}
            </div>
            {(() => {
              const extProfile = draftChoice.target?.capabilityProfile
                ?? (props.selection?.resource?.oneofKind === 'external'
                  ? (props.selection.capabilityProfile ?? props.selection.resource.external.target.capabilityProfile)
                  : undefined);
              const contextWindow = formatContextWindowTokens(extProfile);
              const detailRows = summarizeCapabilityProfileDetails(extProfile);
              if (!contextWindow && detailRows.length === 0) return null;
              return (
                <div
                  className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-secondary)]"
                  data-nimi-model-config-external-capability-profile="true"
                >
                  {contextWindow ? <span>{`${props.copy.cloudContextWindowLabel}: ${contextWindow}`}</span> : null}
                  {detailRows.map((row) => (
                    <span key={`${row.label}:${row.value}`}>{`${row.label}: ${row.value}`}</span>
                  ))}
                </div>
              );
            })()}
          </InlineAlert>
          {committedExternalBlocked ? (
            <div className="space-y-2" data-nimi-model-config-external-blocked="true">
              <InlineAlert tone="warning">{draftRouteNotice ?? props.copy.externalBlockedLabel}</InlineAlert>
              {committedExternalReasons.length > 0 ? (
                <details className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] p-2 text-xs text-[var(--nimi-text-secondary)]">
                  <summary className={cn('cursor-pointer rounded-sm font-semibold', FOCUS_RING_CLASS_NAME)}>{props.copy.technicalDetailsLabel}</summary>
                  <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[length:var(--nimi-type-overline-size)]">{committedExternalReasons.join('\n')}</pre>
                </details>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {draftProfile?.silentIgnoreFields.length ? (
        <InlineAlert tone="warning" data-nimi-model-config-ignored-fields="true">
          {props.language?.toLowerCase().startsWith('zh')
            ? `当前模型会忽略以下设置，即使保存也不会生效：${draftProfile.silentIgnoreFields.join('、')}`
            : `The selected model ignores these settings even if you save them: ${draftProfile.silentIgnoreFields.join(', ')}.`}
        </InlineAlert>
      ) : null}
      <CapabilityDefaultsEditor
        capabilityContract={props.capabilityContract}
        value={draftDefaults}
        profile={draftProfile}
        onChange={setDraftDefaults}
        route={draftChoice?.route || null}
        effectiveDefaults={null}
        disabled={routeDisabled}
        copy={{
          reasoning: props.copy.reasoning,
          label: props.copy.defaultsLabel,
          hint: props.copy.defaultsPlaceholder,
          unsetLabel: props.copy.defaultsUnsetLabel,
          trueLabel: props.copy.defaultsTrueLabel,
          falseLabel: props.copy.defaultsFalseLabel,
          listPlaceholder: props.copy.defaultsListPlaceholder,
          localEffectivePlaceholder: props.copy.defaultsLocalEffectivePlaceholder,
          cloudEffectivePlaceholder: props.copy.defaultsCloudEffectivePlaceholder,
          externalEffectivePlaceholder: props.copy.defaultsExternalEffectivePlaceholder,
          randomValue: props.copy.defaultsRandomValue,
        }}
      />

      {saveFailure ? (
        <div className="space-y-2">
          <InlineAlert tone="danger">{saveFailure.message}</InlineAlert>
          {conflictCurrent ? (
            <p
              className="m-0 text-xs text-[var(--nimi-text-secondary)]"
              data-nimi-model-config-conflict-current="true"
            >
              {props.copy.conflictCurrentLabel(
                conflictCurrent.revision,
                conflictCurrent.intent?.route.oneofKind === 'local'
                  ? props.copy.localLabel
                  : conflictCurrent.intent?.route.oneofKind === 'cloud'
                    ? `${props.copy.cloudLabel} · ${cloudModelLabel(conflictCurrent.intent) || conflictCurrent.intent.route.cloud.connectorRef}`
                    : conflictCurrent.intent?.route.oneofKind === 'external'
                      ? `${props.copy.externalLabel} · ${conflictCurrent.intent.route.external.targetRef}`
                      : props.copy.notConfiguredLabel,
              )}
            </p>
          ) : null}
          {saveFailure.technicalDetail ? (
            <details className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] p-2 text-xs text-[var(--nimi-text-secondary)]">
              <summary className={cn('cursor-pointer rounded-sm font-semibold', FOCUS_RING_CLASS_NAME)}>{props.copy.technicalDetailsLabel}</summary>
              <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[length:var(--nimi-type-overline-size)]">{saveFailure.technicalDetail}</pre>
            </details>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {showOwnerConfigurationCta ? (
          <Button
            tone="secondary"
            className="mr-auto"
            onClick={props.onOpenOwnerConfiguration}
            data-testid={`model-config-open-owner:${props.capabilityContract}`}
            data-nimi-model-config-owner-handoff="true"
          >
            {ownerConfigurationLabel}
          </Button>
        ) : null}
        {props.currentIntent ? (
          <Button
            tone="secondary"
            disabled={routeDisabled || !props.revision}
            onClick={() => { void clearIntent(); }}
            data-testid={`model-config-clear:${props.capabilityContract}`}
          >
            {saving && mutationKind === 'clear' ? props.copy.clearingLabel : props.copy.clearLabel}
          </Button>
        ) : null}
        <Button
          tone="primary"
          disabled={routeDisabled || incompatibleCall || draftMatchesCommitted || !draftRouteAllowed || !draftChoice || !props.revision
            || (draftChoice.route === 'cloud' && (!selectedConnector || !exactCloudSelection))
            || (draftChoice.route === 'external' && !exactExternalSelection)}
          onClick={() => { void commit(); }}
          data-testid={`model-config-save:${props.capabilityContract}`}
          data-nimi-model-config-saved={draftMatchesCommitted ? 'true' : undefined}
        >
          {saving && mutationKind === 'save'
            ? props.copy.savingLabel
            : draftMatchesCommitted ? props.copy.savedLabel
            : draftChoice?.route === 'cloud'
              ? props.copy.saveCloudLabel
              : draftChoice?.route === 'external'
                ? props.copy.saveExternalLabel
                : props.copy.saveLocalLabel}
        </Button>
      </div>
    </div>
  );
}

function LocalSelectionSummary(props: {
  readonly selection: ModelConfigEffectiveSelectionProjection | null | undefined;
  readonly routeNotice?: string;
  readonly posture?: ModelConfigCapabilityPosture;
  readonly missingFeatures: readonly string[];
  readonly copy: ResolvedCopy;
  readonly hasCommittedLocalIntent: boolean;
  readonly onOpenMachineLoadout?: () => void;
  readonly onOpenOwnerConfiguration?: () => void;
  readonly ownerConfigurationLabel?: string;
}) {
  const selection = props.selection;
  const local = selection?.resource?.oneofKind === 'local' ? selection.resource.local : null;
  let toneClass = 'text-[var(--nimi-text-muted)]';
  let message = !props.hasCommittedLocalIntent && selection == null
    ? props.copy.localChoiceDescription
    : props.copy.localUnavailableLabel;
  let secondaryMismatchMessage = '';
  if (selection?.state === 'missing') {
    toneClass = 'text-[var(--nimi-status-warning)]';
    message = props.copy.localMissingLabel;
  } else if (props.posture === 'local-feature-mismatch' && props.missingFeatures.length > 0) {
    toneClass = 'text-[var(--nimi-status-warning)]';
    message = props.copy.localMismatchLabel(props.missingFeatures.join(', '));
  } else if (selection?.state === 'blocked') {
    toneClass = 'text-[var(--nimi-status-warning)]';
    message = props.routeNotice ?? props.copy.localBrokenLabel;
    if (props.missingFeatures.length > 0) {
      secondaryMismatchMessage = props.copy.localMismatchLabel(props.missingFeatures.join(', '));
    }
  } else if (selection?.state === 'ready' && props.missingFeatures.length > 0) {
    toneClass = 'text-[var(--nimi-status-warning)]';
    message = props.copy.localMismatchLabel(props.missingFeatures.join(', '));
  } else if (selection?.state === 'ready' && local) {
    toneClass = 'text-[var(--nimi-status-success)]';
    message = `${props.copy.localSelectedLabel}: ${local.label || local.loadoutRef || ''}`;
  }
  const localProfile = selection?.capabilityProfile ?? local?.capabilityProfile;
  const localContextWindow = formatContextWindowTokens(localProfile);
  const localDetailRows = summarizeCapabilityProfileDetails(localProfile);
  return (
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="min-w-0">
        <p className={cn('m-0 text-[length:var(--nimi-type-overline-size)] leading-relaxed', toneClass)}>{message}</p>
        {localContextWindow || localDetailRows.length > 0 ? (
          <div
            className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-secondary)]"
            data-nimi-model-config-local-capability-profile="true"
          >
            {localContextWindow ? <span>{`${props.copy.cloudContextWindowLabel}: ${localContextWindow}`}</span> : null}
            {localDetailRows.map((row) => (
              <span key={`${row.label}:${row.value}`}>{`${row.label}: ${row.value}`}</span>
            ))}
          </div>
        ) : null}
        {secondaryMismatchMessage ? (
          <p className="m-0 mt-1 text-[length:var(--nimi-type-overline-size)] leading-relaxed text-[var(--nimi-status-warning)]">
            {secondaryMismatchMessage}
          </p>
        ) : null}
        {selection?.state === 'blocked' && selection.reasons.length > 0 ? <details className="text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-muted)]"><summary className={cn('cursor-pointer rounded-sm', FOCUS_RING_CLASS_NAME)}>{props.copy.technicalDetailsLabel}</summary><code>{selection.reasons.join(', ')}</code></details> : null}
      </div>
      {props.onOpenMachineLoadout && !props.routeNotice ? (
        <button type="button" onClick={props.onOpenMachineLoadout} className={cn('shrink-0 text-[length:var(--nimi-type-overline-size)] font-medium text-[var(--nimi-action-primary-bg)] hover:underline', FOCUS_RING_CLASS_NAME)}>
          {props.copy.openMachineLabel}
        </button>
      ) : props.onOpenOwnerConfiguration && selection?.state !== 'ready' ? (
        <button
          type="button"
          onClick={props.onOpenOwnerConfiguration}
          data-nimi-model-config-owner-handoff="true"
          className={cn('shrink-0 text-[length:var(--nimi-type-overline-size)] font-medium text-[var(--nimi-action-primary-bg)] hover:underline', FOCUS_RING_CLASS_NAME)}
        >
          {props.ownerConfigurationLabel || props.copy.openMachineLabel}
        </button>
      ) : null}
    </div>
  );
}
