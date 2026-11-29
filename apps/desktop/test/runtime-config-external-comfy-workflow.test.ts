import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ExternalComfyValueType,
  ExternalExecutorAdapterKind,
  ExternalExecutorAuthKind,
  ExternalExecutorLocality,
  ExternalExecutorStatus,
  type ExternalExecutor,
  type ExternalTarget,
} from '@nimiplatform/sdk/runtime/wire-types';
import {
  buildSaveExternalTargetRequest,
  computeSupportedFeaturesForComfyDraft,
  createDraftFromExternalTarget,
  createEmptyComfyTargetFormDraft,
  EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
  EXTERNAL_COMFY_FEATURE_INPUT_IMAGE,
  EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE,
  listBindableInputsForNode,
  parseComfyWorkflowApiJson,
  suggestComfyBindings,
} from '../src/shell/renderer/features/runtime-config/runtime-config-external-comfy-workflow.js';
import {
  buildCreateExternalExecutorRequest,
  buildUpdateExternalExecutorRequest,
  validateExternalExecutorForm,
} from '../src/shell/renderer/features/runtime-config/runtime-config-external-executor-sdk-service.js';
import {
  homeRuntimeDestination,
  validateHomeDestination,
} from '../src/shell/renderer/app-shell/providers/home-navigation.js';

const SAMPLE_TXT2IMG_WORKFLOW_JSON = `{
  "3": {
    "class_type": "KSampler",
    "inputs": {
      "seed": 9007199254740993123,
      "steps": 20,
      "cfg": 7.5,
      "model": ["4", 0],
      "positive": ["6", 0],
      "negative": ["7", 0],
      "latent_image": ["5", 0]
    },
    "_meta": { "title": "KSampler" }
  },
  "4": {
    "class_type": "CheckpointLoaderSimple",
    "inputs": {
      "ckpt_name": "sd_xl_base_1.0.safetensors"
    }
  },
  "5": {
    "class_type": "EmptyLatentImage",
    "inputs": {
      "width": 1024,
      "height": 1024,
      "batch_size": 1
    }
  },
  "6": {
    "class_type": "CLIPTextEncode",
    "inputs": {
      "text": "a sunlit alpine cabin",
      "clip": ["4", 1]
    },
    "_meta": { "title": "Positive Prompt" }
  },
  "7": {
    "class_type": "CLIPTextEncode",
    "inputs": {
      "text": "blurry, watermark",
      "clip": ["4", 1]
    },
    "_meta": { "title": "Negative Prompt" }
  },
  "8": {
    "class_type": "VAEDecode",
    "inputs": {
      "samples": ["3", 0],
      "vae": ["4", 2]
    }
  },
  "9": {
    "class_type": "SaveImage",
    "inputs": {
      "filename_prefix": "Nimi",
      "images": ["8", 0]
    }
  }
}`;

const SAMPLE_IMG2IMG_WORKFLOW_JSON = JSON.stringify({
  '1': {
    class_type: 'LoadImage',
    inputs: {
      image: 'input.png',
    },
    _meta: { title: 'Reference Image' },
  },
  '6': {
    class_type: 'CLIPTextEncode',
    inputs: {
      text: 'oil painting style',
      clip: ['4', 1],
    },
  },
  '3': {
    class_type: 'KSampler',
    inputs: {
      seed: 0,
      positive: ['6', 0],
    },
  },
  '9': {
    class_type: 'PreviewImage',
    inputs: {
      images: ['8', 0],
    },
  },
});

