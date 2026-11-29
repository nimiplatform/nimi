import {
  ExternalComfyValueType,
  type ExternalComfyInputBinding,
  type ExternalComfyOutputBinding,
  type ExternalTarget,
  type SaveExternalTargetRequest,
} from '@nimiplatform/sdk/runtime/wire-types';

export const EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE = 'image.generate';
export const EXTERNAL_COMFY_FEATURE_INPUT_IMAGE = 'input.image';
export const EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE = 'result_image';
export const EXTERNAL_COMFY_DEFAULT_OUTPUT_KEY = 'images';
export const EXTERNAL_COMFY_DEFAULT_EXPECTED_MIME = 'image/png';

export const EXTERNAL_COMFY_INPUT_FIELDS = [
  'prompt',
  'negative_prompt',
  'width',
  'height',
  'seed',
  'reference_image',
] as const;

export type ExternalComfyLogicalInputField = typeof EXTERNAL_COMFY_INPUT_FIELDS[number];

export type ComfyNodeInputValueKind = 'string' | 'number' | 'boolean' | 'null' | 'other';

export type ParsedComfyNodeInput = {
  readonly key: string;
  readonly isLink: boolean;
  readonly valueKind: ComfyNodeInputValueKind;
  readonly preview: string;
};

export type ParsedComfyNode = {
  readonly nodeId: string;
  readonly classType: string;
  readonly title: string;
  readonly inputs: readonly ParsedComfyNodeInput[];
};

export type ParsedComfyWorkflow = {
  /** Original trimmed JSON preserved verbatim so 64-bit integer seeds never lose JS Number precision. */
  readonly apiPromptJson: string;
  readonly nodes: readonly ParsedComfyNode[];
  readonly requiredNodeClasses: readonly string[];
};

export type ComfyWorkflowParseErrorCode =
  | 'empty_json'
  | 'invalid_json'
  | 'not_object'
  | 'ui_workflow_format_unsupported'
  | 'empty_graph'
  | 'invalid_node_entry';

export type ComfyWorkflowParseResult =
  | { readonly ok: true; readonly workflow: ParsedComfyWorkflow }
  | { readonly ok: false; readonly code: ComfyWorkflowParseErrorCode; readonly detail?: string };

export type ComfyInputBindingDraft = {
  readonly enabled: boolean;
  readonly nodeId: string;
  readonly inputKey: string;
  readonly randomizeWhenOmitted: boolean;
};

export type ComfyOutputBindingDraft = {
  readonly nodeId: string;
  readonly outputKey: string;
  readonly expectedMimeType: string;
};

export type ComfyTargetFormDraft = {
  readonly targetId: string;
  readonly displayName: string;
  readonly capabilityContract: string;
  readonly apiPromptJson: string;
  readonly inputBindings: Readonly<Record<ExternalComfyLogicalInputField, ComfyInputBindingDraft>>;
  readonly outputBinding: ComfyOutputBindingDraft;
};

export type ComfyWorkflowValidationErrorCode =
  | 'display_name_required'
  | 'workflow_invalid'
  | 'prompt_binding_required'
  | 'input_node_missing'
  | 'input_key_missing'
  | 'input_slot_linked'
  | 'duplicate_input_slot'
  | 'output_node_required'
  | 'output_node_missing'
  | 'output_key_required';

export type ComfyWorkflowValidationError = {
  readonly code: ComfyWorkflowValidationErrorCode;
  readonly field?: ExternalComfyLogicalInputField | 'displayName' | 'apiPromptJson' | 'outputBinding';
  readonly detail?: string;
};

export type ComfyTargetBuildResult =
  | { readonly ok: true; readonly request: SaveExternalTargetRequest; readonly supportedFeatures: readonly string[] }
  | { readonly ok: false; readonly errors: readonly ComfyWorkflowValidationError[] };

const INPUT_FIELD_VALUE_TYPES: Readonly<Record<ExternalComfyLogicalInputField, ExternalComfyValueType>> = {
  prompt: ExternalComfyValueType.STRING,
  negative_prompt: ExternalComfyValueType.STRING,
  width: ExternalComfyValueType.INT64,
  height: ExternalComfyValueType.INT64,
  seed: ExternalComfyValueType.INT64,
  reference_image: ExternalComfyValueType.IMAGE_REF,
};

