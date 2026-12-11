import { base64decode, base64encode } from '@protobuf-ts/runtime';
import type { RuntimeTypedClient } from '../../core-generated/runtime-typed-client.js';
import { VideoTransformOperation } from '../../core-generated/runtime-protobuf/runtime/v1/ai.js';
import {
  MediaInputRole,
  MediaKind,
  VoiceReferenceKind,
} from '../../core-generated/runtime-protobuf/runtime/v1/common.js';
import {
  AiRealtimeAudioCodec,
  VisualReferenceKind,
  VisualSessionEndReason,
  type AppendVisualSessionInputRequest,
  type OpenVisualSessionRequest,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai_realtime.js';
import type {
  CloseVisualSessionResponse,
  InterruptVisualSessionResponse,
  VisualPresentation,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai_realtime.js';
import {
  toRuntimeAppAIConfigSelection,
  toRuntimeRoutePolicyConstraint,
  type NimiAppAIConfigSelection,
  type NimiRoutePolicyConstraint,
} from '../ai/capability-configuration.js';
import {
  asRecord,
  decimalCursor,
  localAppProjectionError,
  projectionText,
  nonNegativeInteger,
} from './local-app-runtime-platform-validation.js';

export const transformOperations = {
  style_transfer: VideoTransformOperation.STYLE_TRANSFER,
  virtual_tryon: VideoTransformOperation.VIRTUAL_TRYON,
  subject_replacement: VideoTransformOperation.SUBJECT_REPLACEMENT,
  background_replacement: VideoTransformOperation.BACKGROUND_REPLACEMENT,
  lip_sync: VideoTransformOperation.LIP_SYNC,
} as const;
export type CameraEdit = {
  readonly transformKind: Exclude<keyof typeof transformOperations, 'lip_sync'>;
  readonly instruction: string;
  readonly imageArtifactIds?: readonly string[];
};
export type NimiVisualSessionOpen = {
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
} & (
  | { readonly mode?: 'portrait'; readonly portraitArtifactId: string; readonly resolution?: string }
  | {
      readonly mode: 'hosted-conversation';
      readonly portraitArtifactId: string;
      readonly persona: string;
      readonly voiceAssetId?: string;
      readonly resolution?: string;
    }
  | ({ readonly mode: 'camera-transform' } & CameraEdit)
);
import type { NimiRealtimeAudioFormat } from './local-app-runtime-platform-realtime.js';

type Scope = { readonly visualSessionId: string; readonly generation: string };
type Sequence = Scope & { readonly sequence: string };
type ControlInput = Sequence &
  (
    | { readonly kind: 'reply-text' | 'action' | 'user-text'; readonly text: string }
    | {
        readonly kind: 'scene';
        readonly referenceKind: 'object' | 'garment' | 'background';
        readonly imageArtifactId: string;
        readonly instruction?: string;
      }
    | ({ readonly kind: 'camera-edit' } & CameraEdit)
  );
type Input = ControlInput | (Sequence & { readonly kind: 'pcm'; readonly pcm: Uint8Array });
type ShellInput = ControlInput | (Sequence & { readonly kind: 'pcm'; readonly pcmBase64: string });
type Close = Pick<Scope, 'visualSessionId'>;
export type NimiVisualSessionOpened = Scope & { readonly presentation: VisualPresentation; readonly inputAudio: NimiRealtimeAudioFormat | null };
export type NimiVisualSessionTerminalEvent = { readonly endReason: 'closed' | 'remote-disconnected' };

export interface NimiVisualSessionClient {
  open(input: NimiVisualSessionOpen): Promise<NimiVisualSessionOpened>;
  append(input: Input): Promise<void>;
  interrupt(input: Scope): Promise<InterruptVisualSessionResponse>;
  waitForEnd(input: Close): Promise<NimiVisualSessionTerminalEvent>;
  close(input: Close): Promise<CloseVisualSessionResponse>;
}

export interface NimiVisualSessionShell {
  open(input: NimiVisualSessionOpen): Promise<unknown>;
  append(input: ShellInput): Promise<unknown>;
  interrupt(input: Scope): Promise<unknown>;
  waitForEnd(input: Close): Promise<unknown>;
  close(input: Close): Promise<unknown>;
}

export function createNimiVisualSessionClient(shell: NimiVisualSessionShell): NimiVisualSessionClient {
  return {
    async open(input) {
      const opened = asRecord(await shell.open(input));
      if (!opened) return localAppProjectionError('visual session');
      const visualSessionId = projectionText(opened.visualSessionId, 'visual session ID');
      try {
        const grant = asRecord(opened.presentation);
        if (!grant) return localAppProjectionError('visual session presentation');
        return {
          visualSessionId,
          generation: decimalCursor(opened.generation, 'visual generation'),
          inputAudio: projectAudio(opened.inputAudio),
          presentation: {
            transport: projectionText(grant.transport, 'media transport'),
            applicationId: projectionText(grant.applicationId, 'media application'),
            channelId: projectionText(grant.channelId, 'media channel'),
            participantId: projectionText(grant.participantId, 'media participant'),
            joinToken: projectionText(grant.joinToken, 'media join credential'),
            expiresAtUnixSeconds: decimalCursor(grant.expiresAtUnixSeconds, 'media credential expiry'),
            renderParticipantId: typeof grant.renderParticipantId === 'string' ? grant.renderParticipantId : '',
          },
        };
      } catch (error) {
        await shell.close({ visualSessionId });
        throw error;
      }
    },
    async append(input) {
      if (input.kind === 'pcm') {
        const { pcm, ...scope } = input;
        await shell.append({ ...scope, pcmBase64: base64encode(pcm) });
      } else {
        await shell.append(input);
      }
    },
    async interrupt(scope) {
      const reply = asRecord(await shell.interrupt(scope));
      if (!reply || typeof reply.interruptSent !== 'boolean') return localAppProjectionError('visual interrupt');
      return { generation: decimalCursor(reply.generation, 'visual generation'), interruptSent: reply.interruptSent };
    },
    async waitForEnd(scope) {
      const reply = asRecord(await shell.waitForEnd(scope));
      if (reply?.endReason !== 'closed' && reply?.endReason !== 'remote-disconnected') {
        return localAppProjectionError('visual session end');
      }
      return { endReason: reply.endReason };
    },
    async close(scope) {
      const reply = asRecord(await shell.close(scope));
      if (!reply || typeof reply.ended !== 'boolean') return localAppProjectionError('visual closure');
      return { ended: reply.ended };
    },
  };
}

function projectAudio(value: unknown): NimiRealtimeAudioFormat | null {
  if (value === null) return null;
  const format = asRecord(value);
  if (format?.codec !== 'pcm-s16le') return localAppProjectionError('visual session audio format');
  const number = (value: unknown, field: string, min: number, max: number) => {
    const result = nonNegativeInteger(value, field);
    if (result < min || result > max) return localAppProjectionError(field);
    return result;
  };
  return {
    codec: format.codec,
    sampleRateHz: number(format.sampleRateHz, 'visual sample rate', 8000, 192000),
    channelCount: number(format.channelCount, 'visual channel count', 1, 2) as 1 | 2,
    frameDurationMs: number(format.frameDurationMs, 'visual frame duration', 1, 100),
    maximumFrameBytes: number(format.maximumFrameBytes, 'visual frame size', 1, 65536),
  };
}

type Runtime = Pick<
  RuntimeTypedClient,
  'openVisualSession' | 'appendVisualSessionInput' | 'interruptVisualSession' | 'closeVisualSession' | 'readVisualSessionEvents'
>;
function cameraSpec(edit: CameraEdit) {
  return {
    transformKind: transformOperations[edit.transformKind],
    instruction: edit.instruction,
    text: '',
    inputs: (edit.imageArtifactIds ?? []).map((artifactId) => ({
      role: MediaInputRole.REFERENCE,
      mediaKind: MediaKind.IMAGE,
      ref: { source: { oneofKind: 'artifactId' as const, artifactId }, displayName: '' },
    })),
  };
}

function visualSource(input: NimiVisualSessionOpen): OpenVisualSessionRequest['source'] {
  if (input.mode === 'camera-transform') return { oneofKind: 'cameraTransform', cameraTransform: cameraSpec(input) };
  const portrait = { portraitArtifactId: input.portraitArtifactId, resolution: input.resolution ?? '' };
  if (input.mode === 'hosted-conversation')
    return {
      oneofKind: 'hostedConversation',
      hostedConversation: {
        ...portrait,
        persona: input.persona,
        voice: input.voiceAssetId
          ? {
              kind: VoiceReferenceKind.VOICE_ASSET,
              reference: { oneofKind: 'voiceAssetId', voiceAssetId: input.voiceAssetId },
            }
          : undefined,
      },
    };
  return { oneofKind: 'portrait', portrait };
}
function visualInput(input: ShellInput): AppendVisualSessionInputRequest['input'] {
  switch (input.kind) {
    case 'pcm':
      return { oneofKind: 'pcmAudio', pcmAudio: base64decode(input.pcmBase64) };
    case 'reply-text':
      return { oneofKind: 'replyText', replyText: input.text };
    case 'action':
      return { oneofKind: 'action', action: input.text };
    case 'user-text':
      return { oneofKind: 'userText', userText: input.text };
    case 'camera-edit':
      return { oneofKind: 'cameraEdit', cameraEdit: cameraSpec(input) };
    case 'scene':
      return {
        oneofKind: 'scene',
        scene: {
          kind: {
            object: VisualReferenceKind.OBJECT,
            garment: VisualReferenceKind.GARMENT,
            background: VisualReferenceKind.BACKGROUND,
          }[input.referenceKind],
          imageArtifactId: input.imageArtifactId,
          instruction: input.instruction ?? '',
        },
      };
  }
}
export function createNimiVisualSessionRuntimeShell(runtime: Runtime) {
  return {
    async open(input) {
      const opened = await runtime.openVisualSession({
        selection: toRuntimeAppAIConfigSelection(input.selection),
        routePolicy: toRuntimeRoutePolicyConstraint(input.routePolicy),
        source: visualSource(input),
      });
      return {
        visualSessionId: opened.visualSessionId,
        generation: opened.generation,
        presentation: opened.presentation && { ...opened.presentation },
        inputAudio: opened.inputAudio && { ...opened.inputAudio,
          codec: opened.inputAudio.codec === AiRealtimeAudioCodec.PCM_S16LE ? 'pcm-s16le' : 'invalid',
        } || null,
      };
    },
    append: (input) =>
      runtime.appendVisualSessionInput({
        visualSessionId: input.visualSessionId,
        generation: input.generation,
        sequence: input.sequence,
        input: visualInput(input),
      }),
    interrupt: async (scope) => ({ ...await runtime.interruptVisualSession(scope) }),
    async waitForEnd(scope) {
      for await (const event of runtime.readVisualSessionEvents(scope)) {
        return { endReason: event.endReason === VisualSessionEndReason.CLOSED ? 'closed'
          : event.endReason === VisualSessionEndReason.REMOTE_DISCONNECTED ? 'remote-disconnected' : 'invalid' };
      }
      return localAppProjectionError('visual session end');
    },
    close: async (scope) => ({ ...await runtime.closeVisualSession(scope) }),
  } satisfies NimiVisualSessionShell;
}
