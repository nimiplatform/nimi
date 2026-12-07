import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox, InlineAlert, OverlayShell, StatusBadge, TextareaField, TextField } from '@nimiplatform/kit/ui';
import type { ExternalTarget, SaveExternalTargetRequest } from '@nimiplatform/sdk/runtime/wire-types';
import { FileUp, Sparkles } from 'lucide-react';
import { Button, RuntimeSelect } from './runtime-config-primitives';
import {
  buildSaveExternalTargetRequest,
  comfyDefaultOutputForCapability,
  comfyInputFieldsForCapability,
  comfyOutputSlotForCapability,
  computeSupportedFeaturesForComfyDraft,
  createDraftFromExternalTarget,
  createEmptyComfyTargetFormDraft,
  EXTERNAL_COMFY_CAPABILITY_CONTRACTS,
  EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE,
  EXTERNAL_COMFY_FEATURE_INPUT_IMAGE,
  EXTERNAL_COMFY_INPUT_FIELDS,
  formatComfyNodeOptionLabel,
  listBindableInputsForNode,
  normalizeComfyCapabilityContract,
  parseComfyWorkflowApiJson,
  suggestComfyBindings,
  type ComfyTargetFormDraft,
  type ComfyWorkflowParseErrorCode,
  type ComfyWorkflowValidationError,
  type ExternalComfyLogicalInputField,
} from './runtime-config-external-comfy-workflow';

