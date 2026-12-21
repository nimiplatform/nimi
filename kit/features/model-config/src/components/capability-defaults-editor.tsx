import { useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { modelConfigReasoningSelection, type NimiCapabilityProfile, type NimiJsonObject } from '@nimiplatform/kit/core/sdk-contract';
import type { ModelConfigCopy } from '../types.js';
import { SelectField, TextareaField, TextField } from '@nimiplatform/kit/ui';
import { FOCUS_RING_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import {
  capabilityDefaultFields,
  type CapabilityDefaultField,
} from '../capability-defaults.js';

export type CapabilityDefaultsEditorCopy = {
  readonly reasoning: NonNullable<ModelConfigCopy['reasoning']>;
  readonly label: string;
  readonly hint: string;
  readonly unsetLabel: string;
  readonly trueLabel: string;
  readonly falseLabel: string;
  readonly listPlaceholder: string;
  readonly localEffectivePlaceholder: (value: string) => string;
  readonly cloudEffectivePlaceholder: string;
  readonly externalEffectivePlaceholder?: string;
  readonly randomValue: string;
};

export type CapabilityDefaultsEditorProps = {
  readonly capabilityContract: string;
  readonly profile?: NimiCapabilityProfile;
  readonly value: NimiJsonObject;
  readonly onChange: (value: NimiJsonObject) => void;
  readonly copy: CapabilityDefaultsEditorCopy;
  readonly route: 'local' | 'cloud' | 'external' | null;
  readonly effectiveDefaults?: Readonly<Record<string, string>> | null;
  readonly disabled?: boolean;
};

function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function setPath(
  source: Readonly<Record<string, unknown>>,
  path: readonly string[],
  value: unknown,
): NimiJsonObject {
  const [head, ...tail] = path;
  if (!head) return source as NimiJsonObject;
  const next: Record<string, unknown> = { ...source };
  if (tail.length === 0) {
    if (value === undefined) delete next[head];
    else next[head] = value;
    return next as NimiJsonObject;
  }
  const nested = setPath(asRecord(source[head]), tail, value);
  if (Object.keys(nested).length === 0) delete next[head];
  else next[head] = nested;
  return next as NimiJsonObject;
}

function displayValue(source: Readonly<Record<string, unknown>>, field: CapabilityDefaultField): unknown {
  return source[field.key];
}

// Complete base-10 literal only; intermediate typing states such as "-", "0.",
// or "1e" intentionally fail so they stay draft-only until committed or blurred.
const COMPLETE_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseNumericDraft(kind: 'number' | 'integer', raw: string): number | undefined | null {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!COMPLETE_NUMBER_PATTERN.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  if (kind === 'integer' && !Number.isInteger(parsed)) return null;
  return parsed;
}

function NumericDefaultField(props: {
  readonly controlId: string;
  readonly parameterPath: string;
  readonly kind: 'number' | 'integer';
  readonly value: unknown;
  readonly placeholder: string;
  readonly disabled?: boolean;
  readonly onCommit: (next: number | undefined) => void;
}) {
  // draft === null mirrors the committed prop value; a string means the user is editing.
  const [draft, setDraft] = useState<string | null>(null);
  const committed = typeof props.value === 'number' ? String(props.value) : '';
  return (
    <TextField
      id={props.controlId}
      aria-label={props.parameterPath}
      type="number"
      step={props.kind === 'integer' ? 1 : 'any'}
      value={draft ?? committed}
      placeholder={props.placeholder}
      disabled={props.disabled}
      onChange={(event) => {
        const raw = event.currentTarget.value;
        setDraft(raw);
        const next = parseNumericDraft(props.kind, raw);
        if (next !== null) props.onCommit(next);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

function DefaultFieldControl(props: {
  readonly field: CapabilityDefaultField;
  readonly profile?: NimiCapabilityProfile;
  readonly source: Readonly<Record<string, unknown>>;
  readonly path: readonly string[];
  readonly rootValue: NimiJsonObject;
  readonly onChange: (value: NimiJsonObject) => void;
  readonly copy: CapabilityDefaultsEditorCopy;
  readonly route: 'local' | 'cloud' | 'external' | null;
  readonly effectiveDefaults?: Readonly<Record<string, string>> | null;
  readonly disabled?: boolean;
}) {
  const controlId = useId();
  const path = [...props.path, props.field.key];
  const parameterPath = path.join('.');
  const value = displayValue(props.source, props.field);
  const update = (next: unknown) => props.onChange(setPath(props.rootValue, path, next));
  const effectiveValue = props.effectiveDefaults?.[parameterPath];
  // An unset cloud output limit can still be supplied by the calling task.
  const unsetPlaceholder = props.route === 'cloud'
    ? (parameterPath === 'maxTokens' ? props.copy.unsetLabel : props.copy.cloudEffectivePlaceholder)
    : props.route === 'external'
      ? (props.copy.externalEffectivePlaceholder ?? props.copy.unsetLabel)
      : props.route === 'local' && effectiveValue
        ? props.copy.localEffectivePlaceholder(
            effectiveValue === 'random' ? props.copy.randomValue : effectiveValue,
          )
        : props.copy.unsetLabel;

  if (props.field.kind === 'object') {
    const nested = asRecord(value);
    return (
      <fieldset
        className="col-span-full grid min-w-0 grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3 rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] p-3"
        data-nimi-default-parameter-group={parameterPath}
      >
        <legend className="px-1 font-mono text-[length:var(--nimi-type-overline-size)] font-semibold text-[var(--nimi-text-secondary)]">
          {props.field.key}
        </legend>
        {(props.field.fields || []).map((field) => (
          <DefaultFieldControl
            key={field.key}
            field={field}
            source={nested}
            path={path}
            rootValue={props.rootValue}
            onChange={props.onChange}
            copy={props.copy}
            route={props.route}
            effectiveDefaults={props.effectiveDefaults}
            disabled={props.disabled}
          />
        ))}
      </fieldset>
    );
  }

  let control;
  if (parameterPath === 'background' || parameterPath === 'output_format') {
    const image = props.profile?.detail?.image;
    const background = parameterPath === 'background';
    const choices: readonly string[] = (background ? image?.supportedBackgrounds : image?.supportedOutputFormats) ?? [];
    const saved = typeof value === 'string' ? value : undefined;
    if (!saved && !choices.length) return null;
    const transparentOutput = (format: unknown) => !format || format === 'png' || format === 'webp';
    control = (
      <SelectField
        id={controlId}
        aria-label={parameterPath}
        contentLayer="dialog"
        value={saved ?? 'unset'}
        disabled={props.disabled}
        options={[
          { value: 'unset', label: unsetPlaceholder },
          ...(saved && !choices.includes(saved) ? [{ value: saved, label: saved, disabled: true }] : []),
          ...choices.map((choice) => ({
            value: choice, label: choice,
            disabled: background
              ? choice === 'transparent' && !transparentOutput(props.source.output_format)
              : !transparentOutput(choice) && props.source.background === 'transparent',
          })),
        ]}
        onValueChange={(next) => update(next === 'unset' ? undefined : next)}
      />
    );
  } else if (props.field.kind === 'boolean') {
    control = (
      <SelectField
        id={controlId}
        aria-label={parameterPath}
        value={typeof value === 'boolean' ? String(value) : 'unset'}
        disabled={props.disabled}
        options={[
          { value: 'unset', label: unsetPlaceholder },
          { value: 'true', label: props.copy.trueLabel },
          { value: 'false', label: props.copy.falseLabel },
        ]}
        onValueChange={(next) => update(next === 'unset' ? undefined : next === 'true')}
      />
    );
  } else if (props.field.kind === 'string-list') {
    control = (
      <TextareaField
        id={controlId}
        aria-label={parameterPath}
        value={Array.isArray(value) ? value.join('\n') : ''}
        placeholder={props.route === null || (props.route === 'local' && !effectiveValue)
          ? props.copy.listPlaceholder
          : unsetPlaceholder}
        disabled={props.disabled}
        rows={3}
        onChange={(event) => {
          const entries = event.currentTarget.value
            .split('\n')
            .map((entry) => entry.trim())
            .filter(Boolean);
          update(entries.length > 0 ? entries : undefined);
        }}
      />
    );
  } else if (props.field.kind === 'number' || props.field.kind === 'integer') {
    control = (
      <NumericDefaultField
        controlId={controlId}
        parameterPath={parameterPath}
        kind={props.field.kind}
        value={value}
        placeholder={unsetPlaceholder}
        disabled={props.disabled}
        onCommit={update}
      />
    );
  } else {
    control = (
      <TextField
        id={controlId}
        aria-label={parameterPath}
        type="text"
        value={typeof value === 'string' ? value : ''}
        placeholder={unsetPlaceholder}
        disabled={props.disabled}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          update(raw.trim() ? raw : undefined);
        }}
      />
    );
  }

  return (
    <div
      className="grid min-w-0 gap-1.5 text-xs text-[var(--nimi-text-primary)]"
      data-nimi-default-parameter={parameterPath}
    >
      <label htmlFor={controlId} className="font-mono text-[length:var(--nimi-type-overline-size)] font-semibold text-[var(--nimi-text-secondary)]">
        {props.field.key}
      </label>
      {control}
    </div>
  );
}

function ReasoningField(props: CapabilityDefaultsEditorProps) {
  const id = useId();
  const selection = modelConfigReasoningSelection(props.profile, props.value);
  if (!selection) return null;
  const copy = props.copy.reasoning;
  const retained = selection.incompatible || !selection.options.some((item) => item.level === selection.selected);
  return (
    <div className="grid min-w-0 gap-1.5 text-xs text-[var(--nimi-text-primary)]" data-nimi-default-parameter="reasoning">
      <label htmlFor={id} className="font-semibold">{copy.title}</label>
      <SelectField
        id={id}
        aria-label={copy.title}
        contentLayer="dialog"
        aria-describedby={id + '-note'}
        value={retained ? 'saved' : selection.selected}
        disabled={props.disabled}
        options={[
          ...(retained ? [{ value: 'saved', label: copy.levels[selection.selected], disabled: true }] : []),
          ...selection.options.map(({ level }) => ({ value: level, label: copy.levels[level] })),
        ]}
        onValueChange={(level) => {
          const option = selection.options.find((item) => item.level === level);
          if (option) props.onChange(option.defaults);
        }}
      />
      <span id={id + '-note'} role={selection.incompatible ? 'status' : undefined} className="text-[var(--nimi-text-secondary)]">
        {selection.incompatible ? copy.unavailable : copy.hint}
      </span>
    </div>
  );
}

export function CapabilityDefaultsEditor(props: CapabilityDefaultsEditorProps) {
  const fields = capabilityDefaultFields(props.capabilityContract);
  if (!fields) return null;
  const source = asRecord(props.value);

  return (
    <>
      {props.capabilityContract === 'text.generate' && props.route ? <ReasoningField {...props} /> : null}
      <details
        className="group overflow-hidden rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] transition-colors duration-[var(--nimi-motion-fast)]"
        data-nimi-model-config-defaults={props.capabilityContract}
      >
        <summary className={`cursor-pointer select-none list-none px-3 py-2.5 text-xs font-semibold text-[var(--nimi-text-primary)] transition-colors duration-[var(--nimi-motion-fast)] hover:bg-[var(--nimi-action-ghost-hover)] [&::-webkit-details-marker]:hidden ${FOCUS_RING_CLASS_NAME}`}>
          <span className="flex items-center justify-between gap-3">
            <span>{props.copy.label}</span>
            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-[var(--nimi-text-muted)] transition-transform duration-[var(--nimi-motion-fast)] group-open:rotate-90" />
          </span>
        </summary>
        <div className="space-y-3 border-t border-[var(--nimi-border-subtle)] p-3">
          <p className="m-0 text-[length:var(--nimi-type-overline-size)] leading-relaxed text-[var(--nimi-text-muted)]">{props.copy.hint}</p>
          <div className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
          {/* The App's voice picker owns preset selection and explicit clearing. */}
          {fields.filter((field) => field.key !== 'reasoning' && field.key !== 'voiceId').map((field) => (
              <DefaultFieldControl
                key={field.key}
                field={field}
                profile={props.profile}
                source={source}
                path={[]}
                rootValue={props.value}
                onChange={props.onChange}
                copy={props.copy}
                route={props.route}
                effectiveDefaults={props.effectiveDefaults}
                disabled={props.disabled}
              />
            ))}
          </div>
        </div>
      </details>
    </>
  );
}