const OUTPUT_NODE_CLASS_PRIORITY = [
  'SaveImage',
  'SaveImageWebsocket',
  'PreviewImage',
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isComfyNodeLink(value: unknown): boolean {
  return (
    Array.isArray(value)
    && value.length === 2
    && (typeof value[0] === 'string' || typeof value[0] === 'number')
    && typeof value[1] === 'number'
    && Number.isInteger(value[1])
  );
}

function classifyValueKind(value: unknown): ComfyNodeInputValueKind {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (value === null) return 'null';
  return 'other';
}

function formatInputPreview(value: unknown, isLink: boolean): string {
  if (isLink && Array.isArray(value)) {
    return `#${String(value[0])}[${String(value[1])}]`;
  }
  if (typeof value === 'string') {
    const compact = value.replace(/\s+/g, ' ').trim();
    return compact.length > 48 ? `${compact.slice(0, 45)}...` : compact;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value === null) return 'null';
  try {
    const text = JSON.stringify(value);
    return text.length > 48 ? `${text.slice(0, 45)}...` : text;
  } catch {
    return '';
  }
}

function compareCodepoints(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareNodeIds(left: string, right: string): number {
  const leftNumeric = /^\d+$/u.test(left);
  const rightNumeric = /^\d+$/u.test(right);
  if (leftNumeric && rightNumeric) {
    const diff = Number(left) - Number(right);
    if (diff !== 0) return diff;
  }
  return compareCodepoints(left, right);
}

export function parseComfyWorkflowApiJson(rawJson: string): ComfyWorkflowParseResult {
  const trimmed = String(rawJson ?? '').trim();
  if (!trimmed) {
    return { ok: false, code: 'empty_json' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    return {
      ok: false,
      code: 'invalid_json',
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, code: 'not_object' };
  }

  // Detect ComfyUI editor/UI workflow format (exported via "Save" instead of "Save (API Format)").
  if (Array.isArray(parsed.nodes) && ('links' in parsed || 'last_node_id' in parsed || 'version' in parsed)) {
    return { ok: false, code: 'ui_workflow_format_unsupported' };
  }

  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    return { ok: false, code: 'empty_graph' };
  }

  const nodes: ParsedComfyNode[] = [];
  const classTypes = new Set<string>();

  for (const [rawNodeId, rawNode] of entries) {
    const nodeId = rawNodeId.trim();
    if (!nodeId || !isPlainRecord(rawNode)) {
      return { ok: false, code: 'invalid_node_entry', detail: rawNodeId };
    }
    const classType = typeof rawNode.class_type === 'string' ? rawNode.class_type.trim() : '';
    if (!classType) {
      return { ok: false, code: 'invalid_node_entry', detail: nodeId };
    }
    const rawInputs = rawNode.inputs === undefined ? {} : rawNode.inputs;
    if (!isPlainRecord(rawInputs)) {
      return { ok: false, code: 'invalid_node_entry', detail: nodeId };
    }

    const meta = isPlainRecord(rawNode._meta) ? rawNode._meta : null;
    const title = typeof meta?.title === 'string' ? meta.title.trim() : '';
    const inputs: ParsedComfyNodeInput[] = Object.entries(rawInputs)
      .map(([key, value]) => {
        const linked = isComfyNodeLink(value);
        return {
          key,
          isLink: linked,
          valueKind: classifyValueKind(value),
          preview: formatInputPreview(value, linked),
        };
      })
      .sort((a, b) => compareCodepoints(a.key, b.key));

    classTypes.add(classType);
    nodes.push({
      nodeId,
      classType,
      title,
      inputs,
    });
  }

  nodes.sort((a, b) => compareNodeIds(a.nodeId, b.nodeId));
  const requiredNodeClasses = [...classTypes].sort(compareCodepoints);

  return {
    ok: true,
    workflow: {
      apiPromptJson: trimmed,
      nodes,
      requiredNodeClasses,
    },
  };
}

export function createEmptyComfyInputBindings(): Record<ExternalComfyLogicalInputField, ComfyInputBindingDraft> {
  return {
    prompt: { enabled: true, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
    negative_prompt: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
    width: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
    height: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
    seed: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: true },
    reference_image: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
  };
}

export function createEmptyComfyTargetFormDraft(): ComfyTargetFormDraft {
  return {
    targetId: '',
    displayName: '',
    capabilityContract: EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
    apiPromptJson: '',
    inputBindings: createEmptyComfyInputBindings(),
    outputBinding: {
      nodeId: '',
      outputKey: EXTERNAL_COMFY_DEFAULT_OUTPUT_KEY,
      expectedMimeType: EXTERNAL_COMFY_DEFAULT_EXPECTED_MIME,
    },
  };
}

function findLiteralInput(
  node: ParsedComfyNode,
  preferredKeys: readonly string[],
  expectedKinds?: readonly ComfyNodeInputValueKind[],
): ParsedComfyNodeInput | null {
  for (const key of preferredKeys) {
    const match = node.inputs.find(
      (item) => item.key === key && !item.isLink && (!expectedKinds || expectedKinds.includes(item.valueKind)),
    );
    if (match) return match;
  }
  return null;
}

function isNegativeNodeHint(node: ParsedComfyNode): boolean {
  const haystack = `${node.title} ${node.classType}`.toLowerCase();
  return haystack.includes('negative') || haystack.includes('neg');
}

export function suggestComfyBindings(workflow: ParsedComfyWorkflow): {
  readonly inputBindings: Record<ExternalComfyLogicalInputField, ComfyInputBindingDraft>;
  readonly outputBinding: ComfyOutputBindingDraft;
} {
  const bindings = createEmptyComfyInputBindings();

  // 1. Prompt & negative prompt (CLIPTextEncode* or nodes with text/prompt literal string)
  const textCandidates: Array<{ node: ParsedComfyNode; input: ParsedComfyNodeInput; isTextEncode: boolean }> = [];
  for (const node of workflow.nodes) {
    const isTextEncode = /cliptextencode|textencode|prompt/i.test(node.classType);
    const input = findLiteralInput(node, ['text', 'prompt', 'string', 'positive'], ['string']);
    if (input && isTextEncode) {
      textCandidates.push({ node, input, isTextEncode: true });
    }
  }
  const positiveCandidate = textCandidates.find((item) => !isNegativeNodeHint(item.node)) ?? textCandidates[0] ?? null;
  if (positiveCandidate) {
    bindings.prompt = {
      enabled: true,
      nodeId: positiveCandidate.node.nodeId,
      inputKey: positiveCandidate.input.key,
      randomizeWhenOmitted: false,
    };
  }
  const negativeCandidate = textCandidates.find(
    (item) =>
      item.node.nodeId !== positiveCandidate?.node.nodeId
      && isNegativeNodeHint(item.node),
  ) ?? textCandidates.find((item) => item.node.nodeId !== positiveCandidate?.node.nodeId) ?? null;
  if (negativeCandidate) {
    bindings.negative_prompt = {
      enabled: true,
      nodeId: negativeCandidate.node.nodeId,
      inputKey: negativeCandidate.input.key,
      randomizeWhenOmitted: false,
    };
  }

  // 2. Width & Height (EmptyLatentImage* first, else any node having both literal numeric width & height)
  const latentNode =
    workflow.nodes.find(
      (node) =>
        /latent/i.test(node.classType)
        && findLiteralInput(node, ['width'], ['number'])
        && findLiteralInput(node, ['height'], ['number']),
    )
    ?? workflow.nodes.find(
      (node) =>
        findLiteralInput(node, ['width'], ['number'])
        && findLiteralInput(node, ['height'], ['number']),
    )
    ?? null;
  if (latentNode) {
    bindings.width = {
      enabled: true,
      nodeId: latentNode.nodeId,
      inputKey: 'width',
      randomizeWhenOmitted: false,
    };
    bindings.height = {
      enabled: true,
      nodeId: latentNode.nodeId,
      inputKey: 'height',
      randomizeWhenOmitted: false,
    };
  }

  // 3. Seed (KSampler*, SamplerCustom*, RandomNoise)
  const seedNode =
    workflow.nodes.find(
      (node) =>
        /sampler|noise|seed/i.test(node.classType)
        && Boolean(findLiteralInput(node, ['seed', 'noise_seed'], ['number'])),
    )
    ?? workflow.nodes.find((node) => Boolean(findLiteralInput(node, ['seed', 'noise_seed'], ['number'])))
    ?? null;
  if (seedNode) {
    const seedInput = findLiteralInput(seedNode, ['seed', 'noise_seed'], ['number']);
    if (seedInput) {
      bindings.seed = {
        enabled: true,
        nodeId: seedNode.nodeId,
        inputKey: seedInput.key,
        randomizeWhenOmitted: true,
      };
    }
  }

  // 4. Reference image (LoadImage)
  const loadImageNode = workflow.nodes.find(
    (node) =>
      node.classType === 'LoadImage'
      && Boolean(findLiteralInput(node, ['image'], ['string'])),
  ) ?? null;
  if (loadImageNode) {
    bindings.reference_image = {
      enabled: true,
      nodeId: loadImageNode.nodeId,
      inputKey: 'image',
      randomizeWhenOmitted: false,
    };
  }

  // 5. Output node (SaveImage > SaveImageWebsocket > PreviewImage)
  let outputNode: ParsedComfyNode | null = null;
  for (const preferredClass of OUTPUT_NODE_CLASS_PRIORITY) {
    const match = workflow.nodes.find((node) => node.classType === preferredClass);
    if (match) {
      outputNode = match;
      break;
    }
  }
  if (!outputNode) {
    outputNode = workflow.nodes.find((node) => /saveimage|previewimage/i.test(node.classType)) ?? null;
  }

  return {
    inputBindings: bindings,
    outputBinding: {
      nodeId: outputNode?.nodeId ?? '',
      outputKey: EXTERNAL_COMFY_DEFAULT_OUTPUT_KEY,
      expectedMimeType: EXTERNAL_COMFY_DEFAULT_EXPECTED_MIME,
    },
  };
}

export function createDraftFromExternalTarget(target: ExternalTarget): ComfyTargetFormDraft {
  const base = createEmptyComfyTargetFormDraft();
  const template = target.spec.oneofKind === 'comfyWorkflow' ? target.spec.comfyWorkflow : null;
  const inputBindings = createEmptyComfyInputBindings();

  if (template) {
    // Reset prompt enabled state cleanly based on saved template (prompt still defaults to enabled).
    for (const binding of template.inputBindings) {
      if ((EXTERNAL_COMFY_INPUT_FIELDS as readonly string[]).includes(binding.logicalField)) {
        const field = binding.logicalField as ExternalComfyLogicalInputField;
        inputBindings[field] = {
          enabled: true,
          nodeId: binding.nodeId,
          inputKey: binding.inputKey,
          randomizeWhenOmitted: binding.randomizeWhenOmitted,
        };
      }
    }
  }

  const primaryOutput =
    template?.outputBindings.find((item) => item.outputSlot === EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE)
    ?? template?.outputBindings[0]
    ?? null;

  return {
    ...base,
    targetId: target.targetId,
    displayName: target.displayName,
    capabilityContract: target.capabilityContract || EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
    apiPromptJson: template?.apiPromptJson ?? '',
    inputBindings,
    outputBinding: {
      nodeId: primaryOutput?.nodeId ?? '',
      outputKey: primaryOutput?.outputKey || EXTERNAL_COMFY_DEFAULT_OUTPUT_KEY,
      expectedMimeType: primaryOutput?.expectedMimeType || EXTERNAL_COMFY_DEFAULT_EXPECTED_MIME,
    },
  };
}

export function computeSupportedFeaturesForComfyDraft(
  draft: Pick<ComfyTargetFormDraft, 'inputBindings'>,
  preservedFeatures: readonly string[] = [],
): string[] {
  const next = new Set(
    preservedFeatures
      .map((feature) => feature.trim())
      .filter((feature) => feature && feature !== EXTERNAL_COMFY_FEATURE_INPUT_IMAGE),
  );
  const reference = draft.inputBindings.reference_image;
  if (reference.enabled && reference.nodeId.trim() && reference.inputKey.trim()) {
    next.add(EXTERNAL_COMFY_FEATURE_INPUT_IMAGE);
  }
  return [...next].sort(compareCodepoints);
}

export function listBindableInputsForNode(
  workflow: ParsedComfyWorkflow | null,
  nodeId: string,
): readonly ParsedComfyNodeInput[] {
  if (!workflow || !nodeId) return [];
  const node = workflow.nodes.find((item) => item.nodeId === nodeId);
  if (!node) return [];
  return node.inputs.filter((item) => !item.isLink);
}

export function formatComfyNodeOptionLabel(node: ParsedComfyNode): string {
  return node.title && node.title !== node.classType
    ? `#${node.nodeId} · ${node.classType} (${node.title})`
    : `#${node.nodeId} · ${node.classType}`;
}

export function buildSaveExternalTargetRequest(input: {
  readonly executorId: string;
  readonly draft: ComfyTargetFormDraft;
  readonly preservedFeatures?: readonly string[];
}): ComfyTargetBuildResult {
  const errors: ComfyWorkflowValidationError[] = [];
  const displayName = input.draft.displayName.trim();
  if (!displayName) {
    errors.push({ code: 'display_name_required', field: 'displayName' });
  }

  const parsed = parseComfyWorkflowApiJson(input.draft.apiPromptJson);
  if (!parsed.ok) {
    errors.push({ code: 'workflow_invalid', field: 'apiPromptJson', detail: parsed.code });
    return { ok: false, errors };
  }

  const { workflow } = parsed;
  const nodeMap = new Map(workflow.nodes.map((node) => [node.nodeId, node]));
  const seenSlots = new Set<string>();
  const compiledInputs: ExternalComfyInputBinding[] = [];

  for (const field of EXTERNAL_COMFY_INPUT_FIELDS) {
    const binding = input.draft.inputBindings[field];
    const isPrompt = field === 'prompt';
    if (!isPrompt && !binding.enabled) {
      continue;
    }

    const nodeId = binding.nodeId.trim();
    const inputKey = binding.inputKey.trim();
    if (!nodeId || !inputKey) {
      if (isPrompt) {
        errors.push({ code: 'prompt_binding_required', field });
      } else if (!nodeId) {
        errors.push({ code: 'input_node_missing', field });
      } else {
        errors.push({ code: 'input_key_missing', field });
      }
      continue;
    }

    const node = nodeMap.get(nodeId);
    if (!node) {
      errors.push({ code: 'input_node_missing', field, detail: nodeId });
      continue;
    }
    const slot = node.inputs.find((item) => item.key === inputKey);
    if (!slot) {
      errors.push({ code: 'input_key_missing', field, detail: `${nodeId}.${inputKey}` });
      continue;
    }
    if (slot.isLink) {
      errors.push({ code: 'input_slot_linked', field, detail: `${nodeId}.${inputKey}` });
      continue;
    }

    const slotSignature = `${nodeId}::${inputKey}`;
    if (seenSlots.has(slotSignature)) {
      errors.push({ code: 'duplicate_input_slot', field, detail: `${nodeId}.${inputKey}` });
      continue;
    }
    seenSlots.add(slotSignature);

    compiledInputs.push({
      logicalField: field,
      nodeId,
      inputKey,
      valueType: INPUT_FIELD_VALUE_TYPES[field],
      required: isPrompt,
      randomizeWhenOmitted: field === 'seed' ? Boolean(binding.randomizeWhenOmitted) : false,
    });
  }

  const outputNodeId = input.draft.outputBinding.nodeId.trim();
  const outputKey = input.draft.outputBinding.outputKey.trim();
  const expectedMimeType = input.draft.outputBinding.expectedMimeType.trim() || EXTERNAL_COMFY_DEFAULT_EXPECTED_MIME;

  if (!outputNodeId) {
    errors.push({ code: 'output_node_required', field: 'outputBinding' });
  } else if (!nodeMap.has(outputNodeId)) {
    errors.push({ code: 'output_node_missing', field: 'outputBinding', detail: outputNodeId });
  }
  if (!outputKey) {
    errors.push({ code: 'output_key_required', field: 'outputBinding' });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const compiledOutputs: ExternalComfyOutputBinding[] = [
    {
      outputSlot: EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE,
      nodeId: outputNodeId,
      outputKey,
      expectedMimeType,
      required: true,
    },
  ];

  const supportedFeatures = computeSupportedFeaturesForComfyDraft(
    input.draft,
    input.preservedFeatures,
  );

  const request: SaveExternalTargetRequest = {
    executorId: input.executorId,
    targetId: input.draft.targetId.trim(),
    displayName,
    capabilityContract: input.draft.capabilityContract.trim() || EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
    supportedFeatures,
    spec: {
      oneofKind: 'comfyWorkflow',
      comfyWorkflow: {
        apiPromptJson: workflow.apiPromptJson,
        inputBindings: compiledInputs,
        outputBindings: compiledOutputs,
        requiredNodeClasses: [...workflow.requiredNodeClasses],
      },
    },
  };

  return {
    ok: true,
    request,
    supportedFeatures,
  };
}
