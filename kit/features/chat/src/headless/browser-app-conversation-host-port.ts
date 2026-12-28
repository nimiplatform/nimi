import type {
  AppConversationHostImagePickResult,
  AppConversationHostPlaybackResult,
  AppConversationHostPort,
  AppConversationHostPreviewResult,
  AppConversationHostRecordingResult,
  AppConversationHostUnavailable,
} from './app-conversation-entry-session.js';

const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_BROWSER_VOICE_RECORDING_MS = 5 * 60 * 1_000;

function unavailable(reasonCode: string, message: string): AppConversationHostUnavailable {
  return Object.freeze({ status: 'unavailable', reasonCode, message });
}

function copyBytes(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function microphoneUnavailable(error: unknown): AppConversationHostUnavailable {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return unavailable('MICROPHONE_PERMISSION_DENIED', 'Microphone permission was not granted.');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return unavailable('MICROPHONE_DEVICE_UNAVAILABLE', 'No microphone is available.');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return unavailable('MICROPHONE_DEVICE_BUSY', 'The microphone could not be opened.');
  }
  return unavailable('MICROPHONE_UNAVAILABLE', 'Microphone recording is unavailable.');
}

type ActiveBrowserRecording = {
  readonly finish: () => Promise<AppConversationHostRecordingResult>;
  readonly cancel: () => void;
};

function recordingCancelled() {
  return unavailable('RECORDING_CANCELLED', 'Voice recording was cancelled.');
}

async function readRecording(recorder: MediaRecorder, chunks: Blob[]): Promise<AppConversationHostRecordingResult> {
  // MediaRecorder includes codec parameters. Runtime validates the container and inspects the bytes.
  const recordedType = recorder.mimeType || chunks.find((chunk) => chunk.type)?.type || '';
  const mimeType = recordedType.split(';', 1)[0]!.trim().toLowerCase();
  if (!mimeType.startsWith('audio/') || chunks.length === 0) {
    return unavailable('RECORDED_AUDIO_UNAVAILABLE', 'Recorded audio is unavailable.');
  }
  try {
    const bytes = new Uint8Array(await new Blob(chunks, { type: mimeType }).arrayBuffer());
    if (bytes.byteLength === 0) {
      return unavailable('RECORDED_AUDIO_UNAVAILABLE', 'Recorded audio is empty.');
    }
    return Object.freeze({ status: 'recorded', mimeType, bytes });
  } catch {
    return unavailable('RECORDED_AUDIO_UNAVAILABLE', 'Recorded audio could not be read.');
  }
}

