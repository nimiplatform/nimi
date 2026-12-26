// Lab-only development entries for canonical capabilities and contract
// behaviors that the public App scaffold slices do not expose. They consume
// the formal Local App client; public scaffold admission stays a separate
// decision in App Tools.
export type LabCapabilityTestId =
  | 'video.portrait.animate'
  | 'video.transform'
  | 'audio.sound_effect.generate'
  | 'document.layout'
  | 'document.ocr'
  | 'text.rerank'
  | 'vision.hand_landmarks'
  | 'vision.face_track'
  | 'vision.head_reconstruct'
  | 'image.normal_map'
  | 'app.assets'
  | 'audio.speaker.embed'
  | 'text.annotate'
  | 'text.tools'
  | 'text.decide'
  | 'text.conversation'
  | 'text.chat-session'
  | 'image.face_swap'
  | 'video.face_swap'
  | 'image.upscale'
  | 'video.upscale'
  | 'realtime.interact';

export const labAppFilesDescriptor = Object.freeze({
  id: 'app.assets', label: 'App files', labelKey: 'CapabilityTests.appFiles.title', group: 'media', section: 'image',
  summary: 'Write an owned App asset and compare its streamed read-back with the selected file.', summaryKey: 'CapabilityTests.appFiles.intro',
  surface: 'sdk.app.storage.assets.write/read', execution: 'runtime-sdk', capabilityContract: undefined,
} as const);

export const labSpeakerEmbeddingDescriptor = Object.freeze({
  id: 'audio.speaker.embed', label: 'Speaker representation', labelKey: 'CapabilityTests.speakerEmbedding.label', group: 'audio', section: 'voice',
  summary: 'Short owned audio → Scenario Job → complete speaker vector and representation space.',
  summaryKey: 'CapabilityTests.speakerEmbedding.summary',
  surface: 'sdk.localApp.ai.scenarioJobs:audio-speaker-embed',
  execution: 'runtime-sdk', capabilityContract: 'audio.speaker.embed',
} as const);

export const labTextAnnotateDescriptor = Object.freeze({
  id: 'text.annotate', label: 'Text annotation', labelKey: 'CapabilityTests.textAnnotate.label', group: 'text',
  section: 'embed',
  summary: 'Language + documents → text.annotate Scenario Job → tokens, sentences and a saved annotation document.',
  summaryKey: 'CapabilityTests.textAnnotate.summary',
  surface: 'sdk.localApp.ai.scenarioJobs:text-annotate + storage.assets.write',
  execution: 'runtime-sdk', capabilityContract: 'text.annotate',
} as const);

export const labTextToolsDescriptor = Object.freeze({
  id: 'text.tools', label: 'Tools & structured output', labelKey: 'CapabilityTests.textTools.label', group: 'text',
  section: 'chat',
  summary: 'Fixed test tool or fixed JSON Schema → ordered text.generate items → App-side checks.',
  summaryKey: 'CapabilityTests.textTools.summary',
  surface: 'sdk.localApp.ai.scenario.execute:text-generate or text.streamTurn (tools, responseFormat, ordered turn items)',
  execution: 'runtime-sdk', capabilityContract: 'text.generate',
} as const);

export const labTextDecideDescriptor = Object.freeze({
  id: 'text.decide', label: 'Decisions', labelKey: 'CapabilityTests.textDecide.label', group: 'text',
  section: 'chat',
  summary: 'One text or JSON state + choice and yes/no questions → one synchronous text.decide Scenario → per-question probabilities.',
  summaryKey: 'CapabilityTests.textDecide.summary',
  surface: 'sdk.localApp.ai.scenario.execute:text-decide (AbortSignal, timeoutMs)',
  execution: 'runtime-sdk', capabilityContract: 'text.decide',
} as const);

export const labTextConversationDescriptor = Object.freeze({
  id: 'text.conversation', label: 'Conversation', labelKey: 'CapabilityTests.textConversation.label', group: 'text',
  section: 'chat',
  summary: 'Multi-turn text through the Kit simple-ai helper: the App saves each turn with its opaque continuity and replays it on the next turn.',
  summaryKey: 'CapabilityTests.textConversation.summary',
  surface: 'kit chat/runtime simple-ai → sdk.localApp.ai.text.streamTurn + storage.writeJson',
  execution: 'runtime-sdk', capabilityContract: 'text.generate',
} as const);

export const labChatSessionDescriptor = Object.freeze({
  id: 'text.chat-session', label: 'Session hook', labelKey: 'CapabilityTests.chatSession.label', group: 'text',
  section: 'chat',
  summary: 'Multi-turn text through the Kit useAppAiChatSession hook: the App builds the history of each request and returns the continuity the hook recorded.',
  summaryKey: 'CapabilityTests.chatSession.summary',
  surface: 'kit chat/runtime useAppAiChatSession → sdk.localApp.ai.text.streamTurn + storage.writeJson',
  execution: 'runtime-sdk', capabilityContract: 'text.generate',
} as const);