export function ExternalComfyTargetDialog(props: {
  readonly open: boolean;
  readonly executorId: string;
  readonly existing: ExternalTarget | null;
  readonly saving: boolean;
  readonly submitError: string;
  readonly onClose: () => void;
  readonly onSubmit: (request: SaveExternalTargetRequest) => Promise<void>;
}) {
  const { t } = useTranslation();
  const mode = props.existing ? 'edit' : 'create';
  const [draft, setDraft] = useState<ComfyTargetFormDraft>(() => (
    props.existing ? createDraftFromExternalTarget(props.existing) : createEmptyComfyTargetFormDraft()
  ));
  const [draggingFile, setDraggingFile] = useState(false);
  const [fileReadError, setFileReadError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const displayNameId = useId();
  const capabilityId = useId();
  const workflowJsonId = useId();
  const outputNodeId = useId();
  const outputKeyId = useId();
  const outputMimeId = useId();

  useEffect(() => {
    if (!props.open) return;
    setDraft(props.existing ? createDraftFromExternalTarget(props.existing) : createEmptyComfyTargetFormDraft());
    setDraggingFile(false);
    setFileReadError('');
    setSubmitted(false);
  }, [props.open, props.existing]);

  const parsedResult = useMemo(
    () => parseComfyWorkflowApiJson(draft.apiPromptJson),
    [draft.apiPromptJson],
  );
  const workflow = parsedResult.ok ? parsedResult.workflow : null;

  const supportedFeatures = useMemo(
    () => computeSupportedFeaturesForComfyDraft(draft, props.existing?.supportedFeatures ?? []),
    [draft, props.existing?.supportedFeatures],
  );

  const buildResult = useMemo(
    () => buildSaveExternalTargetRequest({
      executorId: props.executorId,
      draft,
      preservedFeatures: props.existing?.supportedFeatures ?? [],
    }),
    [draft, props.executorId, props.existing?.supportedFeatures],
  );

  const nodeOptions = useMemo(
    () => (workflow?.nodes ?? []).map((node) => ({
      value: node.nodeId,
      label: formatComfyNodeOptionLabel(node),
    })),
    [workflow],
  );

  const capabilityOptions = useMemo(
    () => EXTERNAL_COMFY_CAPABILITY_CONTRACTS.map((contract) => ({
      value: contract,
      label: contract,
    })),
    [],
  );

  const activeInputFields = useMemo(
    () => comfyInputFieldsForCapability(draft.capabilityContract),
    [draft.capabilityContract],
  );
  const activeCapability = normalizeComfyCapabilityContract(draft.capabilityContract);
  const activeOutputSlot = comfyOutputSlotForCapability(activeCapability);

  const handleCapabilityChange = (nextRawCapability: string) => {
    const nextCapability = normalizeComfyCapabilityContract(nextRawCapability);
    setDraft((prev) => {
      const prevDefaults = comfyDefaultOutputForCapability(prev.capabilityContract);
      const nextDefaults = comfyDefaultOutputForCapability(nextCapability);
      const nextOutputKey = !prev.outputBinding.outputKey.trim()
        || prev.outputBinding.outputKey === prevDefaults.outputKey
        ? nextDefaults.outputKey
        : prev.outputBinding.outputKey;
      const nextExpectedMime = !prev.outputBinding.expectedMimeType.trim()
        || prev.outputBinding.expectedMimeType === prevDefaults.expectedMimeType
        ? nextDefaults.expectedMimeType
        : prev.outputBinding.expectedMimeType;

      if (workflow) {
        const suggested = suggestComfyBindings(workflow, nextCapability);
        return {
          ...prev,
          capabilityContract: nextCapability,
          inputBindings: {
            ...prev.inputBindings,
            frames: prev.inputBindings.frames.nodeId ? prev.inputBindings.frames : suggested.inputBindings.frames,
            fps: prev.inputBindings.fps.nodeId ? prev.inputBindings.fps : suggested.inputBindings.fps,
            duration_sec: prev.inputBindings.duration_sec.nodeId ? prev.inputBindings.duration_sec : suggested.inputBindings.duration_sec,
          },
          outputBinding: prev.outputBinding.nodeId
            ? {
                ...prev.outputBinding,
                outputKey: nextOutputKey,
                expectedMimeType: nextExpectedMime,
              }
            : suggested.outputBinding,
        };
      }

      return {
        ...prev,
        capabilityContract: nextCapability,
        outputBinding: {
          ...prev.outputBinding,
          outputKey: nextOutputKey,
          expectedMimeType: nextExpectedMime,
        },
      };
    });
  };

  const applyImportedJson = (rawJson: string, filename?: string) => {
    setFileReadError('');
    const parsed = parseComfyWorkflowApiJson(rawJson);
    setDraft((prev) => {
      const fallbackName = filename
        ? filename.replace(/\.json$/i, '').replace(/[_-]+/g, ' ').trim()
        : '';
      const nextDisplayName = prev.displayName.trim() ? prev.displayName : fallbackName;
      if (!parsed.ok) {
        return {
          ...prev,
          displayName: nextDisplayName,
          apiPromptJson: rawJson,
        };
      }
      // On first import or file upload before the user has customized bindings, pre-fill smart suggestions.
      const shouldSuggest = Boolean(filename) || (!prev.inputBindings.prompt.nodeId && !prev.outputBinding.nodeId);
      if (!shouldSuggest) {
        return {
          ...prev,
          displayName: nextDisplayName,
          apiPromptJson: rawJson,
        };
      }
      const suggested = suggestComfyBindings(
        parsed.workflow,
        mode === 'edit' ? prev.capabilityContract : undefined,
      );
      return {
        ...prev,
        displayName: nextDisplayName,
        capabilityContract: mode === 'edit' ? prev.capabilityContract : suggested.capabilityContract,
        apiPromptJson: rawJson,
        inputBindings: suggested.inputBindings,
        preservedInputBindings: [],
        outputBinding: suggested.outputBinding,
      };
    });
  };

  const readWorkflowFile = async (file: File | null | undefined) => {
    if (!file) return;
    try {
      const content = await file.text();
      applyImportedJson(content, file.name);
    } catch {
      setFileReadError(t('runtimeConfig.externalExecutors.comfy.fileReadFailed'));
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    void readWorkflowFile(file);
    event.target.value = '';
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDraggingFile(false);
    const file = event.dataTransfer.files?.[0];
    void readWorkflowFile(file);
  };

  const handleAutoDetectBindings = () => {
    if (!workflow) return;
    const suggested = suggestComfyBindings(
      workflow,
      mode === 'edit' ? draft.capabilityContract : undefined,
    );
    setDraft((prev) => ({
      ...prev,
      capabilityContract: mode === 'edit' ? prev.capabilityContract : suggested.capabilityContract,
      inputBindings: suggested.inputBindings,
      preservedInputBindings: [],
      outputBinding: suggested.outputBinding,
    }));
  };

  const updateInputBinding = (
    field: ExternalComfyLogicalInputField,
    updater: (current: ComfyTargetFormDraft['inputBindings'][ExternalComfyLogicalInputField]) => ComfyTargetFormDraft['inputBindings'][ExternalComfyLogicalInputField],
  ) => {
    setDraft((prev) => ({
      ...prev,
      inputBindings: {
        ...prev.inputBindings,
        [field]: updater(prev.inputBindings[field]),
      },
    }));
  };

  const handleSelectInputNode = (field: ExternalComfyLogicalInputField, nextNodeId: string) => {
    const bindable = listBindableInputsForNode(workflow, nextNodeId);
    const currentKey = draft.inputBindings[field].inputKey;
    const preferredKey = bindable.some((item) => item.key === currentKey)
      ? currentKey
      : (bindable[0]?.key ?? '');
    updateInputBinding(field, (current) => ({
      ...current,
      enabled: true,
      nodeId: nextNodeId,
      inputKey: preferredKey,
    }));
  };

  const handleSubmit = async () => {
    setSubmitted(true);
    if (!buildResult.ok || props.saving) {
      return;
    }
    await props.onSubmit(buildResult.request);
  };

  const validationErrors = submitted && !buildResult.ok ? buildResult.errors : [];

  return (
    <OverlayShell
      open={props.open}
      kind="dialog"
      size="lg"
      onClose={props.saving ? undefined : props.onClose}
      closeOnBackdrop={!props.saving}
      closeLabel={t('Common.close')}
      data-testid="external-comfy-target-dialog"
      title={t(
        mode === 'edit'
          ? 'runtimeConfig.externalExecutors.comfy.editTitle'
          : 'runtimeConfig.externalExecutors.comfy.createTitle',
      )}
      description={t('runtimeConfig.externalExecutors.comfy.description')}
      footer={(
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge tone="info" shape="soft">
              {activeCapability}
            </StatusBadge>
            {supportedFeatures.includes(EXTERNAL_COMFY_FEATURE_INPUT_IMAGE) ? (
              <StatusBadge tone="success" shape="soft" data-testid="comfy-feature-input-image-badge">
                {EXTERNAL_COMFY_FEATURE_INPUT_IMAGE}
              </StatusBadge>
            ) : (
              <StatusBadge tone="neutral" shape="soft">
                {t(
                  activeCapability === EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE
                    ? 'runtimeConfig.externalExecutors.comfy.textToVideoOnly'
                    : 'runtimeConfig.externalExecutors.comfy.textToImageOnly',
                )}
              </StatusBadge>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={props.onClose} disabled={props.saving}>
              {t('Common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={props.saving}
              disabled={props.saving}
              onClick={() => { void handleSubmit(); }}
              data-testid="external-comfy-target-submit"
            >
              {t(
                mode === 'edit'
                  ? 'runtimeConfig.externalExecutors.comfy.updateAction'
                  : 'runtimeConfig.externalExecutors.comfy.saveAction',
              )}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-4">
        {props.submitError ? (
          <InlineAlert tone="danger" data-testid="external-comfy-target-error">
            <p>{props.submitError}</p>
          </InlineAlert>
        ) : null}

        {validationErrors.length > 0 ? (
          <InlineAlert tone="danger" data-testid="external-comfy-validation-summary">
            <ul className="list-disc space-y-1 pl-4 text-xs">
              {validationErrors.map((error, index) => (
                <li key={`${error.code}-${error.field ?? 'form'}-${index}`}>
                  {translateValidationError(error, activeOutputSlot, t)}
                </li>
              ))}
            </ul>
          </InlineAlert>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor={displayNameId} className="mb-1.5 block text-xs font-medium text-[var(--nimi-text-secondary)]">
              {t('runtimeConfig.externalExecutors.comfy.displayNameLabel')}
            </label>
            <TextField
              id={displayNameId}
              value={draft.displayName}
              onChange={(event) => setDraft((prev) => ({ ...prev, displayName: event.target.value }))}
              placeholder={t('runtimeConfig.externalExecutors.comfy.displayNamePlaceholder')}
              disabled={props.saving}
              data-testid="external-comfy-display-name-input"
            />
          </div>
          <div data-testid="external-comfy-capability-select">
            <label htmlFor={capabilityId} className="mb-1.5 block text-xs font-medium text-[var(--nimi-text-secondary)]">
              {t('runtimeConfig.externalExecutors.comfy.capabilityLabel')}
            </label>
            <RuntimeSelect
              id={capabilityId}
              size="sm"
              value={activeCapability}
              onChange={handleCapabilityChange}
              disabled={props.saving || mode === 'edit'}
              ariaLabel={t('runtimeConfig.externalExecutors.comfy.capabilityLabel')}
              options={capabilityOptions}
            />
          </div>
        </div>

        <section className="space-y-2 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <label htmlFor={workflowJsonId} className="text-xs font-semibold text-[var(--nimi-text-primary)]">
                {t('runtimeConfig.externalExecutors.comfy.workflowJsonLabel')}
              </label>
              <p className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                {t('runtimeConfig.externalExecutors.comfy.workflowJsonHint')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileInputChange}
                className="sr-only"
                aria-label={t('runtimeConfig.externalExecutors.comfy.uploadFileAction')}
                data-testid="external-comfy-file-input"
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={props.saving}
                onClick={() => fileInputRef.current?.click()}
              >
                <FileUp size={14} aria-hidden="true" />
                {t('runtimeConfig.externalExecutors.comfy.uploadFileAction')}
              </Button>
              {workflow ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={props.saving}
                  onClick={handleAutoDetectBindings}
                  data-testid="external-comfy-autodetect-button"
                >
                  <Sparkles size={14} aria-hidden="true" />
                  {t('runtimeConfig.externalExecutors.comfy.autoDetectAction')}
                </Button>
              ) : null}
            </div>
          </div>

          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDraggingFile(true);
            }}
            onDragLeave={() => setDraggingFile(false)}
            onDrop={handleDrop}
            className={`rounded-xl border border-dashed p-2 transition-colors ${
              draggingFile
                ? 'border-[var(--nimi-action-primary-bg)] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,transparent)]'
                : 'border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)]'
            }`}
          >
            <TextareaField
              id={workflowJsonId}
              rows={5}
              value={draft.apiPromptJson}
              onChange={(event) => applyImportedJson(event.target.value)}
              placeholder={t('runtimeConfig.externalExecutors.comfy.workflowJsonPlaceholder')}
              disabled={props.saving}
              tone={draft.apiPromptJson.trim() && !parsedResult.ok ? 'danger' : 'default'}
              textareaClassName="font-mono text-xs"
              data-testid="external-comfy-json-textarea"
            />
          </div>

          {fileReadError ? (
            <InlineAlert tone="danger">
              <p>{fileReadError}</p>
            </InlineAlert>
          ) : null}

          {draft.apiPromptJson.trim() && !parsedResult.ok ? (
            <InlineAlert tone="danger" data-testid="external-comfy-parse-error">
              <p>{translateParseError(parsedResult.code, parsedResult.detail, t)}</p>
            </InlineAlert>
          ) : null}

          {workflow ? (
            <div className="space-y-1.5 pt-1" data-testid="external-comfy-parsed-summary">
              <p className="text-xs text-[var(--nimi-text-secondary)]">
                {t('runtimeConfig.externalExecutors.comfy.parsedSummary', {
                  nodes: workflow.nodes.length,
                  classes: workflow.requiredNodeClasses.length,
                })}
              </p>
              <div className="flex flex-wrap gap-1">
                {workflow.requiredNodeClasses.map((className) => (
                  <span
                    key={className}
                    className="rounded-md border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-1.5 py-0.5 font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]"
                  >
                    {className}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </section>

        {workflow ? (
          <>
            <section className="space-y-2.5 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3">
              <div>
                <h3 className="text-xs font-semibold text-[var(--nimi-text-primary)]">
                  {t('runtimeConfig.externalExecutors.comfy.inputBindingsTitle')}
                </h3>
                <p className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                  {t('runtimeConfig.externalExecutors.comfy.inputBindingsHint', {
                    capability: activeCapability,
                  })}
                </p>
              </div>

              <div className="divide-y divide-[var(--nimi-border-subtle)]">
                {activeInputFields.map((field) => {
                  const binding = draft.inputBindings[field];
                  const isPrompt = field === 'prompt';
                  const isSeed = field === 'seed';
                  const isReference = field === 'reference.image.0';
                  const fieldLocaleKey = comfyFieldLocaleKey(field);
                  const bindableInputs = listBindableInputsForNode(workflow, binding.nodeId);
                  const inputOptions = bindableInputs.map((item) => ({
                    value: item.key,
                    label: item.preview ? `${item.key} (${item.preview})` : item.key,
                  }));

                  return (
                    <div
                      key={field}
                      className="space-y-2 py-2.5 first:pt-0 last:pb-0"
                      data-testid={`comfy-binding-row:${field}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {isPrompt ? (
                            <span className="text-xs font-semibold text-[var(--nimi-text-primary)]">
                              {t(`runtimeConfig.externalExecutors.comfy.fields.${fieldLocaleKey}`)}
                            </span>
                          ) : (
                            <Checkbox
                              checked={binding.enabled}
                              disabled={props.saving}
                              onChange={(event) => updateInputBinding(field, (current) => ({
                                ...current,
                                enabled: event.target.checked,
                              }))}
                              label={t(`runtimeConfig.externalExecutors.comfy.fields.${fieldLocaleKey}`)}
                            />
                          )}
                          <StatusBadge tone={isPrompt ? 'info' : 'neutral'} shape="soft">
                            {t(
                              isPrompt
                                ? 'runtimeConfig.externalExecutors.comfy.requiredBadge'
                                : 'runtimeConfig.externalExecutors.comfy.optionalBadge',
                            )}
                          </StatusBadge>
                          <span className="font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                            {field}
                          </span>
                        </div>
                        {isReference ? (
                          <span className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                            {t('runtimeConfig.externalExecutors.comfy.referenceFeatureNote')}
                          </span>
                        ) : null}
                      </div>

                      {isPrompt || binding.enabled ? (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <RuntimeSelect
                            size="sm"
                            searchable
                            value={binding.nodeId}
                            onChange={(nextNodeId) => handleSelectInputNode(field, nextNodeId)}
                            disabled={props.saving}
                            placeholder={t('runtimeConfig.externalExecutors.comfy.selectNodePlaceholder')}
                            ariaLabel={t('runtimeConfig.externalExecutors.comfy.selectNodeAria', {
                              field: t(`runtimeConfig.externalExecutors.comfy.fields.${fieldLocaleKey}`),
                            })}
                            options={nodeOptions}
                          />
                          <RuntimeSelect
                            size="sm"
                            value={binding.inputKey}
                            onChange={(nextKey) => updateInputBinding(field, (current) => ({
                              ...current,
                              inputKey: nextKey,
                            }))}
                            disabled={props.saving || !binding.nodeId || inputOptions.length === 0}
                            placeholder={
                              binding.nodeId && inputOptions.length === 0
                                ? t('runtimeConfig.externalExecutors.comfy.noBindableInputs')
                                : t('runtimeConfig.externalExecutors.comfy.selectInputKeyPlaceholder')
                            }
                            ariaLabel={t('runtimeConfig.externalExecutors.comfy.selectInputKeyAria', {
                              field: t(`runtimeConfig.externalExecutors.comfy.fields.${fieldLocaleKey}`),
                            })}
                            options={inputOptions}
                          />
                          {isSeed ? (
                            <div className="sm:col-span-2">
                              <Checkbox
                                checked={binding.randomizeWhenOmitted}
                                disabled={props.saving}
                                onChange={(event) => updateInputBinding('seed', (current) => ({
                                  ...current,
                                  randomizeWhenOmitted: event.target.checked,
                                }))}
                                label={t('runtimeConfig.externalExecutors.comfy.randomizeSeedLabel')}
                              />
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="space-y-2.5 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3">
              <div>
                <h3 className="text-xs font-semibold text-[var(--nimi-text-primary)]">
                  {t('runtimeConfig.externalExecutors.comfy.outputBindingTitle')}
                </h3>
                <p className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                  {t('runtimeConfig.externalExecutors.comfy.outputBindingHint', {
                    outputSlot: activeOutputSlot,
                  })}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor={outputNodeId} className="mb-1 block text-xs font-medium text-[var(--nimi-text-secondary)]">
                    {t('runtimeConfig.externalExecutors.comfy.outputNodeLabel')}
                  </label>
                  <RuntimeSelect
                    id={outputNodeId}
                    size="sm"
                    searchable
                    value={draft.outputBinding.nodeId}
                    onChange={(nextNodeId) => setDraft((prev) => ({
                      ...prev,
                      outputBinding: { ...prev.outputBinding, nodeId: nextNodeId },
                    }))}
                    disabled={props.saving}
                    placeholder={t('runtimeConfig.externalExecutors.comfy.selectOutputNodePlaceholder')}
                    ariaLabel={t('runtimeConfig.externalExecutors.comfy.outputNodeLabel')}
                    options={nodeOptions}
                  />
                </div>
                <div>
                  <label htmlFor={outputKeyId} className="mb-1 block text-xs font-medium text-[var(--nimi-text-secondary)]">
                    {t('runtimeConfig.externalExecutors.comfy.outputKeyLabel')}
                  </label>
                  <TextField
                    id={outputKeyId}
                    value={draft.outputBinding.outputKey}
                    onChange={(event) => setDraft((prev) => ({
                      ...prev,
                      outputBinding: { ...prev.outputBinding, outputKey: event.target.value },
                    }))}
                    disabled={props.saving}
                    data-testid="external-comfy-output-key-input"
                  />
                </div>
                <div>
                  <label htmlFor={outputMimeId} className="mb-1 block text-xs font-medium text-[var(--nimi-text-secondary)]">
                    {t('runtimeConfig.externalExecutors.comfy.expectedMimeLabel')}
                  </label>
                  <TextField
                    id={outputMimeId}
                    value={draft.outputBinding.expectedMimeType}
                    onChange={(event) => setDraft((prev) => ({
                      ...prev,
                      outputBinding: { ...prev.outputBinding, expectedMimeType: event.target.value },
                    }))}
                    disabled={props.saving}
                    data-testid="external-comfy-output-mime-input"
                  />
                </div>
              </div>
            </section>
          </>
        ) : null}
      </div>
    </OverlayShell>
  );
}

function translateParseError(
  code: ComfyWorkflowParseErrorCode,
  detail: string | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  switch (code) {
    case 'empty_json':
      return t('runtimeConfig.externalExecutors.comfy.parseErrors.emptyJson');
    case 'invalid_json':
      return t('runtimeConfig.externalExecutors.comfy.parseErrors.invalidJson', { detail: detail ?? '' });
    case 'not_object':
      return t('runtimeConfig.externalExecutors.comfy.parseErrors.notObject');
    case 'ui_workflow_format_unsupported':
      return t('runtimeConfig.externalExecutors.comfy.parseErrors.uiWorkflowUnsupported');
    case 'empty_graph':
      return t('runtimeConfig.externalExecutors.comfy.parseErrors.emptyGraph');
    case 'invalid_node_entry':
      return t('runtimeConfig.externalExecutors.comfy.parseErrors.invalidNodeEntry', { nodeId: detail ?? '' });
  }
}

function comfyFieldLocaleKey(field: ExternalComfyLogicalInputField): string {
  return field === 'reference.image.0' ? 'reference_image' : field;
}

function translateValidationError(
  error: ComfyWorkflowValidationError,
  outputSlot: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const fieldLabel = error.field
    ? (EXTERNAL_COMFY_INPUT_FIELDS as readonly string[]).includes(error.field)
      ? t(`runtimeConfig.externalExecutors.comfy.fields.${comfyFieldLocaleKey(error.field as ExternalComfyLogicalInputField)}`)
      : error.field
    : (error.detail ?? '');
  const resolvedOutputSlot = error.field && error.field !== 'outputBinding'
    ? error.field
    : outputSlot;
  switch (error.code) {
    case 'display_name_required':
      return t('runtimeConfig.externalExecutors.comfy.validation.displayNameRequired');
    case 'workflow_invalid':
      return t('runtimeConfig.externalExecutors.comfy.validation.workflowInvalid');
    case 'prompt_binding_required':
      return t('runtimeConfig.externalExecutors.comfy.validation.promptBindingRequired');
    case 'input_node_missing':
      return t('runtimeConfig.externalExecutors.comfy.validation.inputNodeMissing', { field: fieldLabel });
    case 'input_key_missing':
      return t('runtimeConfig.externalExecutors.comfy.validation.inputKeyMissing', { field: fieldLabel });
    case 'input_slot_linked':
      return t('runtimeConfig.externalExecutors.comfy.validation.inputSlotLinked', {
        field: fieldLabel,
        slot: error.detail ?? '',
      });
    case 'duplicate_input_slot':
      return t('runtimeConfig.externalExecutors.comfy.validation.duplicateInputSlot', {
        field: fieldLabel,
        slot: error.detail ?? '',
      });
    case 'output_node_required':
      return t('runtimeConfig.externalExecutors.comfy.validation.outputNodeRequired', { outputSlot: resolvedOutputSlot });
    case 'output_node_missing':
      return t('runtimeConfig.externalExecutors.comfy.validation.outputNodeMissing');
    case 'output_key_required':
      return t('runtimeConfig.externalExecutors.comfy.validation.outputKeyRequired');
  }
}
