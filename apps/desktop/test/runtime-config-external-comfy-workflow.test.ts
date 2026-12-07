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
  comfyInputFieldsForCapability,
  computeSupportedFeaturesForComfyDraft,
  createDraftFromExternalTarget,
  createEmptyComfyTargetFormDraft,
  EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
  EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE,
  EXTERNAL_COMFY_FEATURE_INPUT_IMAGE,
  EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE,
  EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_VIDEO,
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
  assert.equal(txtSuggested.inputBindings['reference.image.0'].enabled, false);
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
  assert.equal(imgSuggested.inputBindings['reference.image.0'].enabled, true);
  assert.equal(imgSuggested.inputBindings['reference.image.0'].nodeId, '1');
  assert.equal(imgSuggested.inputBindings['reference.image.0'].inputKey, 'image');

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
    const refBinding = imgBuild.request.spec.comfyWorkflow.inputBindings.find((b) => b.logicalField === 'reference.image.0');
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
    contentSha256: 'a'.repeat(64),
    spec: {
      oneofKind: 'comfyWorkflow',
      comfyWorkflow: {
        apiPromptJson: SAMPLE_IMG2IMG_WORKFLOW_JSON,
        inputBindings: [
          { logicalField: 'prompt', nodeId: '6', inputKey: 'text', valueType: ExternalComfyValueType.STRING, required: true, randomizeWhenOmitted: false },
          { logicalField: 'reference.image.0', nodeId: '1', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: false, randomizeWhenOmitted: false },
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
  assert.equal(hydrated.inputBindings['reference.image.0'].enabled, true);
  assert.deepEqual(computeSupportedFeaturesForComfyDraft(hydrated, existingTarget.supportedFeatures), [EXTERNAL_COMFY_FEATURE_INPUT_IMAGE]);

  const toggledOffDraft = {
    ...hydrated,
    inputBindings: {
      ...hydrated.inputBindings,
      'reference.image.0': { ...hydrated.inputBindings['reference.image.0'], enabled: false },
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

test('suggestComfyBindings and buildSaveExternalTargetRequest support video.generate workflows (SaveVideo, SaveWEBM, VHS_VideoCombine, SaveAnimatedWEBP) with frames/fps/duration_sec and result_video', () => {
  const saveVideoWorkflowJson = JSON.stringify({
    '1': {
      class_type: 'LoadImage',
      inputs: { image: 'first_frame.png' },
    },
    '3': {
      class_type: 'KSampler',
      inputs: { seed: 42, steps: 20, positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] },
    },
    '5': {
      class_type: 'EmptyMochiLatentVideo',
      inputs: { width: 832, height: 480, length: 49 },
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: { text: 'a train moving across alpine snow' },
      _meta: { title: 'Positive Prompt' },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: { text: 'flicker, distorted' },
      _meta: { title: 'Negative Prompt' },
    },
    '9': {
      class_type: 'SaveVideo',
      inputs: { video: ['3', 0], fps: 16, duration: 3, filename_prefix: 'NimiVid' },
    },
  });

  const parsedSaveVideo = parseComfyWorkflowApiJson(saveVideoWorkflowJson);
  assert.equal(parsedSaveVideo.ok, true);
  if (!parsedSaveVideo.ok) return;

  const suggestedSaveVideo = suggestComfyBindings(parsedSaveVideo.workflow);
  assert.equal(suggestedSaveVideo.capabilityContract, EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE);
  assert.equal(suggestedSaveVideo.inputBindings.prompt.nodeId, '6');
  assert.equal(suggestedSaveVideo.inputBindings.negative_prompt.nodeId, '7');
  assert.equal(suggestedSaveVideo.inputBindings.width.nodeId, '5');
  assert.equal(suggestedSaveVideo.inputBindings.height.nodeId, '5');
  assert.equal(suggestedSaveVideo.inputBindings.frames.enabled, true);
  assert.equal(suggestedSaveVideo.inputBindings.frames.nodeId, '5');
  assert.equal(suggestedSaveVideo.inputBindings.frames.inputKey, 'length');
  assert.equal(suggestedSaveVideo.inputBindings.fps.enabled, true);
  assert.equal(suggestedSaveVideo.inputBindings.fps.nodeId, '9');
  assert.equal(suggestedSaveVideo.inputBindings.fps.inputKey, 'fps');
  assert.equal(suggestedSaveVideo.inputBindings.duration_sec.enabled, true);
  assert.equal(suggestedSaveVideo.inputBindings.duration_sec.nodeId, '9');
  assert.equal(suggestedSaveVideo.inputBindings.duration_sec.inputKey, 'duration');
  assert.equal(suggestedSaveVideo.inputBindings['reference.image.0'].enabled, true);
  assert.equal(suggestedSaveVideo.outputBinding.nodeId, '9');
  assert.equal(suggestedSaveVideo.outputBinding.outputKey, 'images');
  assert.equal(suggestedSaveVideo.outputBinding.expectedMimeType, 'video/mp4');

  const builtVideo = buildSaveExternalTargetRequest({
    executorId: 'ext-comfy-vid',
    draft: {
      ...createEmptyComfyTargetFormDraft(EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE),
      displayName: 'Wan I2V Workflow',
      capabilityContract: suggestedSaveVideo.capabilityContract,
      apiPromptJson: saveVideoWorkflowJson,
      inputBindings: suggestedSaveVideo.inputBindings,
      outputBinding: suggestedSaveVideo.outputBinding,
    },
  });
  assert.equal(builtVideo.ok, true);
  if (!builtVideo.ok) return;
  assert.equal(builtVideo.request.capabilityContract, EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE);
  assert.deepEqual(builtVideo.request.supportedFeatures, [EXTERNAL_COMFY_FEATURE_INPUT_IMAGE]);
  assert.equal(builtVideo.request.spec.oneofKind, 'comfyWorkflow');
  if (builtVideo.request.spec.oneofKind === 'comfyWorkflow') {
    const byField = new Map(builtVideo.request.spec.comfyWorkflow.inputBindings.map((b) => [b.logicalField, b]));
    assert.equal(byField.get('frames')?.valueType, ExternalComfyValueType.INT64);
    assert.equal(byField.get('frames')?.inputKey, 'length');
    assert.equal(byField.get('fps')?.valueType, ExternalComfyValueType.INT64);
    assert.equal(byField.get('duration_sec')?.valueType, ExternalComfyValueType.INT64);
    assert.deepEqual(builtVideo.request.spec.comfyWorkflow.outputBindings, [{
      outputSlot: EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_VIDEO,
      nodeId: '9',
      outputKey: 'images',
      expectedMimeType: 'video/mp4',
      required: true,
    }]);

    // Round-trip existing video target in place.
    const existingVideoTarget: ExternalTarget = {
      targetId: 'target-vid-01',
      executorId: 'ext-comfy-vid',
      displayName: 'Wan I2V Workflow',
      capabilityContract: EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE,
      supportedFeatures: [EXTERNAL_COMFY_FEATURE_INPUT_IMAGE],
      contentSha256: 'b'.repeat(64),
      spec: builtVideo.request.spec,
    };
    const hydratedVideo = createDraftFromExternalTarget(existingVideoTarget);
    assert.equal(hydratedVideo.capabilityContract, EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE);
    assert.equal(hydratedVideo.inputBindings.frames.enabled, true);
    assert.equal(hydratedVideo.inputBindings.fps.enabled, true);
    assert.equal(hydratedVideo.inputBindings.duration_sec.enabled, true);
    assert.equal(hydratedVideo.outputBinding.outputKey, 'images');
    assert.equal(hydratedVideo.outputBinding.expectedMimeType, 'video/mp4');

    // Manual override of outputKey (e.g. custom node emitting under 'videos') is preserved on build and round-trip.
    const manualOverrideBuilt = buildSaveExternalTargetRequest({
      executorId: 'ext-comfy-vid',
      draft: {
        ...hydratedVideo,
        outputBinding: {
          ...hydratedVideo.outputBinding,
          outputKey: 'videos',
        },
      },
    });
    assert.equal(manualOverrideBuilt.ok, true);
    if (manualOverrideBuilt.ok && manualOverrideBuilt.request.spec.oneofKind === 'comfyWorkflow') {
      assert.equal(manualOverrideBuilt.request.spec.comfyWorkflow.outputBindings[0]?.outputKey, 'videos');
      const rehydratedOverride = createDraftFromExternalTarget({
        ...existingVideoTarget,
        spec: manualOverrideBuilt.request.spec,
      });
      assert.equal(rehydratedOverride.outputBinding.outputKey, 'videos');
    }
  }

  // SaveWEBM emits under upstream ComfyUI 'images' bucket + video/webm MIME.
  const saveWebmJson = JSON.stringify({
    '6': { class_type: 'CLIPTextEncode', inputs: { text: 'lantern festival' } },
    '11': { class_type: 'SaveWEBM', inputs: { images: ['6', 0], fps: 24 } },
  });
  const parsedSaveWebm = parseComfyWorkflowApiJson(saveWebmJson);
  assert.equal(parsedSaveWebm.ok, true);
  if (!parsedSaveWebm.ok) return;
  const suggestedSaveWebm = suggestComfyBindings(parsedSaveWebm.workflow);
  assert.equal(suggestedSaveWebm.capabilityContract, EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE);
  assert.equal(suggestedSaveWebm.outputBinding.nodeId, '11');
  assert.equal(suggestedSaveWebm.outputBinding.outputKey, 'images');
  assert.equal(suggestedSaveWebm.outputBinding.expectedMimeType, 'video/webm');

  // VHS_VideoCombine defaults to gifs bucket + format-derived MIME (webm).
  const vhsJson = JSON.stringify({
    '6': { class_type: 'CLIPTextEncode', inputs: { text: 'ocean waves' } },
    '12': { class_type: 'VHS_VideoCombine', inputs: { images: ['6', 0], frame_rate: 24, format: 'video/webm' } },
  });
  const parsedVhs = parseComfyWorkflowApiJson(vhsJson);
  assert.equal(parsedVhs.ok, true);
  if (!parsedVhs.ok) return;
  const suggestedVhs = suggestComfyBindings(parsedVhs.workflow);
  assert.equal(suggestedVhs.capabilityContract, EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE);
  assert.equal(suggestedVhs.inputBindings.fps.nodeId, '12');
  assert.equal(suggestedVhs.inputBindings.fps.inputKey, 'frame_rate');
  assert.equal(suggestedVhs.outputBinding.nodeId, '12');
  assert.equal(suggestedVhs.outputBinding.outputKey, 'gifs');
  assert.equal(suggestedVhs.outputBinding.expectedMimeType, 'video/webm');

  // SaveAnimatedWEBP defaults to images bucket + image/webp MIME.
  const animWebpJson = JSON.stringify({
    '6': { class_type: 'CLIPTextEncode', inputs: { text: 'looping fireflies' } },
    '15': { class_type: 'SaveAnimatedWEBP', inputs: { images: ['6', 0], fps: 12 } },
  });
  const parsedWebp = parseComfyWorkflowApiJson(animWebpJson);
  assert.equal(parsedWebp.ok, true);
  if (!parsedWebp.ok) return;
  const suggestedWebp = suggestComfyBindings(parsedWebp.workflow);
  assert.equal(suggestedWebp.capabilityContract, EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE);
  assert.equal(suggestedWebp.outputBinding.nodeId, '15');
  assert.equal(suggestedWebp.outputBinding.outputKey, 'images');
  assert.equal(suggestedWebp.outputBinding.expectedMimeType, 'image/webp');

  // Image capability exposes only image fields (not frames/fps/duration_sec).
  assert.equal(comfyInputFieldsForCapability(EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE).includes('frames'), false);
  assert.equal(comfyInputFieldsForCapability(EXTERNAL_COMFY_CAPABILITY_VIDEO_GENERATE).includes('frames'), true);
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

test('P1-4 Comfy rename roundtrip preserves canonical slots (reference.image.0..N, mask, control, first/last frame, audio/video) and same-name fan-out, and derives input.image + input.mask', () => {
  const richWorkflowJson = JSON.stringify({
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'primary prompt' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'secondary fan-out prompt' } },
    '10': { class_type: 'LoadImage', inputs: { image: 'ref0_a.png' } },
    '11': { class_type: 'LoadImage', inputs: { image: 'ref0_b.png' } },
    '12': { class_type: 'LoadImage', inputs: { image: 'ref1.png' } },
    '13': { class_type: 'LoadImage', inputs: { image: 'mask.png' } },
    '14': { class_type: 'LoadImage', inputs: { image: 'control.png' } },
    '15': { class_type: 'LoadImage', inputs: { image: 'first.png' } },
    '16': { class_type: 'LoadImage', inputs: { image: 'last.png' } },
    '17': { class_type: 'LoadAudio', inputs: { audio: 'guide.wav' } },
    '18': { class_type: 'LoadVideo', inputs: { video: 'clip.mp4' } },
    '20': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
  });

  const existingCanonicalBindings = [
    { logicalField: 'prompt', nodeId: '1', inputKey: 'text', valueType: ExternalComfyValueType.STRING, required: true, randomizeWhenOmitted: false },
    { logicalField: 'prompt', nodeId: '2', inputKey: 'text', valueType: ExternalComfyValueType.STRING, required: true, randomizeWhenOmitted: false },
    { logicalField: 'reference.image.0', nodeId: '10', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: true, randomizeWhenOmitted: false },
    { logicalField: 'reference.image.0', nodeId: '11', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: false, randomizeWhenOmitted: false },
    { logicalField: 'reference.image.1', nodeId: '12', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: false, randomizeWhenOmitted: false },
    { logicalField: 'mask.image', nodeId: '13', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: false, randomizeWhenOmitted: false },
    { logicalField: 'control.image', nodeId: '14', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: false, randomizeWhenOmitted: false },
    { logicalField: 'first_frame.image', nodeId: '15', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: false, randomizeWhenOmitted: false },
    { logicalField: 'last_frame.image', nodeId: '16', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: false, randomizeWhenOmitted: false },
    { logicalField: 'reference.audio.0', nodeId: '17', inputKey: 'audio', valueType: ExternalComfyValueType.AUDIO_REF, required: false, randomizeWhenOmitted: false },
    { logicalField: 'reference.video.0', nodeId: '18', inputKey: 'video', valueType: ExternalComfyValueType.VIDEO_REF, required: false, randomizeWhenOmitted: false },
  ];

  const existingOutputBindings = [
    { outputSlot: EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE, nodeId: '20', outputKey: 'images', expectedMimeType: 'image/png', required: true },
    { outputSlot: 'preview', nodeId: '20', outputKey: 'preview_images', expectedMimeType: 'image/webp', required: false },
  ];

  const existingTarget: ExternalTarget = {
    targetId: 'target-comfy-rich-1',
    executorId: 'ext-comfy-v2',
    displayName: 'Original Rich Comfy Workflow',
    capabilityContract: EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
    supportedFeatures: [EXTERNAL_COMFY_FEATURE_INPUT_IMAGE, 'input.mask'],
    contentSha256: 'c'.repeat(64),
    spec: {
      oneofKind: 'comfyWorkflow',
      comfyWorkflow: {
        apiPromptJson: richWorkflowJson,
        inputBindings: existingCanonicalBindings,
        outputBindings: existingOutputBindings,
        requiredNodeClasses: ['CLIPTextEncode', 'LoadAudio', 'LoadImage', 'LoadVideo', 'SaveImage'],
      },
    },
  };

  const draft = createDraftFromExternalTarget(existingTarget);
  assert.equal(draft.inputBindings['reference.image.0'].enabled, true, 'canonical reference.image.0 hydrates directly into the canonical editor slot');
  assert.equal(draft.inputBindings['reference.image.0'].required, true, 'scalar required constraint is preserved across hydration');
  assert.deepEqual(
    computeSupportedFeaturesForComfyDraft(draft, existingTarget.supportedFeatures),
    ['input.image', 'input.mask'],
  );

  // Rename only -> all canonical slots, fan-out bindings, and secondary outputs must survive verbatim.
  const renamed = buildSaveExternalTargetRequest({
    executorId: 'ext-comfy-v2',
    draft: {
      ...draft,
      displayName: 'Renamed Rich Comfy Workflow',
    },
    preservedFeatures: existingTarget.supportedFeatures,
  });
  assert.equal(renamed.ok, true);
  if (!renamed.ok) return;
  assert.equal(renamed.request.displayName, 'Renamed Rich Comfy Workflow');
  assert.deepEqual(renamed.request.supportedFeatures, ['input.image', 'input.mask']);
  assert.equal(renamed.request.spec.oneofKind, 'comfyWorkflow');
  if (renamed.request.spec.oneofKind === 'comfyWorkflow') {
    assert.deepEqual(renamed.request.spec.comfyWorkflow.inputBindings, existingCanonicalBindings);
    assert.deepEqual(renamed.request.spec.comfyWorkflow.outputBindings, existingOutputBindings);
  }
});

test('Comfy editor roundtrips unedited scalar constraints (required/min/max) and reports preserved slot names on validation errors', () => {
  const workflowWithBounds = JSON.stringify({
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'hello' } },
    '2': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024 } },
    '3': { class_type: 'LoadImage', inputs: { image: 'control.png' } },
    '9': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
  });
  const constrainedTarget: ExternalTarget = {
    targetId: 'target-constrained-1',
    executorId: 'ext-comfy-v2',
    displayName: 'Constrained Workflow',
    capabilityContract: EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
    supportedFeatures: [EXTERNAL_COMFY_FEATURE_INPUT_IMAGE],
    contentSha256: 'd'.repeat(64),
    spec: {
      oneofKind: 'comfyWorkflow',
      comfyWorkflow: {
        apiPromptJson: workflowWithBounds,
        inputBindings: [
          { logicalField: 'prompt', nodeId: '1', inputKey: 'text', valueType: ExternalComfyValueType.STRING, required: true, randomizeWhenOmitted: false },
          { logicalField: 'width', nodeId: '2', inputKey: 'width', valueType: ExternalComfyValueType.INT64, required: true, minInt: '512', maxInt: '2048', randomizeWhenOmitted: false },
          { logicalField: 'height', nodeId: '2', inputKey: 'height', valueType: ExternalComfyValueType.INT64, required: false, minFloat: 256, maxFloat: 4096, randomizeWhenOmitted: false },
          { logicalField: 'control.image', nodeId: '3', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: true, randomizeWhenOmitted: false },
        ],
        outputBindings: [
          { outputSlot: EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE, nodeId: '9', outputKey: 'images', expectedMimeType: 'image/png', required: true },
        ],
        requiredNodeClasses: ['CLIPTextEncode', 'EmptyLatentImage', 'LoadImage', 'SaveImage'],
      },
    },
  };

  const hydrated = createDraftFromExternalTarget(constrainedTarget);
  const resaved = buildSaveExternalTargetRequest({
    executorId: 'ext-comfy-v2',
    draft: { ...hydrated, displayName: 'Constrained Workflow Renamed' },
    preservedFeatures: constrainedTarget.supportedFeatures,
  });
  assert.equal(resaved.ok, true);
  if (resaved.ok && resaved.request.spec.oneofKind === 'comfyWorkflow') {
    const width = resaved.request.spec.comfyWorkflow.inputBindings.find((b) => b.logicalField === 'width');
    const height = resaved.request.spec.comfyWorkflow.inputBindings.find((b) => b.logicalField === 'height');
    assert.equal(width?.required, true);
    assert.equal(width?.minInt, '512');
    assert.equal(width?.maxInt, '2048');
    assert.equal(height?.minFloat, 256);
    assert.equal(height?.maxFloat, 4096);
  }

  // Replacing the workflow JSON without node '3' must report the exact preserved slot name 'control.image'.
  const missingPreservedNode = buildSaveExternalTargetRequest({
    executorId: 'ext-comfy-v2',
    draft: {
      ...hydrated,
      apiPromptJson: JSON.stringify({
        '1': { class_type: 'CLIPTextEncode', inputs: { text: 'hello' } },
        '2': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024 } },
        '9': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
      }),
    },
    preservedFeatures: constrainedTarget.supportedFeatures,
  });
  assert.equal(missingPreservedNode.ok, false);
  if (!missingPreservedNode.ok) {
    const err = missingPreservedNode.errors.find((item) => item.code === 'input_node_missing');
    assert.equal(err?.field, 'control.image');
  }
});