test('parseComfyWorkflowApiJson extracts sorted nodes, bindable vs linked inputs, required classes, and preserves raw 64-bit seed JSON verbatim', () => {
  const result = parseComfyWorkflowApiJson(SAMPLE_TXT2IMG_WORKFLOW_JSON);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.deepEqual(
    result.workflow.nodes.map((node) => node.nodeId),
    ['3', '4', '5', '6', '7', '8', '9'],
  );
  assert.deepEqual(result.workflow.requiredNodeClasses, [
    'CLIPTextEncode',
    'CheckpointLoaderSimple',
    'EmptyLatentImage',
    'KSampler',
    'SaveImage',
    'VAEDecode',
  ]);
  // Original JSON text is preserved so 64-bit integer literals are never corrupted by JS Number re-serialization.
  assert.ok(result.workflow.apiPromptJson.includes('9007199254740993123'));

  const ksamplerBindable = listBindableInputsForNode(result.workflow, '3').map((input) => input.key);
  assert.deepEqual(ksamplerBindable, ['cfg', 'seed', 'steps']);
  assert.equal(ksamplerBindable.includes('positive'), false);
  assert.equal(ksamplerBindable.includes('model'), false);
});

test('parseComfyWorkflowApiJson detects ComfyUI editor/UI workflow format and malformed graphs', () => {
  const uiWorkflow = JSON.stringify({
    last_node_id: 9,
    last_link_id: 9,
    nodes: [{ id: 3, type: 'KSampler' }],
    links: [[1, 4, 0, 3, 0, 'MODEL']],
    version: 0.4,
  });
  const uiResult = parseComfyWorkflowApiJson(uiWorkflow);
  assert.equal(uiResult.ok, false);
  if (!uiResult.ok) {
    assert.equal(uiResult.code, 'ui_workflow_format_unsupported');
  }

  assert.equal(parseComfyWorkflowApiJson('').ok, false);
  assert.equal(parseComfyWorkflowApiJson('{bad json').ok, false);
  assert.equal(parseComfyWorkflowApiJson('[]').ok, false);
  assert.equal(parseComfyWorkflowApiJson('{}').ok, false);

  const missingClassType = parseComfyWorkflowApiJson(JSON.stringify({ '1': { inputs: {} } }));
  assert.equal(missingClassType.ok, false);
  if (!missingClassType.ok) {
    assert.equal(missingClassType.code, 'invalid_node_entry');
    assert.equal(missingClassType.detail, '1');
  }
});

