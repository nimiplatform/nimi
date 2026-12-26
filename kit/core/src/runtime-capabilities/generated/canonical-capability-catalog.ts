// GENERATED FILE — DO NOT EDIT.
// Source: config/platform-canonical-capability-catalog.yaml
// Emitter: scripts/gen-canonical-capability-catalog.mjs
// Authority: P-CAPCAT-001 / P-CAPCAT-002 / P-CAPCAT-003 / P-CAPCAT-004

export type CanonicalCapabilitySectionId =
  | 'chat'
  | 'tts'
  | 'stt'
  | 'image'
  | 'video'
  | 'embed'
  | 'voice'
  | 'world'
  | 'music'
  | 'realtime';

export type CanonicalCapabilityEditorKind =
  | 'text'
  | 'image'
  | 'video'
  | 'audio-transcribe'
  | 'audio-synthesize'
  | 'voice-create'
  | null;

export type CanonicalCapabilityRuntimeEvidenceClass =
  | 'turn'
  | 'job'
  | 'workflow'
  | 'session'
  | 'job-and-session';

export type CanonicalCapabilitySourceTable =
  | 'provider-capabilities'
  | 'local-adapter-routing';

export interface CanonicalCapabilitySourceRef {
  readonly table: CanonicalCapabilitySourceTable;
  readonly capability: string;
}

export interface CanonicalCapabilityI18nKeys {
  readonly title: string;
  readonly subtitle: string;
  readonly detail: string;
}

export interface CanonicalCapabilityGovernance {
  readonly owner: string;
  readonly dataMovement: string;
  readonly retention: string;
  readonly revocation: string;
  readonly auditSource: string;
}

export interface CanonicalCapabilityDescriptor {
  readonly capabilityId: string;
  readonly section: CanonicalCapabilitySectionId;
  readonly editorKind: CanonicalCapabilityEditorKind;
  readonly sourceRef: CanonicalCapabilitySourceRef;
  readonly additionalRuntimeTables: ReadonlyArray<CanonicalCapabilitySourceRef>;
  readonly i18nKeys: CanonicalCapabilityI18nKeys;
  readonly runtimeEvidenceClass: CanonicalCapabilityRuntimeEvidenceClass;
  readonly governance: CanonicalCapabilityGovernance;
}

export interface CanonicalCapabilityDeferredEntry {
  readonly capability: string;
  readonly table: CanonicalCapabilitySourceTable;
  readonly reason: string;
  readonly sourceRule: string;
}

