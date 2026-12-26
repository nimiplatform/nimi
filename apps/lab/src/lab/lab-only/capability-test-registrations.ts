import { capabilityIcon } from '@nimiplatform/kit/ui';
import { MessagesSquare, Workflow, Wrench } from 'lucide-react';
import type { StudioCapabilityRegistration } from '../../ai-studio-core/module-registration.js';
import { EMPTY_STUDIO_PARAMETERS } from '../../ai-studio-core/parameters.js';
import {
  LabDocumentPageParameterPanel,
  LabFaceAnalysisParameterPanel,
  LabHandLandmarksParameterPanel,
  LabNormalMapParameterPanel,
  LabSpeakerEmbeddingParameterPanel,
  LabImageFaceSwapParameterPanel,
  LabTextAnnotateParameterPanel,
  LabTextExchangeParameterPanel,
  LabVideoFaceSwapParameterPanel,
  LabImageUpscaleParameterPanel,
  LabVideoUpscaleParameterPanel,
  LabVisualJobPanel,
  LabSoundEffectPanel,
} from './capability-test-panels.js';
import {
  labSoundEffectDescriptor,
  labDocumentLayoutDescriptor,
  labDocumentOcrDescriptor,
  labFaceTrackDescriptor,
  labHeadReconstructDescriptor,
  labTextRerankDescriptor,
  labHandLandmarksDescriptor,
  labNormalMapDescriptor,
  labSpeakerEmbeddingDescriptor,
  labAiRealtimeDescriptor,
  labChatSessionDescriptor,
  labImageFaceSwapDescriptor,
  labTextAnnotateDescriptor,
  labTextConversationDescriptor,
  labTextDecideDescriptor,
  labTextToolsDescriptor,
  labVideoFaceSwapDescriptor,
  labImageUpscaleDescriptor,
  labVideoUpscaleDescriptor,
  labPortraitDescriptor, labTransformDescriptor,
  type LabCapabilityTestId,
} from './capability-test-descriptors.js';
import { labImageFaceSwapParameters, labVideoFaceSwapParameters } from './face-swap.js';
import { documentPageParameters } from './document-analysis.js';
import { labFaceAnalysisParameters } from './face-analysis.js';
import { labHandLandmarksParameters, labNormalMapParameters } from './image-analysis.js';
import { labUpscaleParameters } from './upscale.js';
import {labVisualParameters} from './visual-jobs.js';
import {labSoundEffectParameters} from './sound-effect-timeline.js';
import { labTextAnnotateParameters } from './text-annotate.js';
import { labTextDecideParameters } from './text-decide.js';
import { LabTextDecideParameterPanel } from './text-decide-panel.js';
import { LAB_TEST_TOOL_NAME, labTextExchangeParameters } from './text-exchange.js';

import { labSpeakerEmbeddingParameters } from './speaker-embedding.js';

const k = (entry: string, field: string) => `CapabilityTests.${entry}.${field}`;

