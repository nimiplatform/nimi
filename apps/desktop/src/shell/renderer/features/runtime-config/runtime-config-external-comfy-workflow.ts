import {
  ExternalComfyValueType,
  type ExternalComfyInputBinding,
  type ExternalComfyOutputBinding,
  type ExternalTarget,
  type SaveExternalTargetRequest,
} from '@nimiplatform/sdk/runtime/wire-types';

export const EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE = 'image.generate';
export const EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE = 'video.generate';
export const EXTERNAL_COMFY_CAPABILITY_CONTRACTS = [
  EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
  EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE,
] as const;
export type ExternalComfyCapabilityContract = typeof EXTERNAL_COMFY_CAPABILITY_CONTRACTS[number];

export const EXTERNAL_COMFY_FEATURE_INPUT_IMAGE = 'input.image';
export const EXTERNAL_COMFY_FEATURE_INPUT_MASK = 'input.mask';
export const EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE = 'result_image';
export const EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_VIDEO = 'result_video';
export const EXTERNAL_COMFY_DEFAULT_OUTPUT_KEY = 'images';
export const EXTERNAL_COMFY_DEFAULT_EXPECTED_MIME = 'image/png';
export const EXTERNAL_COMFY_DEFAULT_VIDEO_OUTPUT_KEY = 'images';
export const EXTERNAL_COMFY_DEFAULT_VIDEO_EXPECTED_MIME = 'video/mp4';

export const EXTERNAL_COMFY_INPUT_FIELDS = [
  'prompt',
  'negative_prompt',
  'width',
  'height',
  'frames',
  'fps',
  'duration_sec',
  'seed',
  'reference.image.0',
] as const;

export const EXTERNAL_COMFY_IMAGE_INPUT_FIELDS = [
  'prompt',
  'negative_prompt',
  'width',
  'height',
  'seed',
  'reference.image.0',
] as const;

export type ExternalComfyLogicalInputField = typeof EXTERNAL_COMFY_INPUT_FIELDS[number];

export function normalizeComfyCapabilityContract(raw?: string): ExternalComfyCapabilityContract {
  return raw?.trim() === EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE
    ? EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE
    : EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE;
}

export function comfyInputFieldsForCapability(capabilityContract?: string): readonly ExternalComfyLogicalInputField[] {
  return normalizeComfyCapabilityContract(capabilityContract) === EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE
    ? EXTERNAL_COMFY_INPUT_FIELDS
    : EXTERNAL_COMFY_IMAGE_INPUT_FIELDS;
}

export function comfyOutputSlotForCapability(capabilityContract?: string): string {
  return normalizeComfyCapabilityContract(capabilityContract) === EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE
    ? EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_VIDEO
    : EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE;
}

export function comfyDefaultOutputForCapability(capabilityContract?: string): {
  readonly outputKey: string;
  readonly expectedMimeType: string;
} {
  if (normalizeComfyCapabilityContract(capabilityContract) === EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE) {
    return {
      outputKey: EXTERNAL_COMFY_DEFAULT_VIDEO_OUTPUT_KEY,
      expectedMimeType: EXTERNAL_COMFY_DEFAULT_VIDEO_EXPECTED_MIME,
    };
  }
  return {
    outputKey: EXTERNAL_COMFY_DEFAULT_OUTPUT_KEY,
    expectedMimeType: EXTERNAL_COMFY_DEFAULT_EXPECTED_MIME,
  };
}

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
  /** Preserved scalar constraints from existing bindings across read -> edit -> save roundtrips. */
  readonly required?: boolean;
  readonly minInt?: string;
  readonly maxInt?: string;
  readonly minFloat?: number;
  readonly maxFloat?: number;
};

export type ComfyOutputBindingDraft = {
  readonly outputSlot?: string;
  readonly nodeId: string;
  readonly outputKey: string;
  readonly expectedMimeType: string;
  readonly required?: boolean;
};