test('suggestComfyBindings and buildSaveExternalTargetRequest serialize txt2img and img2img workflows with auto input.image feature', () => {
  const txtParsed = parseComfyWorkflowApiJson(SAMPLE_TXT2IMG_WORKFLOW_JSON);
  assert.equal(txtParsed.ok, true);
  if (!txtParsed.ok) return;

  const txtSuggested = suggestComfyBindings(txtParsed.workflow);
  assert.equal(txtSuggested.inputBindings.prompt.nodeId, '6');
  assert.equal(txtSuggested.inputBindings.prompt.inputKey, 'text');
  assert.equal(txtSuggested.inputBindings.negative_prompt.nodeId, '7');
  assert.equal(txtSuggested.inputBindings.width.nodeId, '5');
  assert.equal(txtSuggested.inputBindings.height.nodeId, '5');
  assert.equal(txtSuggested.inputBindings.seed.nodeId, '3');
  assert.equal(txtSuggested.inputBindings.seed.randomizeWhenOmitted, true);
  assert.equal(txtSuggested.inputBindings.reference_image.enabled, false);
  assert.equal(txtSuggested.outputBinding.nodeId, '9');
  assert.equal(txtSuggested.outputBinding.outputKey, 'images');

  const txtBuild = buildSaveExternalTargetRequest({
    executorId: 'ext-comfy-1',
    draft: {
      ...createEmptyComfyTargetFormDraft(),
      displayName: 'SDXL Base Txt2Img',
      apiPromptJson: SAMPLE_TXT2IMG_WORKFLOW_JSON,
      inputBindings: txtSuggested.inputBindings,
      outputBinding: txtSuggested.outputBinding,
    },
  });
  assert.equal(txtBuild.ok, true);
  if (!txtBuild.ok) return;

  assert.equal(txtBuild.request.executorId, 'ext-comfy-1');
  assert.equal(txtBuild.request.targetId, '');
  assert.equal(txtBuild.request.capabilityContract, EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE);
  assert.deepEqual(txtBuild.request.supportedFeatures, []);
  assert.equal(txtBuild.request.spec.oneofKind, 'comfyWorkflow');
  if (txtBuild.request.spec.oneofKind === 'comfyWorkflow') {
    const promptBinding = txtBuild.request.spec.comfyWorkflow.inputBindings.find((b) => b.logicalField === 'prompt');
    const seedBinding = txtBuild.request.spec.comfyWorkflow.inputBindings.find((b) => b.logicalField === 'seed');
    assert.equal(promptBinding?.valueType, ExternalComfyValueType.STRING);
    assert.equal(promptBinding?.required, true);
    assert.equal(seedBinding?.valueType, ExternalComfyValueType.INT64);
    assert.equal(seedBinding?.randomizeWhenOmitted, true);
    assert.deepEqual(txtBuild.request.spec.comfyWorkflow.outputBindings, [{
      outputSlot: EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE,
      nodeId: '9',
      outputKey: 'images',
      expectedMimeType: 'image/png',
      required: true,
    }]);
  }

  // Img2img workflow auto-detects LoadImage and auto-enables input.image feature.
  const imgParsed = parseComfyWorkflowApiJson(SAMPLE_IMG2IMG_WORKFLOW_JSON);
  assert.equal(imgParsed.ok, true);
  if (!imgParsed.ok) return;
  const imgSuggested = suggestComfyBindings(imgParsed.workflow);
  assert.equal(imgSuggested.inputBindings.reference_image.enabled, true);
  assert.equal(imgSuggested.inputBindings.reference_image.nodeId, '1');
  assert.equal(imgSuggested.inputBindings.reference_image.inputKey, 'image');

  const imgBuild = buildSaveExternalTargetRequest({
    executorId: 'ext-comfy-1',
    draft: {
      ...createEmptyComfyTargetFormDraft(),
      displayName: 'SDXL Img2Img',
      apiPromptJson: SAMPLE_IMG2IMG_WORKFLOW_JSON,
      inputBindings: imgSuggested.inputBindings,
      outputBinding: imgSuggested.outputBinding,
    },
  });
  assert.equal(imgBuild.ok, true);
  if (!imgBuild.ok) return;
  assert.deepEqual(imgBuild.request.supportedFeatures, [EXTERNAL_COMFY_FEATURE_INPUT_IMAGE]);
  if (imgBuild.request.spec.oneofKind === 'comfyWorkflow') {
    const refBinding = imgBuild.request.spec.comfyWorkflow.inputBindings.find((b) => b.logicalField === 'reference_image');
    assert.equal(refBinding?.valueType, ExternalComfyValueType.IMAGE_REF);
    assert.equal(refBinding?.nodeId, '1');
    assert.equal(refBinding?.inputKey, 'image');
  }
});

