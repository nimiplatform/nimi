import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserAppConversationHostPort } from '../src/headless/browser-app-conversation-host-port.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function microphone(stop = vi.fn()) {
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop });
  const stream = Object.assign(new EventTarget(), {
    active: true,
    getTracks: () => [track],
    getAudioTracks: () => [track],
  });
  return { stream, track };
}

describe('browser App Conversation Host port', () => {
  it('does not invoke picker or microphone APIs until their explicit user actions', async () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function pickerCancel(this: HTMLInputElement) {
      this.dispatchEvent(new Event('cancel'));
    });
    const port = createBrowserAppConversationHostPort();
    expect(click).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();

    await expect(port.attachments.pickImage()).resolves.toEqual({
      status: 'unavailable',
      reasonCode: 'IMAGE_PICKER_CANCELLED',
      message: 'Image selection was cancelled.',
    });
    expect(click).toHaveBeenCalledTimes(1);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('returns exact selected image bytes without invoking microphone mechanics', async () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function pickerSelection(this: HTMLInputElement) {
      Object.defineProperty(this, 'files', {
        configurable: true,
        value: [{
          type: 'image/png',
          size: 3,
          name: 'picked.png',
          arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer,
        }],
      });
      this.dispatchEvent(new Event('change'));
    });
    const port = createBrowserAppConversationHostPort();
    const result = await port.attachments.pickImage();
    expect(result).toMatchObject({
      status: 'selected',
      mimeType: 'image/png',
      displayName: 'picked.png',
    });
    expect(result.status === 'selected' ? Array.from(result.bytes) : []).toEqual([1, 2, 3]);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('materializes and releases Blob preview URLs and audio playback URLs', async () => {
    const createObjectURL = vi.fn()
      .mockReturnValueOnce('blob:preview-url')
      .mockReturnValueOnce('blob:audio-url');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    const play = vi.fn(async () => {});
    const pause = vi.fn();
    class FakeAudio {
      src: string;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(src: string) { this.src = src; }
      play = play;
      pause = pause;
    }
    vi.stubGlobal('Audio', FakeAudio);

    const port = createBrowserAppConversationHostPort();
    const preview = await port.preview.materialize({
      mimeType: 'image/png',
      bytes: Uint8Array.from([1, 2]),
    });
    expect(preview).toEqual({
      status: 'ready',
      previewHandle: 'browser-preview-1',
      mediaUrl: 'blob:preview-url',
    });
    if (preview.status === 'ready') {
      await port.preview.release({ previewHandle: preview.previewHandle });
    }
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview-url');

    await expect(port.playback.play({
      conversationAnchorId: 'anchor-1',
      messageId: 'message-1',
      mimeType: 'audio/ogg',
      bytes: Uint8Array.from([3, 4]),
    })).resolves.toEqual({ status: 'playing' });
    expect(play).toHaveBeenCalledTimes(1);
    await port.playback.stop();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:audio-url');
  });

  it('ignores late callbacks and a rejected play from the previous audio element', async () => {
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn().mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second'),
      revokeObjectURL,
    });
    const players: FakeAudio[] = [];
    let rejectFirst!: (error: Error) => void;
    const firstPlay = new Promise<void>((_, reject) => { rejectFirst = reject; });
    class FakeAudio {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      pause = vi.fn();
      constructor(public src: string) { players.push(this); }
      play() { return this.src === 'blob:first' ? firstPlay : Promise.resolve(); }
    }
    vi.stubGlobal('Audio', FakeAudio);
    const { playback } = createBrowserAppConversationHostPort();
    const input = { conversationAnchorId: 'a', messageId: 'one', mimeType: 'audio/ogg', bytes: Uint8Array.of(1) };
    const pending = playback.play(input);
    await vi.waitFor(() => expect(players).toHaveLength(1));
    const [first] = players;
    const ended = first!.onended!;
    const failed = first!.onerror!;
    await expect(playback.play({ ...input, messageId: 'two' })).resolves.toEqual({ status: 'playing' });
    expect(first!.onended).toBeNull();
    expect(first!.onerror).toBeNull();
    ended();
    failed();
    rejectFirst(new Error('interrupted'));
    await expect(pending).resolves.toMatchObject({ status: 'unavailable' });
    expect(players[1]?.pause).not.toHaveBeenCalled();
    expect(players[1]?.src).toBe('blob:second');
    expect(revokeObjectURL.mock.calls).toEqual([['blob:first']]);
    players[1]!.onended!();
    expect(revokeObjectURL.mock.calls).toEqual([['blob:first'], ['blob:second']]);
  });

  it.each([
    { recorderType: 'audio/webm;codecs=opus', chunkType: 'audio/webm;codecs=opus', expectedType: 'audio/webm' },
    { recorderType: '', chunkType: 'audio/ogg; codecs=opus', expectedType: 'audio/ogg' },
    { recorderType: 'Audio/MP4 ; codecs=mp4a.40.2', chunkType: '', expectedType: 'audio/mp4' },
  ])('starts only on request and returns bare $expectedType with the original bytes', async ({ recorderType, chunkType, expectedType }) => {
    const stopTrack = vi.fn();
    const { stream } = microphone(stopTrack);
    const getUserMedia = vi.fn(async () => stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    class FakeMediaRecorder {
      state: RecordingState = 'inactive';
      mimeType = recorderType;
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onstop: ((event: Event) => void) | null = null;
      constructor(readonly stream: MediaStream) {}
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({
          data: new Blob([Uint8Array.from([8, 9])], { type: chunkType }),
        } as BlobEvent);
        this.onstop?.(new Event('stop'));
      }
    }
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

    const port = createBrowserAppConversationHostPort();
    expect(getUserMedia).not.toHaveBeenCalled();
    const interrupted = vi.fn();
    await expect(port.voiceInput.finish()).resolves.toMatchObject({ status: 'unavailable' });
    expect(getUserMedia).not.toHaveBeenCalled();
    await expect(port.voiceInput.start(interrupted)).resolves.toEqual({ status: 'recording' });
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    await expect(port.voiceInput.start(interrupted)).resolves.toMatchObject({ reasonCode: 'MICROPHONE_BUSY' });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    const recorded = await port.voiceInput.finish();
    expect(interrupted).not.toHaveBeenCalled();
    expect(recorded).toMatchObject({ status: 'recorded', mimeType: expectedType });
    expect(recorded.status === 'recorded' ? Array.from(recorded.bytes) : []).toEqual([8, 9]);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it.each(['error', 'stop', 'ended', 'inactive'] as const)('does not reopen the microphone or return partial audio after an unexpected %s', async (event) => {
    const stopTrack = vi.fn();
    const { stream, track } = microphone(stopTrack);
    const getUserMedia = vi.fn(async () => stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    let interrupt!: () => void;
    class InterruptedRecorder {
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm';
      onerror: (() => void) | null = null;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
        interrupt = () => {
          if (event === 'ended') return track.dispatchEvent(new Event(event));
          if (event === 'inactive') return stream.dispatchEvent(new Event(event));
          this.state = 'inactive';
          if (event === 'error') this.onerror?.();
          this.ondataavailable?.({ data: new Blob(['incomplete']) });
          this.onstop?.();
        };
      }
      stop() { this.state = 'inactive'; this.onstop?.(); }
    }
    vi.stubGlobal('MediaRecorder', InterruptedRecorder);
    const voice = createBrowserAppConversationHostPort().voiceInput;
    const onInterrupted = vi.fn();
    await expect(voice.start(onInterrupted)).resolves.toEqual({ status: 'recording' });
    interrupt();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(onInterrupted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reasonCode: 'MICROPHONE_UNAVAILABLE' }));
    await expect(voice.finish()).resolves.toMatchObject({ status: 'unavailable' });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await expect(voice.start(vi.fn())).resolves.toEqual({ status: 'recording' });
    interrupt();
    await voice.cancel();
    await expect(voice.start(vi.fn())).resolves.toEqual({ status: 'recording' });
    await voice.cancel();
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(stopTrack).toHaveBeenCalledTimes(3);
  });

  it('releases the device on cancellation even if the browser never sends the final stop event', async () => {
    const stopTrack = vi.fn();
    const getUserMedia = vi.fn(async () => microphone(stopTrack).stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaRecorder', class {
      state: RecordingState = 'inactive';
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; }
    });
    const voice = createBrowserAppConversationHostPort().voiceInput;
    await voice.start(vi.fn());
    const cancelled = voice.cancel();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    await cancelled;
    await expect(voice.start(vi.fn())).resolves.toEqual({ status: 'recording' });
    const finishing = voice.finish();
    await voice.cancel();
    await expect(voice.start(vi.fn())).resolves.toEqual({ status: 'recording' });
    await expect(finishing).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'RECORDING_CANCELLED' });
    expect(stopTrack).toHaveBeenCalledTimes(2);
    await voice.cancel();
    expect(stopTrack).toHaveBeenCalledTimes(3);
  });

  it('allows just one finish to consume a recording and discards audio cancelled during conversion', async () => {
    const getUserMedia = vi.fn(async () => microphone().stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaRecorder', class {
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['complete']) });
        this.onstop?.();
      }
    });
    const voice = createBrowserAppConversationHostPort().voiceInput;
    await voice.start(vi.fn());
    const results = await Promise.all([voice.finish(), voice.finish()]);
    expect(results.map(result => result.status)).toEqual(['recorded', 'unavailable']);
    await voice.start(vi.fn());
    const finishing = voice.finish();
    await voice.cancel();
    await expect(finishing).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'RECORDING_CANCELLED' });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('never publishes a recording if the device fails while the recorder is starting', async () => {
    const { stream, track } = microphone();
    const getUserMedia = vi.fn(async () => stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaRecorder', class {
      state: RecordingState = 'inactive';
      start() {
        this.state = 'recording';
        track.readyState = 'ended';
        track.dispatchEvent(new Event('ended'));
      }
      stop() { this.state = 'inactive'; }
    });
    const voice = createBrowserAppConversationHostPort().voiceInput;
    const interrupted = vi.fn();
    await expect(voice.start(interrupted)).resolves.toMatchObject({ status: 'unavailable' });
    expect(interrupted).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    await expect(voice.finish()).resolves.toMatchObject({ status: 'unavailable' });
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it('rejects a track that has already ended and discards a late grant after cancellation', async () => {
    const { track, stream } = microphone();
    track.readyState = 'ended';
    const getUserMedia = vi.fn(async () => stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const construct = vi.fn();
    vi.stubGlobal('MediaRecorder', class { constructor() { construct(); } });
    const voice = createBrowserAppConversationHostPort().voiceInput;
    await expect(voice.start(vi.fn())).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'MICROPHONE_DEVICE_UNAVAILABLE' });
    const next = microphone();
    getUserMedia.mockResolvedValueOnce(next.stream);
    const pending = voice.start(vi.fn());
    await voice.cancel();
    await expect(pending).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'RECORDING_CANCELLED' });
    expect(construct).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(next.track.stop).toHaveBeenCalledOnce();
  });

  it('returns typed unavailability for missing APIs and denied microphone permission', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    vi.stubGlobal('navigator', { mediaDevices: undefined });
    const missing = createBrowserAppConversationHostPort();
    await expect(missing.voiceInput.start(vi.fn())).resolves.toMatchObject({
      status: 'unavailable',
      reasonCode: 'MEDIA_RECORDER_UNAVAILABLE',
    });

    const denied = new Error('denied');
    denied.name = 'NotAllowedError';
    vi.stubGlobal('MediaRecorder', class {});
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn(async () => { throw denied; }) },
    });
    const permission = createBrowserAppConversationHostPort();
    await expect(permission.voiceInput.start(vi.fn())).resolves.toEqual({
      status: 'unavailable',
      reasonCode: 'MICROPHONE_PERMISSION_DENIED',
      message: 'Microphone permission was not granted.',
    });
  });

  it('enforces the r180 five-minute recording limit, stops microphone tracks, and discards without submitting', async () => {
    vi.useFakeTimers();
    try {
      const { stream, track } = microphone();
      const getUserMedia = vi.fn(async () => stream);
      vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
      vi.stubGlobal('MediaRecorder', class {
        state: RecordingState = 'inactive';
        mimeType = 'audio/webm';
        ondataavailable: ((event: { data: Blob }) => void) | null = null;
        onerror: (() => void) | null = null;
        onstop: (() => void) | null = null;
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; this.onstop?.(); }
      });
      const voice = createBrowserAppConversationHostPort().voiceInput;
      const interrupted = vi.fn();
      await expect(voice.start(interrupted)).resolves.toEqual({ status: 'recording' });
      expect(track.stop).not.toHaveBeenCalled();

      // Just before 5 minutes: still recording.
      vi.advanceTimersByTime(5 * 60 * 1_000 - 1);
      expect(interrupted).not.toHaveBeenCalled();
      expect(track.stop).not.toHaveBeenCalled();

      // At 5 minutes: stops tracks immediately and notifies interrupted (never submits).
      vi.advanceTimersByTime(1);
      expect(track.stop).toHaveBeenCalledOnce();
      expect(interrupted).toHaveBeenCalledWith(expect.objectContaining({
        status: 'unavailable',
        reasonCode: 'MICROPHONE_RECORDING_LIMIT_EXCEEDED',
      }));
      await expect(voice.finish()).resolves.toMatchObject({
        status: 'unavailable',
        reasonCode: 'RECORDED_AUDIO_UNAVAILABLE',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