export type ComfyTargetFormDraft = {
  readonly targetId: string;
  readonly displayName: string;
  readonly capabilityContract: string;
  readonly apiPromptJson: string;
  readonly inputBindings: Readonly<Record<ExternalComfyLogicalInputField, ComfyInputBindingDraft>>;
  /**
   * Canonical media slots (`reference.image.1..N`, `mask.image`, `control.image`,
   * `markup.image`, `first_frame.image`, `last_frame.image`, audio/video slots),
   * same-name fan-out bindings, and any other bindings outside the single-slot form
   * fields, preserved losslessly across read -> edit -> save roundtrips.
   */
  readonly preservedInputBindings?: readonly ExternalComfyInputBinding[];
  readonly outputBinding: ComfyOutputBindingDraft;
  /** Additional non-primary output bindings (e.g. `preview`), preserved losslessly across edit -> save roundtrips. */
  readonly preservedOutputBindings?: readonly ExternalComfyOutputBinding[];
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
  readonly field?: string;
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
  frames: ExternalComfyValueType.INT64,
  fps: ExternalComfyValueType.INT64,
  duration_sec: ExternalComfyValueType.INT64,
  seed: ExternalComfyValueType.INT64,
  'reference.image.0': ExternalComfyValueType.IMAGE_REF,
};

const IMAGE_OUTPUT_NODE_CLASS_PRIORITY = [
  'SaveImage',
  'SaveImageWebsocket',
  'PreviewImage',
];

const VIDEO_OUTPUT_NODE_CLASS_PRIORITY = [
  'SaveVideo',
  'VHS_VideoCombine',
  'SaveWEBM',
  'SaveAnimatedWEBP',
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
    frames: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
    fps: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
    duration_sec: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
    seed: { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: true },
    'reference.image.0': { enabled: false, nodeId: '', inputKey: '', randomizeWhenOmitted: false },
  };
}

