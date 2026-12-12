import type { NimiAIConfigEffectiveSelection, NimiPortableAppAIConfigIntent } from './capability-configuration.js';
import type { NimiJsonObject } from '../contracts/index.js';
import type { NimiRuntimeAIReasoningEffort } from './reasoning.js';
import { type NimiCapabilityProfile, projectPlainCloudModelTarget } from './capability-profile.js';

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

function exactCloudTargetText(value: unknown): string {
  return typeof value === 'string' && value.trim() === value && value.length > 0 ? value : '';
}

export function modelConfigHasExactCloudTarget(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
): boolean {
  if (intent?.route.oneofKind !== 'cloud') return false;
  return Boolean(exactCloudTargetText(intent.route.cloud.connectorRef))
    && Boolean(intent.route.cloud.target)
    && modelConfigJsonHasExactCloudTarget(
      intent.route.cloud.target as unknown as Record<string, unknown>,
    );
}

export function modelConfigJsonHasExactCloudTarget(
  fields: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return false;
  try {
    projectPlainCloudModelTarget(fields);
    return true;
  } catch {
    return false;
  }
}

export function modelConfigHasExactExternalTarget(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
): boolean {
  if (intent?.route.oneofKind !== 'external') return false;
  return Boolean(exactCloudTargetText(intent.route.external.executorRef))
    && Boolean(exactCloudTargetText(intent.route.external.targetRef));
}

const LOCAL_CAPABILITY_MISMATCH_REASON = 'AI_LOCAL_CAPABILITY_MISMATCH';

export function modelConfigMissingRequiredFeatures(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
  selection: NimiAIConfigEffectiveSelection | null | undefined,
): readonly string[] {
  const local = selection?.resource?.oneofKind === 'local' ? selection.resource.local : null;
  if (!intent || intent.route.oneofKind !== 'local' || !local) return [];
  const eligible = selection?.state === 'ready'
    || (selection?.state === 'blocked' && selection.reasons.includes(LOCAL_CAPABILITY_MISMATCH_REASON));
  if (!eligible) return [];
  const supported = new Set(local.configuredFeatures);
  return intent.requiredFeatures.filter((feature) => !supported.has(feature));
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-model-config-001
export function modelConfigCapabilityPosture(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
  selection: NimiAIConfigEffectiveSelection | null | undefined,
): ModelConfigCapabilityPosture {
  if (!intent || !intent.route.oneofKind) return 'not-configured';
  if (intent.route.oneofKind === 'cloud') {
    if (!modelConfigHasExactCloudTarget(intent)) return 'not-configured';
    if (selection === undefined) return 'cloud-configured';
    if (selection === null || selection.state === 'unavailable') return 'cloud-configuration-unavailable';
    if (selection.state === 'missing') return 'cloud-selection-missing';
    if (selection.state === 'blocked') return 'cloud-configuration-blocked';
    return selection.resource?.oneofKind === 'cloud'
      ? 'cloud-configured'
      : 'cloud-configuration-unavailable';
  }
  if (intent.route.oneofKind === 'external') {
    if (!modelConfigHasExactExternalTarget(intent)) return 'not-configured';
    if (selection === undefined) return 'external-configured';
    if (selection === null || selection.state === 'unavailable') return 'external-configuration-unavailable';
    if (selection.state === 'missing') return 'external-selection-missing';
    if (selection.state === 'blocked') return 'external-configuration-blocked';
    return selection.resource?.oneofKind === 'external'
      ? 'external-configured'
      : 'external-configuration-unavailable';
  }
  // Protected Apps can configure the shared LocalAgent intent without receiving
  // the separate machine-owner Loadout projection. Only observed absence is a
  // missing selection; an unobserved selection does not invalidate AIConfig.
  if (selection === undefined) return 'local-configured';
  if (selection === null || selection.state === 'unavailable') return 'local-configuration-unavailable';
  if (selection.state === 'missing') return 'local-selection-missing';
  if (selection.state === 'blocked') {
    const missing = modelConfigMissingRequiredFeatures(intent, selection);
    if (
      missing.length > 0
      && selection.reasons.length > 0
      && selection.reasons.every((reason) => reason === LOCAL_CAPABILITY_MISMATCH_REASON)
    ) {
      return 'local-feature-mismatch';
    }
    return 'local-configuration-blocked';
  }
  if (selection.resource?.oneofKind !== 'local') return 'local-configuration-unavailable';
  return modelConfigMissingRequiredFeatures(intent, selection).length > 0
    ? 'local-feature-mismatch'
    : 'local-configured';
}

export function modelConfigCapabilityFallbackLabel(capabilityContract: string): string {
  return capabilityContract
    .split(/[._-]/gu)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ');
}

export type ModelConfigReasoningLevel = 'default' | 'disabled' | NimiRuntimeAIReasoningEffort;

export type ModelConfigReasoningSelection = {
  readonly selected: ModelConfigReasoningLevel;
  readonly incompatible: boolean;
  readonly options: readonly {
    readonly level: ModelConfigReasoningLevel;
    readonly defaults: NimiJsonObject;
  }[];
};

/** Both slot editors consume the same adapter projection. The saved choice
 * survives changes to the selected model, including switches outside the App. */
export function modelConfigReasoningSelection(
  profile: NimiCapabilityProfile | null | undefined,
  defaults: NimiJsonObject = {},
): ModelConfigReasoningSelection | undefined {
  const support = profile?.detail?.oneofKind === 'text' ? profile.detail.text.reasoning : undefined;
  const { reasoning, ...rest } = defaults;
  const saved = reasoning as { activation: string; effort?: string } | undefined;
  const selected: ModelConfigReasoningLevel = !saved ? 'default'
    : saved.activation === 'disabled' ? 'disabled'
    : !saved.effort || saved.effort === 'model_default' ? 'model-default'
    : saved.effort as NimiRuntimeAIReasoningEffort;
  const options: ModelConfigReasoningSelection['options'][number][] = [{ level: 'default', defaults: rest }];
  if (support?.supportsDisabled && (saved || support.supportsRequired || support.supportsAdaptive)) {
    options.push({ level: 'disabled', defaults: { ...rest, reasoning: { activation: 'disabled' } } });
  }
  if (support && (support.supportsRequired || support.supportsAdaptive)) {
    const activation = support.supportsRequired ? 'required' : 'adaptive';
    for (const level of support.efforts) {
      options.push({
        level,
        defaults: { ...rest, reasoning: { activation, effort: level === 'model-default' ? 'model_default' : level } },
      });
    }
  }
  if (!saved && options.length === 1) return undefined;
  const incompatible = profile?.detail?.oneofKind === 'text' && (
    !options.some((option) => option.level === selected)
    || (saved?.activation === 'required' && !support?.supportsRequired)
    || (saved?.activation === 'adaptive' && !support?.supportsAdaptive)
  );
  return { selected, incompatible, options };
}