export const labImageFaceSwapDescriptor = Object.freeze({
  id: 'image.face_swap', label: 'Image face swap', labelKey: 'CapabilityTests.imageFaceSwap.label', group: 'media',
  section: 'image',
  summary: 'Reference + target image → image.face_swap Scenario Job → adopted PNG.',
  summaryKey: 'CapabilityTests.imageFaceSwap.summary',
  surface: 'sdk.localApp.ai.artifacts.uploadStream → scenarioJobs:image-face-swap → storage.assets.adoptArtifact',
  execution: 'runtime-sdk', capabilityContract: 'image.face_swap',
} as const);

export const labVideoFaceSwapDescriptor = Object.freeze({
  id: 'video.face_swap', label: 'Video face swap', labelKey: 'CapabilityTests.videoFaceSwap.label', group: 'media',
  section: 'video',
  summary: 'Reference image + finite MP4 → video.face_swap Scenario Job, or a separate frame Session test.',
  summaryKey: 'CapabilityTests.videoFaceSwap.summary',
  surface: 'sdk.localApp.ai.scenarioJobs:video-face-swap + ai.videoSessions',
  execution: 'runtime-sdk', capabilityContract: 'video.face_swap',
} as const);

export const labAiRealtimeDescriptor = Object.freeze({
  id: 'realtime.interact', label: 'AI Realtime', labelKey: 'CapabilityTests.aiRealtime.label', group: 'audio',
  section: 'voice',
  summary: 'Direct App AI Realtime Session without an Agent: text and audio input, events, controls and Close.',
  summaryKey: 'CapabilityTests.aiRealtime.summary',
  surface: 'sdk.localApp.ai.realtime (open, appendInput, submitOwnerControl, subscribe, interruptOutput, close)',
  execution: 'runtime-sdk', capabilityContract: 'realtime.interact',
} as const);

export const labImageUpscaleDescriptor = Object.freeze({
  id: 'image.upscale', label: 'Image super-resolution', labelKey: 'CapabilityTests.imageUpscale.label', group: 'media', section: 'image',
  summary: 'Enlarge an owned image by an exact factor and save its complete PNG.', summaryKey: 'CapabilityTests.imageUpscale.summary',
  surface: 'sdk.localApp.ai.scenarioJobs:image-upscale', execution: 'runtime-sdk', capabilityContract: 'image.upscale',
} as const);

export const labVideoUpscaleDescriptor = Object.freeze({
  id: 'video.upscale', label: 'Video super-resolution', labelKey: 'CapabilityTests.videoUpscale.label', group: 'media', section: 'video',
  summary: 'Enlarge a complete owned MP4 while preserving its timeline and audio.', summaryKey: 'CapabilityTests.videoUpscale.summary',
  surface: 'sdk.localApp.ai.scenarioJobs:video-upscale', execution: 'runtime-sdk', capabilityContract: 'video.upscale',
} as const);

export const labSoundEffectDescriptor = Object.freeze({
  id: 'audio.sound_effect.generate', label: 'Sound effects', labelKey: 'CapabilityTests.soundEffect.label', group: 'audio', section: 'music',
  summary: 'Generate and play a sound from a description.', summaryKey: 'CapabilityTests.soundEffect.summary',
  surface: 'sdk.localApp.ai.scenarioJobs.submit:sound-effect-generate', execution: 'runtime-sdk', capabilityContract: 'audio.sound_effect.generate',
} as const);

export const labDocumentLayoutDescriptor = Object.freeze({
  id: 'document.layout', label: 'Page layout', labelKey: 'CapabilityTests.documentLayout.label', group: 'media', section: 'image',
  summary: 'Locate the regions of a page and save their coordinates.', summaryKey: 'CapabilityTests.documentLayout.summary',
  surface: 'sdk.localApp.ai.scenarioJobs.submit:document-layout', execution: 'runtime-sdk', capabilityContract: 'document.layout',
} as const);

export const labDocumentOcrDescriptor = Object.freeze({
  id: 'document.ocr', label: 'Recognize page text', labelKey: 'CapabilityTests.documentOcr.label', group: 'media', section: 'image',
  summary: 'Read the words on a page and save their positions.', summaryKey: 'CapabilityTests.documentOcr.summary',
  surface: 'sdk.localApp.ai.scenarioJobs.submit:document-ocr', execution: 'runtime-sdk', capabilityContract: 'document.ocr',
} as const);