export const CANONICAL_CAPABILITY_CATALOG: ReadonlyArray<CanonicalCapabilityDescriptor> = Object.freeze([
  Object.freeze({
    capabilityId: 'audio.separate',
    section: 'music',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'audio.separate',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'audio.separate',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.audioSeparate.title',
      subtitle: 'AIConfig.capability.audioSeparate.subtitle',
      detail: 'AIConfig.capability.audioSeparate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-audio-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-audio-policy',
      revocation: 'route-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'audio.sound_effect.generate',
    section: 'music',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'audio.sound_effect.generate',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.soundEffectGenerate.title',
      subtitle: 'AIConfig.capability.soundEffectGenerate.subtitle',
      detail: 'AIConfig.capability.soundEffectGenerate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-audio-route',
      dataMovement: 'cloud-by-selected-route',
      retention: 'runtime-artifact-policy',
      revocation: 'route-or-artifact-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'audio.speaker.embed',
    section: 'stt',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'audio.speaker.embed',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.audioSpeakerEmbed.title',
      subtitle: 'AIConfig.capability.audioSpeakerEmbed.subtitle',
      detail: 'AIConfig.capability.audioSpeakerEmbed.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-speaker-representation',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'audio.synthesize',
    section: 'tts',
    editorKind: 'audio-synthesize',
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'audio.synthesize',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'local-adapter-routing',
        capability: 'audio.synthesize',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.audioSynthesize.title',
      subtitle: 'AIConfig.capability.audioSynthesize.subtitle',
      detail: 'AIConfig.capability.audioSynthesize.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-audio-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-audio-policy',
      revocation: 'route-or-connector-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'audio.transcribe',
    section: 'stt',
    editorKind: 'audio-transcribe',
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'audio.transcribe',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'local-adapter-routing',
        capability: 'audio.transcribe',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.audioTranscribe.title',
      subtitle: 'AIConfig.capability.audioTranscribe.subtitle',
      detail: 'AIConfig.capability.audioTranscribe.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-audio-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-audio-policy',
      revocation: 'route-or-connector-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'audio.voice.convert',
    section: 'music',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'audio.voice.convert',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'audio.voice.convert',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.audioVoiceConvert.title',
      subtitle: 'AIConfig.capability.audioVoiceConvert.subtitle',
      detail: 'AIConfig.capability.audioVoiceConvert.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-music-route',
      dataMovement: 'local-only',
      retention: 'runtime-artifact-policy',
      revocation: 'route-or-artifact-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'document.layout',
    section: 'image',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'document.layout',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.documentLayout.title',
      subtitle: 'AIConfig.capability.documentLayout.subtitle',
      detail: 'AIConfig.capability.documentLayout.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-document-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'document.ocr',
    section: 'image',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'document.ocr',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.documentOcr.title',
      subtitle: 'AIConfig.capability.documentOcr.subtitle',
      detail: 'AIConfig.capability.documentOcr.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-document-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'image.face_swap',
    section: 'image',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'image.face_swap',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.imageFaceSwap.title',
      subtitle: 'AIConfig.capability.imageFaceSwap.subtitle',
      detail: 'AIConfig.capability.imageFaceSwap.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-image-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'image.generate',
    section: 'image',
    editorKind: 'image',
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'image.generate',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'local-adapter-routing',
        capability: 'image.generate',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.imageGenerate.title',
      subtitle: 'AIConfig.capability.imageGenerate.subtitle',
      detail: 'AIConfig.capability.imageGenerate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-media-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-artifact-policy',
      revocation: 'route-or-artifact-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'image.normal_map',
    section: 'image',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'image.normal_map',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'image.normal_map',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.normalMap.title',
      subtitle: 'AIConfig.capability.normalMap.subtitle',
      detail: 'AIConfig.capability.normalMap.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-image-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'image.upscale',
    section: 'image',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'image.upscale',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'image.upscale',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.imageUpscale.title',
      subtitle: 'AIConfig.capability.imageUpscale.subtitle',
      detail: 'AIConfig.capability.imageUpscale.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-image-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'music.generate',
    section: 'music',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'music.generate',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'local-adapter-routing',
        capability: 'music.generate',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.musicGenerate.title',
      subtitle: 'AIConfig.capability.musicGenerate.subtitle',
      detail: 'AIConfig.capability.musicGenerate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-music-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-artifact-policy',
      revocation: 'route-or-artifact-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'music.transcribe',
    section: 'music',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'music.transcribe',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'music.transcribe',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.musicTranscribe.title',
      subtitle: 'AIConfig.capability.musicTranscribe.subtitle',
      detail: 'AIConfig.capability.musicTranscribe.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-music-route',
      dataMovement: 'local-only',
      retention: 'runtime-artifact-policy',
      revocation: 'route-or-artifact-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'realtime.interact',
    section: 'realtime',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'realtime.interact',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.realtimeInteract.title',
      subtitle: 'AIConfig.capability.realtimeInteract.subtitle',
      detail: 'AIConfig.capability.realtimeInteract.detail',
    }),
    runtimeEvidenceClass: 'session',
    governance: Object.freeze({
      owner: 'runtime-realtime-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'session-ephemeral',
      revocation: 'session-route-or-connector-owner',
      auditSource: 'runtime-realtime-lifecycle',
    }),
  }),
  Object.freeze({
    capabilityId: 'text.annotate',
    section: 'chat',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'text.annotate',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.textAnnotate.title',
      subtitle: 'AIConfig.capability.textAnnotate.subtitle',
      detail: 'AIConfig.capability.textAnnotate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-text-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'text.decide',
    section: 'chat',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'text.decide',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'text.decide',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.textDecide.title',
      subtitle: 'AIConfig.capability.textDecide.subtitle',
      detail: 'AIConfig.capability.textDecide.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-text-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-connector-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'text.embed',
    section: 'embed',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'text.embed',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.textEmbed.title',
      subtitle: 'AIConfig.capability.textEmbed.subtitle',
      detail: 'AIConfig.capability.textEmbed.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-memory-route',
      dataMovement: 'local-or-cloud-by-embedding-route',
      retention: 'runtime-memory-policy',
      revocation: 'memory-policy-or-route-owner',
      auditSource: 'runtime-memory-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'text.generate',
    section: 'chat',
    editorKind: 'text',
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'text.generate',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.textGenerate.title',
      subtitle: 'AIConfig.capability.textGenerate.subtitle',
      detail: 'AIConfig.capability.textGenerate.detail',
    }),
    runtimeEvidenceClass: 'turn',
    governance: Object.freeze({
      owner: 'runtime-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'chat-app-retains-no-provider-payload',
      revocation: 'change-runtime-route-or-revoke-connector',
      auditSource: 'runtime-route-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'text.rerank',
    section: 'embed',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'text.rerank',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.textRerank.title',
      subtitle: 'AIConfig.capability.textRerank.subtitle',
      detail: 'AIConfig.capability.textRerank.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-text-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-connector-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'video.face_swap',
    section: 'video',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'video.face_swap',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.videoFaceSwap.title',
      subtitle: 'AIConfig.capability.videoFaceSwap.subtitle',
      detail: 'AIConfig.capability.videoFaceSwap.detail',
    }),
    runtimeEvidenceClass: 'job-and-session',
    governance: Object.freeze({
      owner: 'runtime-video-route',
      dataMovement: 'local-by-selected-route',
      retention: 'job-artifacts-and-session-ephemeral',
      revocation: 'job-or-session-owner',
      auditSource: 'scenario-job-and-video-session-lifecycle',
    }),
  }),
  Object.freeze({
    capabilityId: 'video.generate',
    section: 'video',
    editorKind: 'video',
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'video.generate',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'local-adapter-routing',
        capability: 'video.generate',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.videoGenerate.title',
      subtitle: 'AIConfig.capability.videoGenerate.subtitle',
      detail: 'AIConfig.capability.videoGenerate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-media-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-artifact-policy',
      revocation: 'route-or-artifact-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'video.portrait.animate',
    section: 'video',
    editorKind: 'video',
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'video.portrait.animate',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.videoPortraitAnimate.title',
      subtitle: 'AIConfig.capability.videoPortraitAnimate.subtitle',
      detail: 'AIConfig.capability.videoPortraitAnimate.detail',
    }),
    runtimeEvidenceClass: 'job-and-session',
    governance: Object.freeze({
      owner: 'runtime-media-route',
      dataMovement: 'cloud-by-selected-route',
      retention: 'job-artifacts-and-session-ephemeral',
      revocation: 'job-or-session-owner',
      auditSource: 'scenario-job-and-video-session-lifecycle',
    }),
  }),
  Object.freeze({
    capabilityId: 'video.transform',
    section: 'video',
    editorKind: 'video',
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'video.transform',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.videoTransform.title',
      subtitle: 'AIConfig.capability.videoTransform.subtitle',
      detail: 'AIConfig.capability.videoTransform.detail',
    }),
    runtimeEvidenceClass: 'job-and-session',
    governance: Object.freeze({
      owner: 'runtime-media-route',
      dataMovement: 'cloud-by-selected-route',
      retention: 'job-artifacts-and-session-ephemeral',
      revocation: 'job-or-session-owner',
      auditSource: 'scenario-job-and-video-session-lifecycle',
    }),
  }),
  Object.freeze({
    capabilityId: 'video.upscale',
    section: 'video',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'video.upscale',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'video.upscale',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.videoUpscale.title',
      subtitle: 'AIConfig.capability.videoUpscale.subtitle',
      detail: 'AIConfig.capability.videoUpscale.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-video-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'vision.face_track',
    section: 'video',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'vision.face_track',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'vision.face_track',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.faceTrack.title',
      subtitle: 'AIConfig.capability.faceTrack.subtitle',
      detail: 'AIConfig.capability.faceTrack.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-video-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'vision.hand_landmarks',
    section: 'image',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'vision.hand_landmarks',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'vision.hand_landmarks',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.handLandmarks.title',
      subtitle: 'AIConfig.capability.handLandmarks.subtitle',
      detail: 'AIConfig.capability.handLandmarks.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-image-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'vision.head_reconstruct',
    section: 'image',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'vision.head_reconstruct',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'vision.head_reconstruct',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.headReconstruct.title',
      subtitle: 'AIConfig.capability.headReconstruct.subtitle',
      detail: 'AIConfig.capability.headReconstruct.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-image-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'vision.locate',
    section: 'image',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'local-adapter-routing',
      capability: 'vision.locate',
    }),
    additionalRuntimeTables: Object.freeze([
      Object.freeze({
        table: 'provider-capabilities',
        capability: 'vision.locate',
      }),
    ]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.visionLocate.title',
      subtitle: 'AIConfig.capability.visionLocate.subtitle',
      detail: 'AIConfig.capability.visionLocate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-vision-route',
      dataMovement: 'local-by-selected-route',
      retention: 'runtime-scenario-job-policy',
      revocation: 'route-or-job-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'voice.create',
    section: 'tts',
    editorKind: 'voice-create',
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'voice.create',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.voiceCreate.title',
      subtitle: 'AIConfig.capability.voiceCreate.subtitle',
      detail: 'AIConfig.capability.voiceCreate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-voice-creation',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-voice-asset-policy',
      revocation: 'runtime-voice-asset-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
  Object.freeze({
    capabilityId: 'world.generate',
    section: 'world',
    editorKind: null,
    sourceRef: Object.freeze({
      table: 'provider-capabilities',
      capability: 'world.generate',
    }),
    additionalRuntimeTables: Object.freeze([]),
    i18nKeys: Object.freeze({
      title: 'AIConfig.capability.worldGenerate.title',
      subtitle: 'AIConfig.capability.worldGenerate.subtitle',
      detail: 'AIConfig.capability.worldGenerate.detail',
    }),
    runtimeEvidenceClass: 'job',
    governance: Object.freeze({
      owner: 'runtime-world-route',
      dataMovement: 'local-or-cloud-by-selected-route',
      retention: 'runtime-artifact-policy',
      revocation: 'route-or-artifact-owner',
      auditSource: 'runtime-scenario-job-evidence',
    }),
  }),
]);

export const CANONICAL_CAPABILITY_CATALOG_BY_ID: Readonly<Record<string, CanonicalCapabilityDescriptor>> = Object.freeze(
  CANONICAL_CAPABILITY_CATALOG.reduce<Record<string, CanonicalCapabilityDescriptor>>((acc, row) => {
    acc[row.capabilityId] = row;
    return acc;
  }, {}),
);

export const CANONICAL_CAPABILITY_IDS: ReadonlyArray<string> = Object.freeze(
  CANONICAL_CAPABILITY_CATALOG.map((row) => row.capabilityId),
);

export const CANONICAL_CAPABILITY_DEFERRED: ReadonlyArray<CanonicalCapabilityDeferredEntry> = Object.freeze([
]);