export function createEmptyComfyTargetFormDraft(
  capabilityContract: ExternalComfyCapabilityContract = EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
): ComfyTargetFormDraft {
  const normalized = normalizeComfyCapabilityContract(capabilityContract);
  const defaults = comfyDefaultOutputForCapability(normalized);
  return {
    targetId: '',
    displayName: '',
    capabilityContract: normalized,
    apiPromptJson: '',
    inputBindings: createEmptyComfyInputBindings(),
    outputBinding: {
      nodeId: '',
      outputKey: defaults.outputKey,
      expectedMimeType: defaults.expectedMimeType,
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

function inferVideoOutputDefaults(node: ParsedComfyNode): {
  readonly outputKey: string;
  readonly expectedMimeType: string;
} {
  const formatInput = findLiteralInput(node, ['format'], ['string']);
  const formatHint = formatInput?.preview.toLowerCase() ?? '';
  if (node.classType === 'VHS_VideoCombine' || /videocombine/i.test(node.classType)) {
    let expectedMimeType = EXTERNAL_COMFY_DEFAULT_VIDEO_EXPECTED_MIME;
    if (formatHint.includes('webm')) {
      expectedMimeType = 'video/webm';
    } else if (formatHint.includes('gif')) {
      expectedMimeType = 'image/gif';
    } else if (formatHint.includes('webp')) {
      expectedMimeType = 'image/webp';
    }
    return { outputKey: 'gifs', expectedMimeType };
  }
  if (node.classType === 'SaveAnimatedWEBP' || /saveanimatedwebp/i.test(node.classType)) {
    return { outputKey: 'images', expectedMimeType: 'image/webp' };
  }
  if (node.classType === 'SaveWEBM' || /savewebm/i.test(node.classType) || formatHint.includes('webm')) {
    return { outputKey: 'images', expectedMimeType: 'video/webm' };
  }
  return {
    outputKey: EXTERNAL_COMFY_DEFAULT_VIDEO_OUTPUT_KEY,
    expectedMimeType: EXTERNAL_COMFY_DEFAULT_VIDEO_EXPECTED_MIME,
  };
}

function findVideoOutputNode(workflow: ParsedComfyWorkflow): ParsedComfyNode | null {
  for (const preferredClass of VIDEO_OUTPUT_NODE_CLASS_PRIORITY) {
    const match = workflow.nodes.find((node) => node.classType === preferredClass);
    if (match) return match;
  }
  return workflow.nodes.find((node) => /savevideo|videocombine|savewebm|saveanimatedwebp/i.test(node.classType)) ?? null;
}

function findImageOutputNode(workflow: ParsedComfyWorkflow): ParsedComfyNode | null {
  for (const preferredClass of IMAGE_OUTPUT_NODE_CLASS_PRIORITY) {
    const match = workflow.nodes.find((node) => node.classType === preferredClass);
    if (match) return match;
  }
  return workflow.nodes.find((node) => /saveimage|previewimage/i.test(node.classType)) ?? null;
}

export function suggestComfyBindings(
  workflow: ParsedComfyWorkflow,
  preferredCapability?: string,
): {
  readonly capabilityContract: ExternalComfyCapabilityContract;
  readonly inputBindings: Record<ExternalComfyLogicalInputField, ComfyInputBindingDraft>;
  readonly outputBinding: ComfyOutputBindingDraft;
} {
  const bindings = createEmptyComfyInputBindings();
  const usedSlots = new Set<string>();
  const claimSlot = (nodeId: string, inputKey: string): boolean => {
    const sig = `${nodeId}::${inputKey}`;
    if (usedSlots.has(sig)) return false;
    usedSlots.add(sig);
    return true;
  };

  // Detect output node and capability contract first so video-specific inputs only activate for video.generate.
  const videoOutputNode = findVideoOutputNode(workflow);
  const imageOutputNode = findImageOutputNode(workflow);
  const capabilityContract: ExternalComfyCapabilityContract = preferredCapability
    ? normalizeComfyCapabilityContract(preferredCapability)
    : (videoOutputNode ? EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE : EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE);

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
  if (positiveCandidate && claimSlot(positiveCandidate.node.nodeId, positiveCandidate.input.key)) {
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
  if (negativeCandidate && claimSlot(negativeCandidate.node.nodeId, negativeCandidate.input.key)) {
    bindings.negative_prompt = {
      enabled: true,
      nodeId: negativeCandidate.node.nodeId,
      inputKey: negativeCandidate.input.key,
      randomizeWhenOmitted: false,
    };
  }

  // 2. Width & Height (EmptyLatent* first, else any node having both literal numeric width & height)
  const latentNode =
    workflow.nodes.find(
      (node) =>
        /latent|video/i.test(node.classType)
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
    if (claimSlot(latentNode.nodeId, 'width')) {
      bindings.width = {
        enabled: true,
        nodeId: latentNode.nodeId,
        inputKey: 'width',
        randomizeWhenOmitted: false,
      };
    }
    if (claimSlot(latentNode.nodeId, 'height')) {
      bindings.height = {
        enabled: true,
        nodeId: latentNode.nodeId,
        inputKey: 'height',
        randomizeWhenOmitted: false,
      };
    }
  }

  // 2b. Video timing inputs (frames / fps / duration_sec) for video.generate workflows
  if (capabilityContract === EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE) {
    const framesNode =
      workflow.nodes.find(
        (node) =>
          /latent|video|wan|mochi|hunyuan|ltx|cogvideo/i.test(node.classType)
          && Boolean(findLiteralInput(node, ['length', 'num_frames', 'frames', 'frame_count'], ['number'])),
      )
      ?? workflow.nodes.find((node) => Boolean(findLiteralInput(node, ['length', 'num_frames', 'frames', 'frame_count'], ['number'])))
      ?? null;
    if (framesNode) {
      const framesInput = findLiteralInput(framesNode, ['length', 'num_frames', 'frames', 'frame_count'], ['number']);
      if (framesInput && claimSlot(framesNode.nodeId, framesInput.key)) {
        bindings.frames = {
          enabled: true,
          nodeId: framesNode.nodeId,
          inputKey: framesInput.key,
          randomizeWhenOmitted: false,
        };
      }
    }

    const fpsNode =
      (videoOutputNode && findLiteralInput(videoOutputNode, ['fps', 'frame_rate'], ['number']) ? videoOutputNode : null)
      ?? workflow.nodes.find(
        (node) =>
          /video|webp|webm|gif/i.test(node.classType)
          && Boolean(findLiteralInput(node, ['fps', 'frame_rate'], ['number'])),
      )
      ?? workflow.nodes.find((node) => Boolean(findLiteralInput(node, ['fps', 'frame_rate'], ['number'])))
      ?? null;
    if (fpsNode) {
      const fpsInput = findLiteralInput(fpsNode, ['fps', 'frame_rate'], ['number']);
      if (fpsInput && claimSlot(fpsNode.nodeId, fpsInput.key)) {
        bindings.fps = {
          enabled: true,
          nodeId: fpsNode.nodeId,
          inputKey: fpsInput.key,
          randomizeWhenOmitted: false,
        };
      }
    }

    const durationNode =
      workflow.nodes.find((node) => Boolean(findLiteralInput(node, ['duration_sec', 'duration', 'seconds'], ['number'])))
      ?? null;
    if (durationNode) {
      const durationInput = findLiteralInput(durationNode, ['duration_sec', 'duration', 'seconds'], ['number']);
      if (durationInput && claimSlot(durationNode.nodeId, durationInput.key)) {
        bindings.duration_sec = {
          enabled: true,
          nodeId: durationNode.nodeId,
          inputKey: durationInput.key,
          randomizeWhenOmitted: false,
        };
      }
    }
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
    if (seedInput && claimSlot(seedNode.nodeId, seedInput.key)) {
      bindings.seed = {
        enabled: true,
        nodeId: seedNode.nodeId,
        inputKey: seedInput.key,
        randomizeWhenOmitted: true,
      };
    }
  }

  // 4. Canonical primary reference image (`reference.image.0` on LoadImage)
  const loadImageNode = workflow.nodes.find(
    (node) =>
      node.classType === 'LoadImage'
      && Boolean(findLiteralInput(node, ['image'], ['string'])),
  ) ?? null;
  if (loadImageNode && claimSlot(loadImageNode.nodeId, 'image')) {
    bindings['reference.image.0'] = {
      enabled: true,
      nodeId: loadImageNode.nodeId,
      inputKey: 'image',
      randomizeWhenOmitted: false,
    };
  }

  // 5. Output node & defaults matching the resolved capability contract
  if (capabilityContract === EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE) {
    const resolvedVideoNode = videoOutputNode ?? imageOutputNode;
    const videoDefaults = resolvedVideoNode
      ? inferVideoOutputDefaults(resolvedVideoNode)
      : comfyDefaultOutputForCapability(EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE);
    return {
      capabilityContract,
      inputBindings: bindings,
      outputBinding: {
        nodeId: resolvedVideoNode?.nodeId ?? '',
        outputKey: videoDefaults.outputKey,
        expectedMimeType: videoDefaults.expectedMimeType,
      },
    };
  }

  return {
    capabilityContract,
    inputBindings: bindings,
    outputBinding: {
      nodeId: imageOutputNode?.nodeId ?? '',
      outputKey: EXTERNAL_COMFY_DEFAULT_OUTPUT_KEY,
      expectedMimeType: EXTERNAL_COMFY_DEFAULT_EXPECTED_MIME,
    },
  };
}

const COMFY_SINGLETON_IMAGE_ROLES = new Set([
  'mask',
  'control',
  'markup',
  'first_frame',
  'last_frame',
]);

function classifyComfyMediaLogicalField(
  logicalField: string,
  valueType?: ExternalComfyValueType,
): { readonly role: string; readonly mediaKind: 'image' | 'video' | 'audio' } | null {
  const trimmed = logicalField.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('.');
  if (parts.length === 2 || parts.length === 3) {
    const [role, kind, ordinal] = parts;
    if (role === 'reference' && (kind === 'image' || kind === 'video' || kind === 'audio')) {
      if (ordinal === undefined || /^(0|[1-9][0-9]*)$/.test(ordinal)) {
        return { role, mediaKind: kind };
      }
    }
    if (role && COMFY_SINGLETON_IMAGE_ROLES.has(role) && kind === 'image') {
      if (ordinal === undefined || ordinal === '0') {
        return { role, mediaKind: 'image' };
      }
    }
  }
  if (valueType === ExternalComfyValueType.IMAGE_REF) {
    return { role: 'reference', mediaKind: 'image' };
  }
  if (valueType === ExternalComfyValueType.VIDEO_REF) {
    return { role: 'reference', mediaKind: 'video' };
  }
  if (valueType === ExternalComfyValueType.AUDIO_REF) {
    return { role: 'reference', mediaKind: 'audio' };
  }
  return null;
}

export function createDraftFromExternalTarget(target: ExternalTarget): ComfyTargetFormDraft {
  const capabilityContract = normalizeComfyCapabilityContract(target.capabilityContract);
  const base = createEmptyComfyTargetFormDraft(capabilityContract);
  const template = target.spec.oneofKind === 'comfyWorkflow' ? target.spec.comfyWorkflow : null;
  const inputBindings = createEmptyComfyInputBindings();
  const activeEditableFields = new Set<string>(comfyInputFieldsForCapability(capabilityContract));
  const claimedEditableFields = new Set<ExternalComfyLogicalInputField>();
  const preservedInputBindings: ExternalComfyInputBinding[] = [];

  if (template) {
    // First binding for an active form-editable field populates the form (retaining
    // its scalar constraints); canonical multi-slot / mask / control / frame / audio /
    // video bindings, same-name fan-out bindings, and non-editable bindings are
    // preserved losslessly.
    for (const binding of template.inputBindings) {
      const trimmedField = binding.logicalField.trim();
      if (
        activeEditableFields.has(trimmedField)
        && !claimedEditableFields.has(trimmedField as ExternalComfyLogicalInputField)
      ) {
        const field = trimmedField as ExternalComfyLogicalInputField;
        claimedEditableFields.add(field);
        inputBindings[field] = {
          enabled: true,
          nodeId: binding.nodeId,
          inputKey: binding.inputKey,
          randomizeWhenOmitted: binding.randomizeWhenOmitted,
          required: binding.required,
          ...(binding.minInt !== undefined ? { minInt: binding.minInt } : {}),
          ...(binding.maxInt !== undefined ? { maxInt: binding.maxInt } : {}),
          ...(binding.minFloat !== undefined ? { minFloat: binding.minFloat } : {}),
          ...(binding.maxFloat !== undefined ? { maxFloat: binding.maxFloat } : {}),
        };
      } else {
        preservedInputBindings.push({ ...binding });
      }
    }
  }

  const expectedSlot = comfyOutputSlotForCapability(capabilityContract);
  const defaultOutput = comfyDefaultOutputForCapability(capabilityContract);
  const primaryOutput =
    template?.outputBindings.find((item) => item.outputSlot === expectedSlot)
    ?? template?.outputBindings.find(
      (item) =>
        item.outputSlot === EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_VIDEO
        || item.outputSlot === EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE,
    )
    ?? template?.outputBindings[0]
    ?? null;
  const preservedOutputBindings = (template?.outputBindings ?? [])
    .filter((item) => item !== primaryOutput)
    .map((item) => ({ ...item }));

  return {
    ...base,
    targetId: target.targetId,
    displayName: target.displayName,
    capabilityContract,
    apiPromptJson: template?.apiPromptJson ?? '',
    inputBindings,
    preservedInputBindings,
    outputBinding: primaryOutput !== null
      ? {
          outputSlot: primaryOutput.outputSlot,
          nodeId: primaryOutput.nodeId,
          outputKey: primaryOutput.outputKey,
          expectedMimeType: primaryOutput.expectedMimeType,
          required: primaryOutput.required,
        }
      : {
          nodeId: '',
          outputKey: defaultOutput.outputKey,
          expectedMimeType: defaultOutput.expectedMimeType,
        },
    preservedOutputBindings,
  };
}

function activePreservedBindingsForDraft(
  draft: Pick<ComfyTargetFormDraft, 'inputBindings' | 'preservedInputBindings'> & { readonly capabilityContract?: string },
): readonly ExternalComfyInputBinding[] {
  const preserved = draft.preservedInputBindings ?? [];
  if (preserved.length === 0) return [];
  const activeEditableFields = new Set<string>(
    draft.capabilityContract
      ? comfyInputFieldsForCapability(draft.capabilityContract)
      : EXTERNAL_COMFY_INPUT_FIELDS,
  );
  return preserved.filter((binding) => {
    const field = binding.logicalField.trim();
    // If the user explicitly toggled off a form-editable field (e.g. reference.image.0),
    // drop its secondary fan-out copies too; canonical/unedited slots are always preserved.
    if (activeEditableFields.has(field)) {
      const formBinding = draft.inputBindings[field as ExternalComfyLogicalInputField];
      if (field !== 'prompt' && formBinding && !formBinding.enabled) {
        return false;
      }
    }
    return true;
  });
}

export function computeSupportedFeaturesForComfyDraft(
  draft: Pick<ComfyTargetFormDraft, 'inputBindings' | 'preservedInputBindings'> & { readonly capabilityContract?: string },
  preservedFeatures: readonly string[] = [],
): string[] {
  const next = new Set(
    preservedFeatures
      .map((feature) => feature.trim())
      .filter(
        (feature) =>
          feature
          && feature !== EXTERNAL_COMFY_FEATURE_INPUT_IMAGE
          && feature !== EXTERNAL_COMFY_FEATURE_INPUT_MASK,
      ),
  );
  let hasImageSlot = false;
  let hasMaskSlot = false;
  const reference = draft.inputBindings['reference.image.0'];
  if (reference.enabled && reference.nodeId.trim() && reference.inputKey.trim()) {
    hasImageSlot = true;
  }
  for (const binding of activePreservedBindingsForDraft(draft)) {
    if (!binding.nodeId.trim() || !binding.inputKey.trim()) continue;
    const classified = classifyComfyMediaLogicalField(binding.logicalField, binding.valueType);
    if (!classified) continue;
    if (classified.mediaKind === 'image') {
      hasImageSlot = true;
      if (classified.role === 'mask') {
        hasMaskSlot = true;
      }
    }
  }
  if (hasImageSlot) {
    next.add(EXTERNAL_COMFY_FEATURE_INPUT_IMAGE);
  }
  if (hasMaskSlot) {
    next.add(EXTERNAL_COMFY_FEATURE_INPUT_MASK);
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
  const isExistingTarget = input.draft.targetId.trim().length > 0;
  const capabilityContract = normalizeComfyCapabilityContract(input.draft.capabilityContract);
  const activeFields = comfyInputFieldsForCapability(capabilityContract);
  const defaultOutput = comfyDefaultOutputForCapability(capabilityContract);
  const nodeMap = new Map(workflow.nodes.map((node) => [node.nodeId, node]));
  const seenSlots = new Set<string>();
  const compiledInputs: ExternalComfyInputBinding[] = [];
  const activePreserved = activePreservedBindingsForDraft({
    capabilityContract,
    inputBindings: input.draft.inputBindings,
    preservedInputBindings: input.draft.preservedInputBindings,
  });
  const emittedPreserved = new Set<number>();

  const pushPreserved = (preserved: ExternalComfyInputBinding) => {
    const logicalField = preserved.logicalField.trim();
    const nodeId = preserved.nodeId.trim();
    const inputKey = preserved.inputKey.trim();
    if (!logicalField || !nodeId || !inputKey) {
      errors.push({
        code: !nodeId ? 'input_node_missing' : 'input_key_missing',
        field: logicalField || undefined,
        detail: logicalField || `${nodeId}.${inputKey}`,
      });
      return;
    }
    const node = nodeMap.get(nodeId);
    if (!node) {
      errors.push({ code: 'input_node_missing', field: logicalField, detail: `${logicalField}:${nodeId}` });
      return;
    }
    const slot = node.inputs.find((item) => item.key === inputKey);
    if (!slot) {
      errors.push({ code: 'input_key_missing', field: logicalField, detail: `${nodeId}.${inputKey}` });
      return;
    }
    if (slot.isLink) {
      errors.push({ code: 'input_slot_linked', field: logicalField, detail: `${nodeId}.${inputKey}` });
      return;
    }
    const slotSignature = `${nodeId}::${inputKey}`;
    if (seenSlots.has(slotSignature)) {
      errors.push({ code: 'duplicate_input_slot', field: logicalField, detail: `${nodeId}.${inputKey}` });
      return;
    }
    seenSlots.add(slotSignature);
    compiledInputs.push({
      ...preserved,
      logicalField,
      nodeId,
      inputKey,
      valueType: preserved.valueType,
      required: Boolean(preserved.required),
      randomizeWhenOmitted: Boolean(preserved.randomizeWhenOmitted),
    });
  };

  for (const field of activeFields) {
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
      required: isPrompt
        ? (isExistingTarget ? (binding.required ?? true) : true)
        : Boolean(binding.required),
      ...(binding.minInt !== undefined ? { minInt: binding.minInt } : {}),
      ...(binding.maxInt !== undefined ? { maxInt: binding.maxInt } : {}),
      ...(binding.minFloat !== undefined ? { minFloat: binding.minFloat } : {}),
      ...(binding.maxFloat !== undefined ? { maxFloat: binding.maxFloat } : {}),
      randomizeWhenOmitted: field === 'seed' ? Boolean(binding.randomizeWhenOmitted) : false,
    });

    for (let index = 0; index < activePreserved.length; index += 1) {
      const preserved = activePreserved[index]!;
      if (emittedPreserved.has(index) || preserved.logicalField.trim() !== field) continue;
      emittedPreserved.add(index);
      pushPreserved(preserved);
    }
  }

  for (let index = 0; index < activePreserved.length; index += 1) {
    if (emittedPreserved.has(index)) continue;
    pushPreserved(activePreserved[index]!);
  }

  const outputNodeId = input.draft.outputBinding.nodeId.trim();
  const outputKey = input.draft.outputBinding.outputKey.trim();
  const trimmedExpectedMimeType = input.draft.outputBinding.expectedMimeType.trim();
  const expectedMimeType = isExistingTarget
    ? trimmedExpectedMimeType
    : (trimmedExpectedMimeType || defaultOutput.expectedMimeType);

  if (!outputNodeId) {
    errors.push({ code: 'output_node_required', field: 'outputBinding' });
  } else if (!nodeMap.has(outputNodeId)) {
    errors.push({ code: 'output_node_missing', field: 'outputBinding', detail: outputNodeId });
  }
  if (!outputKey) {
    errors.push({ code: 'output_key_required', field: 'outputBinding' });
  }

  const primaryOutputSlot = (isExistingTarget ? input.draft.outputBinding.outputSlot?.trim() : '')
    || comfyOutputSlotForCapability(capabilityContract);
  const compiledOutputs: ExternalComfyOutputBinding[] = [
    {
      outputSlot: primaryOutputSlot,
      nodeId: outputNodeId,
      outputKey,
      expectedMimeType,
      required: input.draft.outputBinding.required ?? true,
    },
  ];
  for (const preservedOutput of input.draft.preservedOutputBindings ?? []) {
    const slot = preservedOutput.outputSlot.trim();
    const preservedNodeId = preservedOutput.nodeId.trim();
    const preservedKey = preservedOutput.outputKey.trim();
    if (!slot || slot === primaryOutputSlot) continue;
    if (!preservedNodeId) {
      errors.push({ code: 'output_node_required', field: slot });
      continue;
    }
    if (!nodeMap.has(preservedNodeId)) {
      errors.push({ code: 'output_node_missing', field: slot, detail: preservedNodeId });
      continue;
    }
    if (!preservedKey) {
      errors.push({ code: 'output_key_required', field: slot });
      continue;
    }
    compiledOutputs.push({
      ...preservedOutput,
      outputSlot: slot,
      nodeId: preservedNodeId,
      outputKey: preservedKey,
      expectedMimeType: preservedOutput.expectedMimeType.trim(),
      required: Boolean(preservedOutput.required),
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const supportedFeatures = computeSupportedFeaturesForComfyDraft(
    input.draft,
    input.preservedFeatures,
  );

  const request: SaveExternalTargetRequest = {
    executorId: input.executorId,
    targetId: input.draft.targetId.trim(),
    displayName,
    capabilityContract,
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