export const labSpeakerEmbeddingCapability = Object.freeze({
  descriptor: labSpeakerEmbeddingDescriptor, icon: capabilityIcon(labSpeakerEmbeddingDescriptor.id),
  profile: {
    studioTag: 'Speaker representation', inputTitleKey: k('speakerEmbedding', 'inputTitle'), inputPlaceholderKey: k('speakerEmbedding', 'inputTitle'), inputKind: 'none', inputNoteKey: k('speakerEmbedding', 'inputNote'),
    supportsAttachments: false, controls: [], primaryLabelKey: k('speakerEmbedding', 'primaryLabel'), primaryRunningLabelKey: k('speakerEmbedding', 'primaryRunningLabel'), resultTitle: 'Speaker representation',
    emptyTitleKey: k('speakerEmbedding', 'emptyTitle'), emptyHintKey: k('speakerEmbedding', 'emptyHint'), resultKind: 'speaker-embedding', footnoteKey: k('speakerEmbedding', 'footnote'), pendingLabelKey: k('speakerEmbedding', 'pending'), requiresParameterInput: true,
  },
  preset: { id: 'selected-audio', label: 'Selected audio', prompt: '' },
  runtimeMethod: 'sdk.localApp.ai.scenarioJobs.submit:audio-speaker-embed',
  parameters: labSpeakerEmbeddingParameters, parameterPanel: LabSpeakerEmbeddingParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

export const labTextAnnotateCapability = Object.freeze({
  descriptor: labTextAnnotateDescriptor,
  icon: capabilityIcon(labTextAnnotateDescriptor.id),
  profile: {
    studioTag: 'Annotation', inputTitleKey: k('textAnnotate', 'inputTitle'), inputPlaceholderKey: k('textAnnotate', 'inputPlaceholder'), inputKind: 'prompt', supportsAttachments: false, controls: [], primaryLabelKey: k('textAnnotate', 'primaryLabel'), primaryRunningLabelKey: k('textAnnotate', 'primaryRunningLabel'), resultTitle: 'Annotation', emptyTitleKey: k('textAnnotate', 'emptyTitle'), emptyHintKey: k('textAnnotate', 'emptyHint'), resultKind: 'text-annotation', footnoteKey: k('textAnnotate', 'footnote'), pendingLabelKey: k('textAnnotate', 'pending'), rawPrompt: true,
  },
  // The sample includes a character outside the Basic Multilingual Plane so
  // Unicode scalar offsets differ from UTF-16 indexes.
  preset: { id: 'unicode-sample', label: 'Unicode sample', prompt: 'The café sells 🍰 cake. It opens at 9.' },
  runtimeMethod: 'sdk.localApp.ai.scenarioJobs.submit:text-annotate',
  parameters: labTextAnnotateParameters,
  parameterPanel: LabTextAnnotateParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

export const labTextToolsCapability = Object.freeze({
  descriptor: labTextToolsDescriptor,
  icon: Wrench,
  profile: {
    primaryParameters: 'partial',
    studioTag: 'Tools', inputTitleKey: k('textTools', 'inputTitle'), inputPlaceholderKey: k('textTools', 'inputPlaceholder'), inputKind: 'prompt', supportsAttachments: false, controls: [], primaryLabelKey: k('textTools', 'primaryLabel'), primaryRunningLabelKey: k('textTools', 'primaryRunningLabel'), resultTitle: 'Exchange', emptyTitleKey: k('textTools', 'emptyTitle'), emptyHintKey: k('textTools', 'emptyHint'), resultKind: 'text-exchange', footnoteKey: k('textTools', 'footnote'), rawPrompt: true,
  },
  preset: { id: 'fixed-tool', label: 'Fixed tool', prompt: `Use the ${LAB_TEST_TOOL_NAME} tool to convert 30 centimeters to inches, then write a one-line release note about the result.` },
  runtimeMethod: 'sdk.localApp.ai.scenario.execute:text-generate / text.streamTurn (streaming delivery)',
  parameters: labTextExchangeParameters,
  parameterPanel: LabTextExchangeParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

// The whole request lives in Parameters; history records the exact spec sent.
export const labTextDecideCapability = Object.freeze({
  descriptor: labTextDecideDescriptor,
  icon: capabilityIcon(labTextDecideDescriptor.id),
  profile: {
    studioTag: 'Decisions', inputTitleKey: k('textDecide', 'inputTitle'), inputPlaceholderKey: k('textDecide', 'inputTitle'), inputKind: 'none', inputNoteKey: k('textDecide', 'inputNote'), supportsAttachments: false, controls: [], primaryLabelKey: k('textDecide', 'primaryLabel'), primaryRunningLabelKey: k('textDecide', 'primaryRunningLabel'), resultTitle: 'Decisions', emptyTitleKey: k('textDecide', 'emptyTitle'), emptyHintKey: k('textDecide', 'emptyHint'), resultKind: 'text-decision', footnoteKey: k('textDecide', 'footnote'), pendingLabelKey: k('textDecide', 'pending'), requiresParameterInput: true,
  },
  preset: { id: 'decision-request', label: 'Decision request', prompt: '' },
  runtimeMethod: 'sdk.localApp.ai.scenario.execute:text-decide',
  parameters: labTextDecideParameters,
  parameterPanel: LabTextDecideParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

// Multi-turn conversation has its own Lab page; the registration supplies its
// navigation and the text.generate AIConfig it runs on.
export const labTextConversationCapability = Object.freeze({
  descriptor: labTextConversationDescriptor,
  icon: MessagesSquare,
  profile: {
    studioTag: 'Conversation', inputTitleKey: k('textConversation', 'title'), inputPlaceholderKey: k('textConversation', 'placeholder'), inputKind: 'none', supportsAttachments: false, controls: [], primaryLabelKey: k('textConversation', 'send'), primaryRunningLabelKey: k('textConversation', 'generating'), resultTitle: 'Conversation', emptyTitleKey: k('textConversation', 'title'), emptyHintKey: k('textConversation', 'intro'), resultKind: 'text', footnoteKey: k('textConversation', 'intro'),
  },
  preset: { id: 'conversation', label: 'Conversation', prompt: '' },
  runtimeMethod: 'kit chat/runtime createSimpleAiConversationProvider + createModelConversationRuntimeAdapter(createNimiLocalAppTextModel) → sdk.localApp.ai.text.streamTurn',
  parameters: EMPTY_STUDIO_PARAMETERS,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

// The session hook has its own Lab page as well, on the same text.generate
// AIConfig.
export const labChatSessionCapability = Object.freeze({
  descriptor: labChatSessionDescriptor,
  icon: Workflow,
  profile: {
    studioTag: 'Session hook', inputTitleKey: k('chatSession', 'title'), inputPlaceholderKey: k('textConversation', 'placeholder'), inputKind: 'none', supportsAttachments: false, controls: [], primaryLabelKey: k('textConversation', 'send'), primaryRunningLabelKey: k('textConversation', 'generating'), resultTitle: 'Session hook', emptyTitleKey: k('chatSession', 'title'), emptyHintKey: k('chatSession', 'intro'), resultKind: 'text', footnoteKey: k('chatSession', 'intro'),
  },
  preset: { id: 'chat-session', label: 'Session hook', prompt: '' },
  runtimeMethod: 'kit chat/runtime useAppAiChatSession({ model: createNimiLocalAppTextModel }) → sdk.localApp.ai.text.streamTurn',
  parameters: EMPTY_STUDIO_PARAMETERS,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

export const labImageFaceSwapCapability = Object.freeze({
  descriptor: labImageFaceSwapDescriptor,
  icon: capabilityIcon(labImageFaceSwapDescriptor.id),
  profile: {
    studioTag: 'Face swap', inputTitleKey: k('imageFaceSwap', 'inputTitle'), inputPlaceholderKey: k('imageFaceSwap', 'inputTitle'), inputKind: 'none', inputNoteKey: k('imageFaceSwap', 'inputNote'), supportsAttachments: false, controls: [], primaryLabelKey: k('imageFaceSwap', 'primaryLabel'), primaryRunningLabelKey: k('imageFaceSwap', 'primaryRunningLabel'), resultTitle: 'Face swap', emptyTitleKey: k('imageFaceSwap', 'emptyTitle'), emptyHintKey: k('imageFaceSwap', 'emptyHint'), resultKind: 'artifacts', footnoteKey: k('imageFaceSwap', 'footnote'), pendingLabelKey: k('imageFaceSwap', 'pending'), requiresParameterInput: true,
  },
  preset: { id: 'selected-images', label: 'Selected images', prompt: '' },
  runtimeMethod: 'sdk.localApp.ai.scenarioJobs.submit:image-face-swap',
  parameters: labImageFaceSwapParameters,
  parameterPanel: LabImageFaceSwapParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

export const labVideoFaceSwapCapability = Object.freeze({
  descriptor: labVideoFaceSwapDescriptor,
  icon: capabilityIcon(labVideoFaceSwapDescriptor.id),
  profile: {
    studioTag: 'Face swap', inputTitleKey: k('videoFaceSwap', 'inputTitle'), inputPlaceholderKey: k('videoFaceSwap', 'inputTitle'), inputKind: 'none', inputNoteKey: k('videoFaceSwap', 'inputNote'), supportsAttachments: false, controls: [], primaryLabelKey: k('videoFaceSwap', 'primaryLabel'), primaryRunningLabelKey: k('videoFaceSwap', 'primaryRunningLabel'), resultTitle: 'Face swap', emptyTitleKey: k('videoFaceSwap', 'emptyTitle'), emptyHintKey: k('videoFaceSwap', 'emptyHint'), resultKind: 'artifacts', footnoteKey: k('videoFaceSwap', 'footnote'), pendingLabelKey: k('videoFaceSwap', 'pending'), requiresParameterInput: true,
  },
  preset: { id: 'selected-video', label: 'Selected video', prompt: '' },
  runtimeMethod: 'sdk.localApp.ai.scenarioJobs.submit:video-face-swap',
  parameters: labVideoFaceSwapParameters,
  parameterPanel: LabVideoFaceSwapParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

// Direct AI Realtime has its own Lab page; the registration supplies its
// navigation, AIConfig inventory and history identity.
export const labAiRealtimeCapability = Object.freeze({
  descriptor: labAiRealtimeDescriptor,
  icon: capabilityIcon(labAiRealtimeDescriptor.id),
  profile: {
    studioTag: 'Realtime', inputTitleKey: k('aiRealtime', 'title'), inputPlaceholderKey: k('aiRealtime', 'title'), inputKind: 'none', supportsAttachments: false, controls: [], primaryLabelKey: k('aiRealtime', 'open'), primaryRunningLabelKey: k('aiRealtime', 'opening'), resultTitle: 'Session', emptyTitleKey: k('aiRealtime', 'title'), emptyHintKey: k('aiRealtime', 'intro'), resultKind: 'session', footnoteKey: k('aiRealtime', 'intro'),
  },
  preset: { id: 'direct-session', label: 'Direct session', prompt: '' },
  runtimeMethod: 'sdk.localApp.ai.realtime',
  parameters: EMPTY_STUDIO_PARAMETERS,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

const upscaleProfile = {
  studioTag: 'Super-resolution', inputTitleKey: k('upscale', 'title'), inputPlaceholderKey: k('upscale', 'title'), inputKind: 'none',
  inputNoteKey: k('upscale', 'inputNote'), supportsAttachments: false, controls: [],
  primaryLabelKey: k('upscale', 'primaryLabel'), primaryRunningLabelKey: k('upscale', 'primaryRunningLabel'),
  resultTitle: 'Super-resolution', emptyTitleKey: k('upscale', 'title'), emptyHintKey: k('upscale', 'inputNote'),
  resultKind: 'artifacts', footnoteKey: k('upscale', 'footnote'), pendingLabelKey: k('upscale', 'pending'), requiresParameterInput: true,
} as const;

export const labImageUpscaleCapability = Object.freeze({
  descriptor: labImageUpscaleDescriptor, icon: capabilityIcon(labImageUpscaleDescriptor.id), profile: upscaleProfile,
  preset: { id: 'source-image', label: 'Source image', prompt: '' },
  runtimeMethod: 'sdk.localApp.ai.scenarioJobs.submit:image-upscale',
  parameters: labUpscaleParameters, parameterPanel: LabImageUpscaleParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

export const labVideoUpscaleCapability = Object.freeze({
  descriptor: labVideoUpscaleDescriptor, icon: capabilityIcon(labVideoUpscaleDescriptor.id), profile: upscaleProfile,
  preset: { id: 'source-video', label: 'Source video', prompt: '' },
  runtimeMethod: 'sdk.localApp.ai.scenarioJobs.submit:video-upscale',
  parameters: labUpscaleParameters, parameterPanel: LabVideoUpscaleParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

export const labHandLandmarksCapability = Object.freeze({
  descriptor: labHandLandmarksDescriptor,
  icon: capabilityIcon(labHandLandmarksDescriptor.id),
  profile: {
    studioTag: 'Hand landmarks',
    inputTitleKey: k('handLandmarks', 'inputTitle'),
    inputPlaceholderKey: k('handLandmarks', 'inputTitle'),
    inputKind: 'none',
    inputNoteKey: k('handLandmarks', 'inputNote'),
    supportsAttachments: false,
    controls: [],
    primaryLabelKey: k('handLandmarks', 'primaryLabel'),
    primaryRunningLabelKey: k('handLandmarks', 'primaryRunningLabel'),
    resultTitle: 'Hand landmarks',
    emptyTitleKey: k('handLandmarks', 'emptyTitle'),
    emptyHintKey: k('handLandmarks', 'emptyHint'),
    resultKind: 'artifacts',
    footnoteKey: k('handLandmarks', 'footnote'),
    pendingLabelKey: k('handLandmarks', 'pending'),
    requiresParameterInput: true,
  },
  preset: { id: 'hand-image', label: 'Source image', prompt: '' },
  runtimeMethod: labHandLandmarksDescriptor.surface,
  parameters: labHandLandmarksParameters,
  parameterPanel: LabHandLandmarksParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

export const labNormalMapCapability = Object.freeze({
  descriptor: labNormalMapDescriptor,
  icon: capabilityIcon(labNormalMapDescriptor.id),
  profile: {
    studioTag: 'Material normal map',
    inputTitleKey: k('normalMap', 'inputTitle'),
    inputPlaceholderKey: k('normalMap', 'inputTitle'),
    inputKind: 'none',
    inputNoteKey: k('normalMap', 'inputNote'),
    supportsAttachments: false,
    controls: [],
    primaryLabelKey: k('normalMap', 'primaryLabel'),
    primaryRunningLabelKey: k('normalMap', 'primaryRunningLabel'),
    resultTitle: 'Material normal map',
    emptyTitleKey: k('normalMap', 'emptyTitle'),
    emptyHintKey: k('normalMap', 'emptyHint'),
    resultKind: 'artifacts',
    footnoteKey: k('normalMap', 'footnote'),
    pendingLabelKey: k('normalMap', 'pending'),
    requiresParameterInput: true,
  },
  preset: { id: 'texture-image', label: 'Texture image', prompt: '' },
  runtimeMethod: labNormalMapDescriptor.surface,
  parameters: labNormalMapParameters,
  parameterPanel: LabNormalMapParameterPanel,
} as const satisfies StudioCapabilityRegistration<LabCapabilityTestId>);

function registerAnalysisCapability(
  descriptor: StudioCapabilityRegistration<LabCapabilityTestId>['descriptor'],
  input: 'page' | 'face' | 'prompt',
  resultKind: 'text' | 'artifacts',
): StudioCapabilityRegistration<LabCapabilityTestId> {
  const keys = descriptor.labelKey.slice(0, -'.label'.length);
  return {
    descriptor, icon: capabilityIcon(descriptor.id),
    profile: {
      studioTag: descriptor.label, inputTitleKey: descriptor.labelKey, inputPlaceholderKey: keys + '.hint',
      inputKind: input === 'prompt' ? 'prompt' : 'none',
      ...(input === 'prompt' ? {} : { inputNoteKey: keys + '.hint' }),
      supportsAttachments: false, controls: [],
      primaryLabelKey: keys + '.run', primaryRunningLabelKey: keys + '.running', resultTitle: descriptor.label,
      emptyTitleKey: descriptor.labelKey, emptyHintKey: keys + '.hint', footnoteKey: descriptor.summaryKey,
      resultKind, rawPrompt: true, requiresParameterInput: input !== 'prompt',
    },
    preset: { id: descriptor.id, label: descriptor.label, prompt: '' },
    runtimeMethod: descriptor.surface,
    ...(input === 'face'
      ? { parameters: labFaceAnalysisParameters, parameterPanel: LabFaceAnalysisParameterPanel }
      : input === 'page'
        ? { parameters: documentPageParameters(descriptor.id === 'document.ocr'), parameterPanel: LabDocumentPageParameterPanel }
        : { parameters: EMPTY_STUDIO_PARAMETERS }),
  };
}

export const labCapabilityTestRegistrations = Object.freeze([
  labImageUpscaleCapability,
  labVideoUpscaleCapability,
  labHandLandmarksCapability,
  registerAnalysisCapability(labFaceTrackDescriptor, 'face', 'artifacts'),
  registerAnalysisCapability(labHeadReconstructDescriptor, 'face', 'artifacts'),
  labNormalMapCapability,
  labSpeakerEmbeddingCapability,
  labTextAnnotateCapability,
  labTextToolsCapability,
  labTextDecideCapability,
  labTextConversationCapability,
  labChatSessionCapability,
  labImageFaceSwapCapability,
  labVideoFaceSwapCapability,
  ...[labPortraitDescriptor,labTransformDescriptor].map(descriptor=>({
    ...registerAnalysisCapability(descriptor,'prompt','artifacts'),parameters:labVisualParameters,parameterPanel:LabVisualJobPanel,
  })),
  labAiRealtimeCapability,
  {...registerAnalysisCapability(labSoundEffectDescriptor,'prompt','artifacts'), parameters:labSoundEffectParameters, parameterPanel:LabSoundEffectPanel},
  registerAnalysisCapability(labDocumentLayoutDescriptor, 'page', 'artifacts'),
  registerAnalysisCapability(labDocumentOcrDescriptor, 'page', 'artifacts'),
  registerAnalysisCapability(labTextRerankDescriptor, 'prompt', 'text'),
]);