export const labTextRerankDescriptor = Object.freeze({
  id: 'text.rerank', label: 'Rank passages', labelKey: 'CapabilityTests.textRerank.label', group: 'text', section: 'embed',
  summary: 'Rank candidate passages by relevance to a query.', summaryKey: 'CapabilityTests.textRerank.summary',
  surface: 'sdk.localApp.ai.scenario.execute:text-rerank', execution: 'runtime-sdk', capabilityContract: 'text.rerank',
} as const);

export const labHandLandmarksDescriptor = Object.freeze({
  id: 'vision.hand_landmarks', label: 'Hand landmarks', labelKey: 'CapabilityTests.handLandmarks.label', group: 'media', section: 'image',
  summary: 'Locate wrists and finger joints in a still image.', summaryKey: 'CapabilityTests.handLandmarks.summary',
  surface: 'sdk.localApp.ai.scenarioJobs.submit:vision-hand-landmarks', execution: 'runtime-sdk', capabilityContract: 'vision.hand_landmarks',
} as const);

export const labFaceTrackDescriptor = Object.freeze({
  id: 'vision.face_track', label: 'Facial motion capture', labelKey: 'CapabilityTests.faceTrack.label', group: 'media', section: 'video',
  summary: 'Save facial expressions and head and eye motion from a video of one person as JSON.', summaryKey: 'CapabilityTests.faceTrack.summary',
  surface: 'sdk.localApp.ai.scenarioJobs.submit:vision-face-track', execution: 'runtime-sdk', capabilityContract: 'vision.face_track',
} as const);

export const labHeadReconstructDescriptor = Object.freeze({
  id: 'vision.head_reconstruct', label: '3D head reconstruction', labelKey: 'CapabilityTests.headReconstruct.label', group: 'media', section: 'image',
  summary: 'Create a rigged GLB head model from a photo of one person.', summaryKey: 'CapabilityTests.headReconstruct.summary',
  surface: 'sdk.localApp.ai.scenarioJobs.submit:vision-head-reconstruct', execution: 'runtime-sdk', capabilityContract: 'vision.head_reconstruct',
} as const);

export const labNormalMapDescriptor = Object.freeze({
  id: 'image.normal_map', label: 'Material normal map', labelKey: 'CapabilityTests.normalMap.label', group: 'media', section: 'image',
  summary: 'Generate a material normal map from a texture photograph.', summaryKey: 'CapabilityTests.normalMap.summary',
  surface: 'sdk.localApp.ai.scenarioJobs.submit:image-normal-map', execution: 'runtime-sdk', capabilityContract: 'image.normal_map',
} as const);

export const labPortraitDescriptor = Object.freeze({
  id:'video.portrait.animate', label:'Portrait animation', labelKey:'CapabilityTests.portrait.label', group:'media', section:'video',
  summary:'Animate one portrait with a voice track.',summaryKey:'CapabilityTests.portrait.summary',
  surface:'sdk.localApp.ai.scenarioJobs:video-portrait-animate + ai.visualSessions',execution:'runtime-sdk',capabilityContract:'video.portrait.animate',
} as const);
export const labTransformDescriptor = Object.freeze({
  id:'video.transform', label:'Video transformation', labelKey:'CapabilityTests.transform.label', group:'media', section:'video',
  summary:'Edit a video or a camera stream with an explicit operation.',summaryKey:'CapabilityTests.transform.summary',
  surface:'sdk.localApp.ai.scenarioJobs:video-transform + ai.visualSessions',execution:'runtime-sdk',capabilityContract:'video.transform',
} as const);

export const labCapabilityTestDescriptors = Object.freeze([
  labPortraitDescriptor,
  labTransformDescriptor,
  labSoundEffectDescriptor,
  labDocumentLayoutDescriptor,
  labDocumentOcrDescriptor,
  labTextRerankDescriptor,
  labHandLandmarksDescriptor,
  labFaceTrackDescriptor,
  labHeadReconstructDescriptor,
  labNormalMapDescriptor,
  labAppFilesDescriptor,
  labSpeakerEmbeddingDescriptor,
  labTextAnnotateDescriptor,
  labTextToolsDescriptor,
  labTextDecideDescriptor,
  labTextConversationDescriptor,
  labChatSessionDescriptor,
  labImageFaceSwapDescriptor,
  labVideoFaceSwapDescriptor,
  labImageUpscaleDescriptor,
  labVideoUpscaleDescriptor,
  labAiRealtimeDescriptor,
] as const);

const labLocalRouteOnlyTestIds: ReadonlySet<string> = new Set<LabCapabilityTestId>([
  'document.layout', 'document.ocr', 'vision.hand_landmarks', 'vision.face_track', 'vision.head_reconstruct',
  'image.normal_map', 'audio.speaker.embed', 'text.annotate', 'image.face_swap', 'video.face_swap', 'image.upscale',
]);

export function isLabLocalRouteOnlyCapability(capabilityId: string): boolean {
  return labLocalRouteOnlyTestIds.has(capabilityId);
}