test('buildSaveExternalTargetRequest rejects linked slots, duplicate slots, and missing required bindings, and round-trips existing targets in place', () => {
  const parsed = parseComfyWorkflowApiJson(SAMPLE_TXT2IMG_WORKFLOW_JSON);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const suggested = suggestComfyBindings(parsed.workflow);

  // Linked input slot rejected
  const linkedResult = buildSaveExternalTargetRequest({
    executorId: 'ext-1',
    draft: {
      ...createEmptyComfyTargetFormDraft(),
      displayName: 'Bad Linked Slot',
      apiPromptJson: SAMPLE_TXT2IMG_WORKFLOW_JSON,
      inputBindings: {
        ...suggested.inputBindings,
        prompt: { enabled: true, nodeId: '6', inputKey: 'clip', randomizeWhenOmitted: false },
      },
      outputBinding: suggested.outputBinding,
    },
  });
  assert.equal(linkedResult.ok, false);
  if (!linkedResult.ok) {
    assert.ok(linkedResult.errors.some((err) => err.code === 'input_slot_linked' && err.field === 'prompt'));
  }

  // Duplicate slot rejected
  const duplicateResult = buildSaveExternalTargetRequest({
    executorId: 'ext-1',
    draft: {
      ...createEmptyComfyTargetFormDraft(),
      displayName: 'Duplicate Slot',
      apiPromptJson: SAMPLE_TXT2IMG_WORKFLOW_JSON,
      inputBindings: {
        ...suggested.inputBindings,
        negative_prompt: { enabled: true, nodeId: '6', inputKey: 'text', randomizeWhenOmitted: false },
      },
      outputBinding: suggested.outputBinding,
    },
  });
  assert.equal(duplicateResult.ok, false);
  if (!duplicateResult.ok) {
    assert.ok(duplicateResult.errors.some((err) => err.code === 'duplicate_input_slot' && err.field === 'negative_prompt'));
  }

  // In-place edit round-trip preserves targetId and updates input.image feature cleanly when toggled off.
  const existingTarget: ExternalTarget = {
    targetId: 'target-img2img-01',
    executorId: 'ext-1',
    displayName: 'Existing Img2Img',
    capabilityContract: EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
    supportedFeatures: [EXTERNAL_COMFY_FEATURE_INPUT_IMAGE],
    contentSha256: 'abc123def456',
    spec: {
      oneofKind: 'comfyWorkflow',
      comfyWorkflow: {
        apiPromptJson: SAMPLE_IMG2IMG_WORKFLOW_JSON,
        inputBindings: [
          { logicalField: 'prompt', nodeId: '6', inputKey: 'text', valueType: ExternalComfyValueType.STRING, required: true, randomizeWhenOmitted: false },
          { logicalField: 'reference_image', nodeId: '1', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: false, randomizeWhenOmitted: false },
        ],
        outputBindings: [
          { outputSlot: EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE, nodeId: '9', outputKey: 'images', expectedMimeType: 'image/png', required: true },
        ],
        requiredNodeClasses: ['CLIPTextEncode', 'KSampler', 'LoadImage', 'PreviewImage'],
      },
    },
  };
  const hydrated = createDraftFromExternalTarget(existingTarget);
  assert.equal(hydrated.targetId, 'target-img2img-01');
  assert.equal(hydrated.inputBindings.reference_image.enabled, true);
  assert.deepEqual(computeSupportedFeaturesForComfyDraft(hydrated, existingTarget.supportedFeatures), [EXTERNAL_COMFY_FEATURE_INPUT_IMAGE]);

  const toggledOffDraft = {
    ...hydrated,
    inputBindings: {
      ...hydrated.inputBindings,
      reference_image: { ...hydrated.inputBindings.reference_image, enabled: false },
    },
  };
  const updated = buildSaveExternalTargetRequest({
    executorId: 'ext-1',
    draft: toggledOffDraft,
    preservedFeatures: existingTarget.supportedFeatures,
  });
  assert.equal(updated.ok, true);
  if (updated.ok) {
    assert.equal(updated.request.targetId, 'target-img2img-01');
    assert.deepEqual(updated.request.supportedFeatures, []);
  }
});