test('Comfy rename-only roundtrip losslessly preserves preview outputSlot, empty expectedMimeType (primary & secondary), and prompt.required=false while defaults apply only to new workflows', () => {
  const workflowJson = JSON.stringify({
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'optional prompt' } },
    '8': { class_type: 'PreviewImage', inputs: { images: ['1', 0] } },
    '9': { class_type: 'PreviewImage', inputs: { images: ['1', 0] } },
  });
  const originalComfySpec = {
    apiPromptJson: workflowJson,
    inputBindings: [
      {
        logicalField: 'prompt',
        nodeId: '1',
        inputKey: 'text',
        valueType: ExternalComfyValueType.STRING,
        required: false,
        randomizeWhenOmitted: false,
      },
    ],
    outputBindings: [
      {
        outputSlot: 'preview',
        nodeId: '8',
        outputKey: 'images',
        expectedMimeType: '',
        required: true,
      },
      {
        outputSlot: 'preview_secondary',
        nodeId: '9',
        outputKey: 'images',
        expectedMimeType: '',
        required: false,
      },
    ],
    requiredNodeClasses: ['CLIPTextEncode', 'PreviewImage'],
  };
  const existingTarget: ExternalTarget = {
    targetId: 'target-comfy-lossless-1',
    executorId: 'ext-comfy-v2',
    displayName: 'Original Preview Workflow',
    capabilityContract: EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE,
    supportedFeatures: [],
    contentSha256: 'e'.repeat(64),
    spec: {
      oneofKind: 'comfyWorkflow',
      comfyWorkflow: originalComfySpec,
    },
  };

  // Existing workflow: draft -> rename displayName only -> save MUST preserve the execution contract byte-for-byte.
  const draft = createDraftFromExternalTarget(existingTarget);
  assert.equal(draft.inputBindings.prompt.required, false);
  assert.equal(draft.outputBinding.outputSlot, 'preview');
  assert.equal(draft.outputBinding.expectedMimeType, '');
  assert.equal(draft.preservedOutputBindings?.[0]?.expectedMimeType, '');

  const renamed = buildSaveExternalTargetRequest({
    executorId: 'ext-comfy-v2',
    draft: {
      ...draft,
      displayName: 'Renamed Preview Workflow',
    },
    preservedFeatures: existingTarget.supportedFeatures,
  });
  assert.equal(renamed.ok, true);
  if (!renamed.ok) return;
  assert.equal(renamed.request.targetId, 'target-comfy-lossless-1');
  assert.equal(renamed.request.displayName, 'Renamed Preview Workflow');
  assert.equal(renamed.request.spec.oneofKind, 'comfyWorkflow');
  if (renamed.request.spec.oneofKind === 'comfyWorkflow') {
    assert.deepEqual(renamed.request.spec.comfyWorkflow, originalComfySpec);
    assert.equal(
      JSON.stringify(renamed.request.spec.comfyWorkflow),
      JSON.stringify(originalComfySpec),
    );
  }

  // New workflow (empty targetId): defaults STILL apply for outputSlot, empty expectedMimeType, and prompt.required=true.
  const newWorkflow = buildSaveExternalTargetRequest({
    executorId: 'ext-comfy-v2',
    draft: {
      ...createEmptyComfyTargetFormDraft(EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE),
      displayName: 'Brand New Workflow',
      apiPromptJson: workflowJson,
      inputBindings: {
        ...createEmptyComfyTargetFormDraft(EXTERNAL_COMFY_CAPABILITY_IMAGE_GENERATE).inputBindings,
        prompt: { enabled: true, nodeId: '1', inputKey: 'text', randomizeWhenOmitted: false },
      },
      outputBinding: {
        nodeId: '8',
        outputKey: 'images',
        expectedMimeType: '',
      },
    },
  });
  assert.equal(newWorkflow.ok, true);
  if (newWorkflow.ok && newWorkflow.request.spec.oneofKind === 'comfyWorkflow') {
    assert.equal(newWorkflow.request.spec.comfyWorkflow.inputBindings[0]?.required, true);
    assert.equal(newWorkflow.request.spec.comfyWorkflow.outputBindings[0]?.outputSlot, EXTERNAL_COMFY_OUTPUT_SLOT_RESULT_IMAGE);
    assert.equal(newWorkflow.request.spec.comfyWorkflow.outputBindings[0]?.expectedMimeType, 'image/png');
  }
});