function startRecording(
  stream: MediaStream,
  Recorder: typeof MediaRecorder,
  onInterrupted: (reason: AppConversationHostUnavailable) => void,
): ActiveBrowserRecording | AppConversationHostUnavailable {
  const tracks = stream.getAudioTracks();
  const live = () => stream.active && tracks.length > 0 && tracks.every(track => track.readyState === 'live');
  if (!live()) {
    for (const track of stream.getTracks()) track.stop();
    return unavailable('MICROPHONE_DEVICE_UNAVAILABLE', 'No live microphone is available.');
  }

  let recorder: MediaRecorder;
  try {
    recorder = new Recorder(stream);
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    return microphoneUnavailable(error);
  }

  const chunks: Blob[] = [];
  let resolve!: (result: AppConversationHostRecordingResult) => void;
  const completion = new Promise<AppConversationHostRecordingResult>(accept => { resolve = accept; });
  let phase: 'starting' | 'recording' | 'finishing' = 'starting';
  let released = false;
  let settled = false;
  let limitTimer: ReturnType<typeof setTimeout> | null = null;
  const release = () => {
    if (released) return;
    released = true;
    stream.removeEventListener('inactive', interrupted);
    for (const track of tracks) track.removeEventListener('ended', interrupted);
    for (const track of stream.getTracks()) track.stop();
  };
  const settle = (result: AppConversationHostRecordingResult) => {
    if (settled) return;
    settled = true;
    if (limitTimer !== null) {
      clearTimeout(limitTimer);
      limitTimer = null;
    }
    recorder.ondataavailable = null;
    recorder.onerror = null;
    recorder.onstop = null;
    chunks.length = 0;
    if (recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { /* Always release the device below. */ }
    }
    release();
    resolve(result);
  };
  const interrupted = () => {
    if (settled) return;
    const failure = unavailable('MICROPHONE_UNAVAILABLE', 'Voice recording was interrupted. The incomplete recording was discarded.');
    settle(failure);
    if (phase === 'recording') onInterrupted(failure);
  };
  for (const track of tracks) track.addEventListener('ended', interrupted);
  stream.addEventListener('inactive', interrupted);
  recorder.ondataavailable = event => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.onerror = interrupted;
  recorder.onstop = () => {
    if (phase !== 'finishing') return interrupted();
    void readRecording(recorder, chunks).then(settle);
  };
  try {
    recorder.start();
  } catch (error) {
    const failure = microphoneUnavailable(error);
    settle(failure);
    return failure;
  }

  if (settled || recorder.state !== 'recording' || !live()) {
    const failure = unavailable('MICROPHONE_DEVICE_UNAVAILABLE', 'The microphone stopped before recording started.');
    settle(failure);
    return failure;
  }
  phase = 'recording';
  // @nimi-authority: rule.nimi.runtime.agent-participation.r180
  limitTimer = setTimeout(() => {
    if (settled) return;
    const failure = unavailable('MICROPHONE_RECORDING_LIMIT_EXCEEDED', 'Voice recording stopped after 5 minutes. Start a new recording if you want to try again.');
    settle(failure);
    if (phase === 'recording') onInterrupted(failure);
  }, MAX_BROWSER_VOICE_RECORDING_MS);
  return {
    cancel: () => settle(recordingCancelled()),
    finish: () => {
      if (!settled && phase === 'recording') {
        phase = 'finishing';
        if (!live() || recorder.state === 'inactive') {
          interrupted();
        } else {
          try { recorder.stop(); } catch { interrupted(); }
          release();
        }
      }
      return completion;
    },
  };
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-061
export function createBrowserAppConversationHostPort(): AppConversationHostPort {
  const previewUrls = new Map<string, string>();
  let previewSequence = 0;
  let playbackAudio: HTMLAudioElement | null = null;
  let playbackUrl: string | null = null;
  let activeRecording: ActiveBrowserRecording | null = null;
  let recordingGeneration = 0;
  let recordingStarting = false;

  const releaseObjectUrl = (url: string) => {
    if (typeof globalThis.URL?.revokeObjectURL === 'function') {
      globalThis.URL.revokeObjectURL(url);
    }
  };

  const stopPlayback = () => {
    const audio = playbackAudio;
    const url = playbackUrl;
    playbackAudio = null;
    playbackUrl = null;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
        audio.src = '';
      } catch {
        // Host cleanup failure does not alter canonical Conversation truth.
      }
    }
    if (url) releaseObjectUrl(url);
  };

  const cancelRecording = async () => {
    recordingGeneration += 1;
    activeRecording?.cancel();
    activeRecording = null;
  };

  const finish = async (): Promise<AppConversationHostRecordingResult> => {
    const recording = activeRecording;
    if (!recording) return unavailable('RECORDED_AUDIO_UNAVAILABLE', 'There is no active recording.');
    const result = await recording.finish();
    if (activeRecording !== recording) return recordingCancelled();
    activeRecording = null;
    return result;
  };

  const start: AppConversationHostPort['voiceInput']['start'] = async (onInterrupted) => {
    if (recordingStarting || activeRecording) {
      return unavailable('MICROPHONE_BUSY', 'Microphone recording is already starting or active.');
    }
    const mediaDevices = globalThis.navigator?.mediaDevices;
    const MediaRecorderConstructor = globalThis.MediaRecorder;
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function'
      || typeof MediaRecorderConstructor !== 'function' || typeof globalThis.Blob !== 'function') {
      return unavailable('MEDIA_RECORDER_UNAVAILABLE', 'Browser voice recording APIs are unavailable.');
    }
    recordingStarting = true;
    const generation = ++recordingGeneration;
    let stream: MediaStream;
    try {
      stream = await mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      recordingStarting = false;
      return generation === recordingGeneration ? microphoneUnavailable(error) : recordingCancelled();
    }
    recordingStarting = false;
    if (generation !== recordingGeneration) {
      for (const track of stream.getTracks()) track.stop();
      return recordingCancelled();
    }

    const recording = startRecording(stream, MediaRecorderConstructor, reason => {
      if (generation !== recordingGeneration) return;
      activeRecording = null;
      onInterrupted(reason);
    });
    if ('status' in recording) return recording;
    activeRecording = recording;
    return Object.freeze({ status: 'recording' as const });
  };

  return Object.freeze({
    playback: Object.freeze({
      play: async (
        input: Parameters<AppConversationHostPort['playback']['play']>[0],
      ): Promise<AppConversationHostPlaybackResult> => {
        stopPlayback();
        if (typeof globalThis.Blob !== 'function'
          || typeof globalThis.URL?.createObjectURL !== 'function'
          || typeof globalThis.Audio !== 'function') {
          return unavailable('AUDIO_PLAYBACK_UNAVAILABLE', 'Browser audio playback APIs are unavailable.');
        }
        if (!input.mimeType.startsWith('audio/') || input.bytes.byteLength === 0) {
          return unavailable('AUDIO_PLAYBACK_UNAVAILABLE', 'Conversation audio is unavailable.');
        }
        let url: string | undefined;
        let audio: HTMLAudioElement;
        try {
          url = globalThis.URL.createObjectURL(new Blob([copyBytes(input.bytes)], { type: input.mimeType }));
          audio = new globalThis.Audio(url);
        } catch {
          if (url) releaseObjectUrl(url);
          return unavailable('AUDIO_PLAYBACK_UNAVAILABLE', 'Conversation audio could not be materialized.');
        }
        playbackUrl = url;
        playbackAudio = audio;
        const stopCurrent = () => {
          if (playbackAudio === audio) stopPlayback();
        };
        audio.onended = stopCurrent;
        audio.onerror = stopCurrent;
        try {
          await audio.play();
          if (playbackAudio !== audio) return unavailable('AUDIO_PLAYBACK_UNAVAILABLE', 'Playback was stopped.');
          return Object.freeze({ status: 'playing' as const });
        } catch {
          stopCurrent();
          return unavailable('AUDIO_PLAYBACK_UNAVAILABLE', 'Conversation audio playback was not allowed.');
        }
      },
      stop: async () => stopPlayback(),
    }),
    preview: Object.freeze({
      materialize: async (
        input: Parameters<AppConversationHostPort['preview']['materialize']>[0],
      ): Promise<AppConversationHostPreviewResult> => {
        if (typeof globalThis.Blob !== 'function' || typeof globalThis.URL?.createObjectURL !== 'function') {
          return unavailable('IMAGE_PREVIEW_UNAVAILABLE', 'Browser image preview APIs are unavailable.');
        }
        if (!IMAGE_MIME_TYPES.has(input.mimeType) || input.bytes.byteLength === 0) {
          return unavailable('IMAGE_PREVIEW_UNAVAILABLE', 'Conversation image preview is unavailable.');
        }
        try {
          const mediaUrl = globalThis.URL.createObjectURL(
            new Blob([copyBytes(input.bytes)], { type: input.mimeType }),
          );
          const previewHandle = `browser-preview-${++previewSequence}`;
          previewUrls.set(previewHandle, mediaUrl);
          return Object.freeze({ status: 'ready' as const, previewHandle, mediaUrl });
        } catch {
          return unavailable('IMAGE_PREVIEW_UNAVAILABLE', 'Conversation image preview could not be materialized.');
        }
      },
      release: async ({ previewHandle }: Parameters<AppConversationHostPort['preview']['release']>[0]) => {
        const mediaUrl = previewUrls.get(previewHandle);
        if (!mediaUrl) return;
        previewUrls.delete(previewHandle);
        releaseObjectUrl(mediaUrl);
      },
    }),
    attachments: Object.freeze({
      pickImage: async (): Promise<AppConversationHostImagePickResult> => {
        if (typeof globalThis.document?.createElement !== 'function') {
          return unavailable('IMAGE_PICKER_UNAVAILABLE', 'Browser image picker is unavailable.');
        }
        return new Promise<AppConversationHostImagePickResult>((resolve) => {
          const picker = globalThis.document.createElement('input');
          picker.type = 'file';
          picker.accept = 'image/png,image/jpeg,image/webp,image/gif';
          picker.multiple = false;
          let settled = false;
          const finish = (result: AppConversationHostImagePickResult) => {
            if (settled) return;
            settled = true;
            picker.removeEventListener('change', onChange);
            picker.removeEventListener('cancel', onCancel);
            resolve(result);
          };
          const onCancel = () => {
            finish(unavailable('IMAGE_PICKER_CANCELLED', 'Image selection was cancelled.'));
          };
          const onChange = () => {
            void (async () => {
              const file = picker.files?.[0];
              if (!file) {
                onCancel();
                return;
              }
              if (!IMAGE_MIME_TYPES.has(file.type) || file.size <= 0 || file.size > MAX_IMAGE_BYTES
                || typeof file.arrayBuffer !== 'function') {
                finish(unavailable('IMAGE_SELECTION_INVALID', 'The selected image is unavailable.'));
                return;
              }
              try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                if (bytes.byteLength !== file.size) {
                  finish(unavailable('IMAGE_SELECTION_INVALID', 'The selected image could not be read.'));
                  return;
                }
                finish(Object.freeze({
                  status: 'selected' as const,
                  mimeType: file.type as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
                  displayName: file.name,
                  bytes,
                }));
              } catch {
                finish(unavailable('IMAGE_SELECTION_INVALID', 'The selected image could not be read.'));
              }
            })();
          };
          picker.addEventListener('change', onChange);
          picker.addEventListener('cancel', onCancel);
          try {
            picker.click();
          } catch {
            finish(unavailable('IMAGE_PICKER_UNAVAILABLE', 'Browser image picker could not be opened.'));
          }
        });
      },
    }),
    voiceInput: Object.freeze({ start, finish, cancel: cancelRecording }),
  });
}