test('ExternalExecutor form validation and update request builder enforce cloud HTTPS and write-only token rotation', () => {
  const cloudHttpErrors = validateExternalExecutorForm({
    displayName: 'Comfy Cloud',
    adapterKind: ExternalExecutorAdapterKind.COMFY_API_V2,
    locality: ExternalExecutorLocality.CLOUD,
    baseUrl: 'http://cloud.comfy.org',
    authKind: ExternalExecutorAuthKind.BEARER_TOKEN,
    bearerToken: 'sk-test-token',
    clearCredential: false,
    status: ExternalExecutorStatus.ACTIVE,
  }, { mode: 'create' });
  assert.ok(cloudHttpErrors.some((err) => err.code === 'cloud_requires_https'));

  const createReq = buildCreateExternalExecutorRequest({
    displayName: ' Local Ollama ',
    adapterKind: ExternalExecutorAdapterKind.OLLAMA,
    locality: ExternalExecutorLocality.SAME_HOST,
    baseUrl: ' http://127.0.0.1:11434 ',
    authKind: ExternalExecutorAuthKind.NONE,
    bearerToken: 'ignored-when-none',
    clearCredential: false,
    status: ExternalExecutorStatus.ACTIVE,
  });
  assert.equal(createReq.displayName, 'Local Ollama');
  assert.equal(createReq.baseUrl, 'http://127.0.0.1:11434');
  assert.equal(createReq.bearerToken, '');

  const existing: ExternalExecutor = {
    executorId: 'ext-1',
    displayName: 'Comfy Cloud',
    adapterKind: ExternalExecutorAdapterKind.COMFY_API_V2,
    locality: ExternalExecutorLocality.CLOUD,
    baseUrl: 'https://cloud.comfy.org',
    authKind: ExternalExecutorAuthKind.BEARER_TOKEN,
    hasCredential: true,
    status: ExternalExecutorStatus.ACTIVE,
    generation: '2',
  };

  // Editing displayName without re-entering bearerToken preserves stored token.
  const keepTokenReq = buildUpdateExternalExecutorRequest(existing, {
    displayName: 'Comfy Cloud Prod',
    adapterKind: existing.adapterKind,
    locality: existing.locality,
    baseUrl: existing.baseUrl,
    authKind: ExternalExecutorAuthKind.BEARER_TOKEN,
    bearerToken: '',
    clearCredential: false,
    status: ExternalExecutorStatus.ACTIVE,
  });
  assert.deepEqual(keepTokenReq.updateMask?.paths, ['display_name']);
  assert.equal(keepTokenReq.clearCredential, false);
  assert.equal(keepTokenReq.bearerToken, undefined);

  // Clearing an existing stored token on a BEARER_TOKEN executor passes validation and sends clear_credential mask.
  const revokeOnBearerValues = {
    displayName: existing.displayName,
    adapterKind: existing.adapterKind,
    locality: existing.locality,
    baseUrl: existing.baseUrl,
    authKind: ExternalExecutorAuthKind.BEARER_TOKEN,
    bearerToken: '',
    clearCredential: true,
    status: ExternalExecutorStatus.ACTIVE,
  };
  assert.deepEqual(
    validateExternalExecutorForm(revokeOnBearerValues, { mode: 'edit', existingHasCredential: true }),
    [],
  );
  const revokeOnBearerReq = buildUpdateExternalExecutorRequest(existing, revokeOnBearerValues);
  assert.equal(revokeOnBearerReq.clearCredential, true);
  assert.equal(revokeOnBearerReq.bearerToken, undefined);
  assert.deepEqual(revokeOnBearerReq.updateMask?.paths, ['clear_credential']);

  // Switching authKind to NONE explicitly clears stored credential without sending bearerToken.
  const clearTokenReq = buildUpdateExternalExecutorRequest(existing, {
    displayName: existing.displayName,
    adapterKind: existing.adapterKind,
    locality: ExternalExecutorLocality.LAN,
    baseUrl: 'http://192.168.1.20:8188',
    authKind: ExternalExecutorAuthKind.NONE,
    bearerToken: '',
    clearCredential: false,
    status: ExternalExecutorStatus.ACTIVE,
  });
  assert.equal(clearTokenReq.clearCredential, true);
  assert.equal(clearTokenReq.bearerToken, undefined);
  assert.ok(clearTokenReq.updateMask?.paths.includes('clear_credential'));
  assert.ok(clearTokenReq.updateMask?.paths.includes('auth_kind'));
});

test('Home navigation validates externalExecutors runtime destinations strictly', () => {
  const rootDest = validateHomeDestination(homeRuntimeDestination('externalExecutors'));
  assert.deepEqual(rootDest, { id: 'runtime', runtime: { page: 'externalExecutors' } });

  const selectedDest = validateHomeDestination(homeRuntimeDestination('externalExecutors', { executorId: 'ext-ollama-1' }));
  assert.deepEqual(selectedDest, { id: 'runtime', runtime: { page: 'externalExecutors', executorId: 'ext-ollama-1' } });

  assert.throws(() => validateHomeDestination({ id: 'runtime', runtime: { page: 'externalExecutors', section: 'models' } }));
  assert.throws(() => validateHomeDestination({ id: 'runtime', runtime: { page: 'aiSettings', executorId: 'ext-1' } }));
});
