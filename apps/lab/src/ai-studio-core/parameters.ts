import type { NimiAIConfigEffectiveSelection } from '@nimiplatform/sdk/ai';
import type { StudioRunHistoryResultSnapshot } from './history.js';

export type StudioRunTargetSource = 'local' | 'cloud' | 'external' | 'unknown';

export type StudioParameterRouteState =
  | { readonly kind: 'supported' }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'fixed'; readonly value: string | number };

export type StudioParameterPresentation = {
  readonly field: string;
  readonly state: 'enabled' | 'disabled' | 'fixed';
  readonly fixedValue?: string | number;
  readonly unavailableBecause?: 'route' | 'local-app-surface';
};

export type StudioParameterValue = Readonly<Record<string, unknown>>;
export type StudioParameterState = Readonly<Record<string, StudioParameterValue>>;
export type StudioParameterRouteMatrix = Readonly<Record<
  string,
  Readonly<Record<'local' | 'cloud', StudioParameterRouteState>>
>>;

// For a capability whose whole request input lives in its parameters: the
// exact text recorded as a run's input (history bounds and marks it like any
// prompt), and the parameter fields rebuilt from such a record, or null when
// the record cannot be restored. Fields the record does not carry keep their
// current value.
export type StudioRecordedParameterInput = {
  readonly encode: (parameters: StudioParameterValue) => string;
  readonly decode: (recorded: string) => StudioParameterValue | null;
};

export type StudioParameterContract = {
  readonly initial: () => StudioParameterValue;
  readonly summarize: (parameters: StudioParameterValue) => Readonly<Record<string, unknown>>;
  readonly hasAlternativeInput: (parameters: StudioParameterValue) => boolean;
  readonly requiredInputIssue?: (parameters: StudioParameterValue, selection?: NimiAIConfigEffectiveSelection, prompt?: string) => string | undefined;
  readonly presentation: (source: StudioRunTargetSource) => readonly StudioParameterPresentation[];
  readonly project: (source: StudioRunTargetSource, parameters: StudioParameterValue) => StudioParameterValue;
  readonly recordedInput?: StudioRecordedParameterInput;
  // Undefined means the saved request context is missing; {} means it was
  // explicitly saved empty. Rebuild only a complete request from saved facts,
  // without borrowing omitted controls or input from the live draft.
  readonly restoreRecordedParameters?: (snapshot: Readonly<Record<string, unknown>> | undefined, result?: StudioRunHistoryResultSnapshot, recordedPrompt?: string) => StudioParameterValue | null;
};

export type TypedStudioParameterContract<TParameters extends object> = {
  readonly initial: () => TParameters;
  readonly summarize?: (parameters: TParameters) => Readonly<Record<string, unknown>>;
  readonly hasAlternativeInput?: (parameters: TParameters) => boolean;
  readonly requiredInputIssue?: (parameters: TParameters, selection?: NimiAIConfigEffectiveSelection, prompt?: string) => string | undefined;
  readonly routeMatrix: StudioParameterRouteMatrix;
  readonly recordedInput?: {
    readonly encode: (parameters: TParameters) => string;
    readonly decode: (recorded: string) => Partial<TParameters> | null;
  };
  readonly restoreRecordedParameters?: (snapshot: Readonly<Record<string, unknown>> | undefined, result?: StudioRunHistoryResultSnapshot, recordedPrompt?: string) => TParameters | null;
};

export const SUPPORTED_STUDIO_PARAMETER = Object.freeze({ kind: 'supported' } as const);
export const UNSUPPORTED_STUDIO_PARAMETER = Object.freeze({ kind: 'unsupported' } as const);
export const LOCAL_AND_CLOUD_STUDIO_PARAMETER = Object.freeze({
  local: SUPPORTED_STUDIO_PARAMETER,
  cloud: SUPPORTED_STUDIO_PARAMETER,
});
export const LOCAL_ONLY_STUDIO_PARAMETER = Object.freeze({
  local: SUPPORTED_STUDIO_PARAMETER,
  cloud: UNSUPPORTED_STUDIO_PARAMETER,
});
export const CLOUD_ONLY_STUDIO_PARAMETER = Object.freeze({
  local: UNSUPPORTED_STUDIO_PARAMETER,
  cloud: SUPPORTED_STUDIO_PARAMETER,
});

export function defineStudioParameters<TParameters extends object>(
  typed: TypedStudioParameterContract<TParameters>,
): StudioParameterContract {
  const initial = () => typed.initial() as StudioParameterValue;
  const summarize = (parameters: StudioParameterValue) => (
    typed.summarize?.(parameters as TParameters) ?? { ...parameters }
  );
  const hasAlternativeInput = (parameters: StudioParameterValue) => (
    typed.hasAlternativeInput?.(parameters as TParameters) ?? false
  );
  const presentation = (source: StudioRunTargetSource) => (
    studioParameterPresentation(typed.routeMatrix, source)
  );
  const project = (source: StudioRunTargetSource, parameters: StudioParameterValue) => (
    projectStudioParameters(typed.routeMatrix, source, parameters)
  );
  const recorded = typed.recordedInput;
  const requiredInputIssue = typed.requiredInputIssue;
  const recordedInput: StudioRecordedParameterInput | undefined = recorded
    ? Object.freeze({
        encode: (parameters: StudioParameterValue) => recorded.encode(parameters as TParameters),
        decode: (value: string) => recorded.decode(value) as StudioParameterValue | null,
      })
    : undefined;
  return Object.freeze({
    initial, summarize, hasAlternativeInput, presentation, project,
    ...(requiredInputIssue ? { requiredInputIssue: (parameters: StudioParameterValue, selection?: NimiAIConfigEffectiveSelection, prompt?: string) => requiredInputIssue(parameters as TParameters, selection, prompt) } : {}),
    ...(recordedInput ? { recordedInput } : {}),
    ...(typed.restoreRecordedParameters ? { restoreRecordedParameters: (snapshot: Readonly<Record<string, unknown>> | undefined, result?: StudioRunHistoryResultSnapshot, recordedPrompt?: string) => typed.restoreRecordedParameters!(snapshot, result, recordedPrompt) as StudioParameterValue | null } : {}),
  });
}

export const EMPTY_STUDIO_PARAMETERS = defineStudioParameters({
  initial: () => ({}),
  routeMatrix: {},
});

function studioParameterPresentation(
  matrix: StudioParameterRouteMatrix,
  source: StudioRunTargetSource,
): readonly StudioParameterPresentation[] {
  return Object.entries(matrix).map(([field, routes]) => {
    if (source !== 'local' && source !== 'cloud') return { field, state: 'enabled' };
    const routeState = routes[source];
    if (routeState.kind === 'fixed') return { field, state: 'fixed', fixedValue: routeState.value };
    if (routeState.kind === 'supported') return { field, state: 'enabled' };
    const otherRoute = source === 'local' ? routes.cloud : routes.local;
    return {
      field,
      state: 'disabled',
      unavailableBecause: otherRoute.kind === 'unsupported' ? 'local-app-surface' : 'route',
    };
  });
}

function projectStudioParameters(
  matrix: StudioParameterRouteMatrix,
  source: StudioRunTargetSource,
  parameters: StudioParameterValue,
): StudioParameterValue {
  const presentation = new Map(
    studioParameterPresentation(matrix, source).map((item) => [item.field, item]),
  );
  const projected: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(parameters)) {
    if (presentation.get(field)?.state !== 'disabled') projected[field] = value;
  }
  for (const item of presentation.values()) {
    if (item.state === 'fixed') projected[item.field] = item.fixedValue;
  }
  return projected;
}
