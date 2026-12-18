import { describe, expect, it, vi } from 'vitest';

import { createBrowserAgentRealtimeHostMediaPortWithEnvironment } from '../src/browser-host';
import { createNimiAgentRealtimeSession } from '../src/session';
import type {
  NimiAgentRealtimeClient,
  NimiAgentRealtimeEvent,
  NimiAgentRealtimeHostMediaPort,
  NimiLocalAppAgentHandle,
  NimiRealtimeControlStatus,
  NimiRealtimeEventEnvelope,
  NimiRealtimeOperationResult,
  NimiRealtimeSubscription,
} from '../src/types';

const HANDLE = `agent_ref_${'A'.repeat(43)}` as NimiLocalAppAgentHandle;
const AUDIO_FORMAT = Object.freeze({
  codec: 'pcm-s16le' as const,
  sampleRateHz: 16_000,
  channelCount: 1 as const,
  frameDurationMs: 20,
  maximumFrameBytes: 640,
});

describe('canonical Agent Realtime session', () => {
  function bufferedMicrophone() {
    const node = { connect: vi.fn(), disconnect: vi.fn() };
    const processor = { ...node, onaudioprocess: null as ((event: AudioProcessingEvent) => void) | null };
    const track = Object.assign(new EventTarget(), { readyState: 'live', stop: vi.fn() });
    const stream = Object.assign(new EventTarget(), {
      active: true, getTracks: () => [track], getAudioTracks: () => [track],
    });
    const context = {
      state: 'running', destination: {},
      resume: vi.fn(async () => { context.state = 'running'; }),
      close: vi.fn(async () => { context.state = 'closed'; }),
      createMediaStreamSource: () => node,
      createScriptProcessor: () => processor,
      createGain: () => ({ ...node, gain: { value: 1 } }),
    };
    const host = createBrowserAgentRealtimeHostMediaPortWithEnvironment({
      createAudioContext: () => context as unknown as AudioContext,
      createOpaqueId: () => 'bounded',
      mediaDevices: {
        getUserMedia: async () => stream as unknown as MediaStream,
      },
    });
    const client = createClient({ stream: createEventStream() });
    const session = createNimiAgentRealtimeSession({
      agentRealtime: client, agentHandle: HANDLE, inputAudio: AUDIO_FORMAT, turnDetection: 'manual', host,
    });
    const capture = (value: number) => processor.onaudioprocess?.({
      inputBuffer: { numberOfChannels: 1, length: 512, getChannelData: () => new Float32Array(512).fill(value) },
    } as unknown as AudioProcessingEvent);
    return { track, stream, context, capture, client, session };
  }

  it.each(['ended', 'inactive'] as const)('refuses an already %s microphone without activating capture', async reason => {
    const { track, stream, context, capture, client, session } = bufferedMicrophone();
    if (reason === 'ended') track.readyState = 'ended';
    else stream.active = false;
    await session.open();
    await expect(session.requestCapture()).resolves.toMatchObject({ status: 'device-unavailable' });
    expect(session.getState().capture).toBe('device-unavailable');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(context.close).not.toHaveBeenCalled();
    capture(0.5);
    expect(client.appendInput).not.toHaveBeenCalled();
    await session.close();
  });

  it.each(['ended', 'inactive', 'silent-stop'] as const)('rejects %s while resuming microphone audio', async reason => {
    const { track, stream, context, capture, session, client } = bufferedMicrophone();
    const resuming = createDeferred<void>();
    context.state = 'suspended';
    context.resume.mockImplementationOnce(() => resuming.promise);
    await session.open();
    const request = session.requestCapture();
    await vi.waitFor(() => expect(context.resume).toHaveBeenCalledOnce());
    capture(0.25);
    if (reason === 'inactive') {
      stream.active = false;
      stream.dispatchEvent(new Event('inactive'));
    } else {
      track.readyState = 'ended';
      if (reason === 'ended') track.dispatchEvent(new Event('ended'));
      else {
        context.state = 'running';
        resuming.resolve();
      }
    }
    // An ended stream must settle the request even when resume remains pending.
    await vi.waitFor(() => expect(session.getState().capture).toBe('device-unavailable'));
    await expect(request).resolves.toMatchObject({ status: 'device-unavailable' });
    resuming.resolve();
    expect(context.close).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(client.appendInput).not.toHaveBeenCalled();
    await session.close();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('losing the active microphone closes a manual session without submitting the buffered audio', async () => {
    const { track, stream, context, capture, session, client } = bufferedMicrophone();
    const closing = createDeferred<void>();
    context.close.mockImplementationOnce(() => closing.promise);
    context.state = 'suspended';
    await session.open();
    await expect(session.requestCapture()).resolves.toMatchObject({ status: 'started' });
    capture(0.25);
    track.readyState = 'ended';
    track.dispatchEvent(new Event('ended'));
    stream.active = false;
    stream.dispatchEvent(new Event('inactive'));
    // Browser audio teardown can lag behind device loss. The session must
    // no longer offer a manual submit while the context is closing.
    await Promise.resolve();
    expect(session.getState().lifecycle).toBe('closing');
    closing.resolve();
    await vi.waitFor(() => expect(session.getState().lifecycle).toBe('failed'));
    expect(context.close).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledOnce();
    expect(client.appendInput).toHaveBeenCalledOnce();
  });

  it('submits queued microphone packets and the short final PCM frame after the in-flight packet', async () => {
    const { session, client, capture, track } = bufferedMicrophone();
    const first = createDeferred<NimiRealtimeOperationResult>();
    const append = vi.mocked(client.appendInput).mockReturnValueOnce(first.promise);
    await session.open();
    await session.requestCapture();
    capture(0.25);
    capture(-0.5);
    const sending = session.stopCapture();
    expect(track.stop).toHaveBeenCalledOnce();
    capture(1);
    expect(append).toHaveBeenCalledOnce();
    first.resolve(operation(control()));
    await sending;
    const inputs = append.mock.calls.map(([entry]) => entry.input);
    expect(inputs.map(input => input.type)).toEqual(['audio-frame', 'audio-frame', 'audio-frame', 'audio-frame', 'capture-stopped']);
    const audio = inputs.filter(input => input.type === 'audio-frame');
    expect(audio.map(input => [input.frameSequence, input.frame.byteLength])).toEqual([
      ['1', 640], ['2', 640], ['3', 640], ['4', 128],
    ]);
    const pcm = audio.flatMap(input => Array.from(new Int16Array(input.frame.buffer, input.frame.byteOffset, input.frame.byteLength / 2)));
    expect(pcm).toEqual([...Array(512).fill(8192), ...Array(512).fill(-16384)]);
    await session.close();
  });

  it('discards unsent audio immediately on hangup even when the first upload is still pending', async () => {
    const { session, client, capture, track } = bufferedMicrophone();
    const first = createDeferred<NimiRealtimeOperationResult>();
    const append = vi.mocked(client.appendInput).mockReturnValueOnce(first.promise);
    await session.open();
    await session.requestCapture();
    capture(0.25);
    capture(-0.5);
    await session.close();
    first.resolve(operation(control()));
    await Promise.resolve();
    expect(append).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it.each(['rejected', 'blocked', 'hangup'] as const)(
    'does not commit a truncated utterance when its buffered audio is %s',
    async outcome => {
      const { session, client, capture } = bufferedMicrophone();
      const tail = createDeferred<NimiRealtimeOperationResult>();
      const append = vi.mocked(client.appendInput)
        .mockResolvedValueOnce(operation(control()))
        .mockReturnValueOnce(tail.promise);
      await session.open();
      await session.requestCapture();
      capture(0.25);
      const submit = session.stopCapture();
      await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(2));
      if (outcome === 'hangup') await session.close();
      const normal = operation(control());
      tail.resolve(outcome === 'blocked' ? operation(control('blocked')) : outcome === 'rejected'
        ? { ...normal, ack: { ok: false, reasonCode: 'AI_INPUT_INVALID', actionHint: 'check_input' } } : normal);
      await expect(submit).rejects.toThrow();
      expect(append.mock.calls.map(([entry]) => entry.input.type)).toEqual(['audio-frame', 'audio-frame']);
      expect(client.close).toHaveBeenCalledOnce();
    },
  );

  it('never starts a second microphone until the submit receipt arrives', async () => {
    const { session, client, host } = manualCall();
    const ack = createDeferred<NimiRealtimeOperationResult>();
    const append = vi.mocked(client.appendInput).mockReturnValueOnce(ack.promise);
    await session.open();
    await session.requestCapture();
    const submit = session.stopCapture();
    await vi.waitFor(() => expect(append).toHaveBeenCalledOnce());
    await expect(session.requestCapture()).rejects.toThrow();
    expect(host.microphone.beginCapture).toHaveBeenCalledOnce();
    ack.resolve(operation(control()));
    await submit;
    await session.requestCapture();
    expect(host.microphone.beginCapture).toHaveBeenCalledTimes(2);
    await session.close();
  });

  it('ends a manual session without committing when release of the input device fails', async () => {
    const { session, client, stop } = manualCall();
    stop.mockRejectedValueOnce(new Error('device stop failed'));
    await session.open();
    await session.requestCapture();
    await expect(session.stopCapture()).rejects.toThrow();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(session.getState().capture).toBe('stopped');
    expect(session.getState().lifecycle).toBe('failed');
    expect(client.appendInput).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('stops the physical playback queue before awaiting a remote Close reply', async () => {
    const host = createHost();
    const client = createClient({ stream: createEventStream() });
    const closing = createDeferred<NimiRealtimeOperationResult>();
    vi.mocked(client.close).mockReturnValueOnce(closing.promise);
    const session = createSession(client, host);
    await session.open();
    const pending = session.close();
    await vi.waitFor(() => expect(client.close).toHaveBeenCalledOnce());
    expect(host.playback.close).toHaveBeenCalledOnce();
    closing.resolve(operation(control('normal', 'closed')));
    await pending;
    expect(host.playback.close).toHaveBeenCalledOnce();
  });

  function manualCall() {
    const negotiated = { ...AUDIO_FORMAT, sampleRateHz: 24_000, maximumFrameBytes: 960 };
    const client = createClient({
      stream: createEventStream(),
      open: async () => ({ ...openResult(), negotiatedInputAudio: negotiated, negotiatedOutputAudio: negotiated }),
    });
    const stop = vi.fn(async () => {});
    const host = createHost({ beginCapture: async () => ({
      status: 'ready', capture: { inputTrackId: 'mic', utteranceId: 'speech', stop },
    }) });
    const session = createNimiAgentRealtimeSession({
      agentRealtime: client, agentHandle: HANDLE, inputAudio: AUDIO_FORMAT, turnDetection: 'manual', host,
    });
    return { client, host, session, stop, negotiated };
  }

  it.each(['device-lost', 'capture-overrun', 'blocked', 'rejected'] as const)(
    'manual %s closes the exact session without committing partial microphone audio',
    async reason => {
      const { session, host, client, stop } = manualCall();
      await session.open();
      await session.requestCapture();
      const port = vi.mocked(host.microphone.beginCapture).mock.calls[0]![0];
      if (reason === 'blocked') vi.mocked(client.appendInput).mockResolvedValueOnce(operation(control('blocked')));
      if (reason === 'rejected') vi.mocked(client.appendInput).mockResolvedValueOnce({
        ...operation(control()), ack: { ok: false, reasonCode: 'AI_INPUT_INVALID', actionHint: 'check_input' },
      });
      await port.onFrame({ frameSequence: '1', frame: new Uint8Array(960) });
      if (reason === 'capture-overrun' || reason === 'device-lost') await port.onCaptureEnded(reason);
      expect(stop).toHaveBeenCalledOnce();
      expect(client.appendInput).toHaveBeenCalledTimes(1);
      expect(client.close).toHaveBeenCalledWith({ agentHandle: HANDLE, realtimeSessionId: 'realtime-session-1', generation: '1' });
      expect(session.getState()).toMatchObject({ lifecycle: 'failed', closeUnconfirmed: false });
      expect(session.getState().error).not.toBeNull();
    },
  );

  it('negotiates 24 kHz and submits exactly once after an explicit manual stop', async () => {
    const { session, host, client, negotiated } = manualCall();
    await session.open();
    await session.requestCapture();
    const port = vi.mocked(host.microphone.beginCapture).mock.calls[0]![0];
    expect(port.format).toEqual(negotiated);
    await port.onFrame({ frameSequence: '1', frame: new Uint8Array(960) });
    await session.stopCapture();
    await session.close();
    expect(vi.mocked(client.appendInput).mock.calls.map(([x]) => x.input.type)).toEqual(['audio-frame', 'capture-stopped']);
  });

  it('close wins when the device is still releasing the microphone', async () => {
    const { session, host, client, stop } = manualCall();
    const release = createDeferred<void>();
    stop.mockImplementationOnce(() => release.promise);
    await session.open();
    await session.requestCapture();
    await vi.mocked(host.microphone.beginCapture).mock.calls[0]![0].onFrame({ frameSequence: '1', frame: new Uint8Array(960) });
    const commit = session.stopCapture().catch(error => error);
    await session.close();
    release.resolve();
    await commit;
    expect(client.appendInput).toHaveBeenCalledOnce();
    expect(session.getState().lifecycle).toBe('closed');
  });

  it('discards a manual utterance when its last pending frame is rejected during submission', async () => {
    const { session, host, client } = manualCall();
    const last = createDeferred<NimiRealtimeOperationResult>();
    vi.mocked(client.appendInput).mockReturnValueOnce(last.promise);
    await session.open();
    await session.requestCapture();
    const frame = vi.mocked(host.microphone.beginCapture).mock.calls[0]![0].onFrame({ frameSequence: '1', frame: new Uint8Array(960) });
    const commit = session.stopCapture().catch(error => error);
    await Promise.resolve();
    last.resolve({ ...operation(control()), ack: { ok: false, reasonCode: 'AI_INPUT_INVALID', actionHint: 'check_input' } });
    await frame;
    expect(await commit).toMatchObject({ reasonCode: 'AI_INPUT_INVALID' });
    expect(client.appendInput).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('ignores late frames and device loss from an earlier microphone in the same session', async () => {
    const { session, host, client } = manualCall();
    await session.open();
    await session.requestCapture();
    const old = vi.mocked(host.microphone.beginCapture).mock.calls[0]![0];
    await old.onFrame({ frameSequence: '1', frame: new Uint8Array(960) });
    await session.stopCapture();
    await session.requestCapture();
    await old.onFrame({ frameSequence: '2', frame: new Uint8Array(960) });
    await old.onCaptureEnded('device-lost');
    expect(client.appendInput).toHaveBeenCalledTimes(2);
    expect(client.close).not.toHaveBeenCalled();
    expect(session.getState().capture).toBe('active');
    await session.close();
  });

  it.each(['eof', 'stream-error', 'subscribe-error'] as const)('retains the remote scope when %s cleanup Close fails', async (failure) => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    const client = createClient({ stream });
    vi.mocked(client.close).mockRejectedValueOnce(new Error('close unavailable'));
    if (failure === 'subscribe-error') vi.mocked(client.subscribe).mockRejectedValueOnce(new Error('subscribe unavailable'));
    const session = createSession(client, createHost());
    if (failure === 'subscribe-error') await expect(session.open()).rejects.toThrow('subscribe unavailable');
    else {
      await session.open();
      if (failure === 'eof') await stream.subscription.cancel();
      else stream.fail(new Error('observer unavailable'));
    }
    await vi.waitFor(() => expect(session.getState()).toMatchObject({ lifecycle: 'failed', closeUnconfirmed: true }));
    expect(client.close).toHaveBeenCalledOnce();
    await expect(session.open()).rejects.toThrow();
    await session.close();
    expect(client.close).toHaveBeenCalledTimes(2);
    expect(vi.mocked(client.close).mock.calls[1]).toEqual(vi.mocked(client.close).mock.calls[0]);
    expect(session.getState()).toMatchObject({ lifecycle: 'closed', closeUnconfirmed: false });
  });

  it('waits for a pending Open and retains its late scope if Close fails', async () => {
    const opened = createDeferred<ReturnType<typeof openResult>>();
    const client = createClient({ stream: createEventStream(), open: () => opened.promise });
    vi.mocked(client.close).mockRejectedValueOnce(new Error('late close unavailable'));
    const session = createSession(client, createHost());
    const opening = session.open().catch(error => error);
    const closing = session.close().catch(error => error);
    await vi.waitFor(() => expect(session.getState()).toMatchObject({ lifecycle: 'closing', closeUnconfirmed: true }));
    await expect(session.open()).rejects.toThrow();
    expect(client.close).not.toHaveBeenCalled();
    opened.resolve(openResult());
    await opening;
    expect(await closing).toMatchObject({ message: 'late close unavailable' });
    expect(session.getState()).toMatchObject({ lifecycle: 'failed', closeUnconfirmed: true });
    await session.close();
    expect(client.close).toHaveBeenCalledTimes(2);
    expect(vi.mocked(client.close).mock.calls[1]).toEqual(vi.mocked(client.close).mock.calls[0]);
  });

  it('keeps each capture frame gate independent of old pending frames', async () => {
    const captures: Parameters<NimiAgentRealtimeHostMediaPort['microphone']['beginCapture']>[0][] = [];
    const oldFrame = createDeferred<NimiRealtimeOperationResult>();
    const newFrame = createDeferred<NimiRealtimeOperationResult>();
    let frames = 0;
    const client = createClient({ stream: createEventStream(), appendInput: async (request) => {
      if (request.input.type !== 'audio-frame') return operation(control());
      return ++frames === 1 ? oldFrame.promise : newFrame.promise;
    } });
    const session = createSession(client, createHost({ beginCapture: async input => {
      captures.push(input);
      return { status: 'ready', capture: { inputTrackId: `input-${captures.length}`, utteranceId: `utterance-${captures.length}`, stop: async () => {} } };
    } }));
    await session.open();
    await session.requestCapture();
    const first = captures[0]!.onFrame({ frameSequence: '1', frame: new Uint8Array(640) });
    await session.close();
    vi.mocked(client.subscribe).mockResolvedValueOnce(createEventStream().subscription);
    await session.open();
    await session.requestCapture();
    const second = captures[1]!.onFrame({ frameSequence: '1', frame: new Uint8Array(640) });
    expect(frames).toBe(2);
    expect(session.getState().capture).toBe('active');
    oldFrame.resolve(operation(control()));
    await first;
    // The old finally must not release the new capture's still-pending frame.
    await expect(captures[1]!.onFrame({ frameSequence: '2', frame: new Uint8Array(640) }))
      .rejects.toMatchObject({ reasonCode: 'KIT_AGENT_REALTIME_CAPTURE_OVERRUN' });
    newFrame.resolve(operation(control()));
    await second;
    await session.close();
  });

  it('keeps failed close scope for an explicit retry and blocks a replacement open', async () => {
    const client = createClient({ stream: createEventStream() });
    vi.mocked(client.close).mockRejectedValueOnce(new Error('pre-dispatch unavailable'));
    const session = createSession(client, createHost());
    await session.open();
    await expect(session.close()).rejects.toThrow();
    expect(session.getState()).toMatchObject({ lifecycle: 'failed', closeUnconfirmed: true });
    await expect(session.open()).rejects.toThrow();
    await session.close();
    expect(client.close).toHaveBeenCalledTimes(2);
    expect(vi.mocked(client.close).mock.calls[1]).toEqual(vi.mocked(client.close).mock.calls[0]);
    expect(session.getState()).toMatchObject({ lifecycle: 'closed', closeUnconfirmed: false });
  });

  it('does not reinterpret a denied close after a lost reply as successful closure', async () => {
    const client = createClient({ stream: createEventStream() });
    vi.mocked(client.close).mockRejectedValueOnce(new Error('reply lost')).mockRejectedValue(new Error('old scope unavailable'));
    const session = createSession(client, createHost());
    await session.open();
    await expect(session.close()).rejects.toThrow();
    await expect(session.close()).rejects.toThrow();
    expect(client.close).toHaveBeenCalledTimes(2);
    expect(session.getState()).toMatchObject({ lifecycle: 'failed', closeUnconfirmed: true });
  });

  it('coalesces concurrent close and preserves the Runtime terminal failure', async () => {
    const client = createClient({ stream: createEventStream() });
    const reply = createDeferred<NimiRealtimeOperationResult>();
    vi.mocked(client.close).mockImplementation(() => reply.promise);
    const session = createSession(client, createHost());
    await session.open();
    const first = session.close();
    const second = session.close();
    await vi.waitFor(() => expect(client.close).toHaveBeenCalledOnce());
    reply.resolve(operation({ ...control('normal', 'failed'), terminalReason: 'owner-failed' }));
    await Promise.all([first, second]);
    expect(session.getState()).toMatchObject({ lifecycle: 'failed', closeUnconfirmed: false, control: { terminalReason: 'owner-failed' } });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('stops a late microphone handle after close without submitting audio', async () => {
    const client = createClient({ stream: createEventStream() });
    const capture = createDeferred<Awaited<ReturnType<NimiAgentRealtimeHostMediaPort['microphone']['beginCapture']>>>();
    const stop = vi.fn(async () => {});
    const session = createSession(client, createHost({ beginCapture: async () => capture.promise }));
    await session.open();
    const pending = session.requestCapture().catch(error => error);
    await session.close();
    capture.resolve({ status: 'ready', capture: { inputTrackId: 'input', utteranceId: 'utterance', stop } });
    await pending;
    expect(stop).toHaveBeenCalledOnce();
    expect(client.appendInput).not.toHaveBeenCalled();
  });

  it('discards microphone input when closing instead of submitting a new turn', async () => {
    const client = createClient({stream:createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>()});
    const stop = vi.fn(async()=>undefined);
    const host = createHost({beginCapture:async()=>({status:'ready',capture:{inputTrackId:'input',utteranceId:'utterance',stop}})});
    const session = createSession(client,host);
    await session.open();
    await session.requestCapture();
    await session.close();
    expect(stop).toHaveBeenCalledOnce();
    expect(client.appendInput).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });
  it.each([false, true])('preserves explicit Agent turn interruption=%s after generation completed', async (interruptAgentTurn) => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    const client = createClient({ stream });
    const host = createHost();
    const drained = createDeferred<void>();
    vi.mocked(host.playback.finishOutputTrack).mockImplementation(() => drained.promise);
    vi.mocked(host.playback.interruptOutputTrack).mockImplementation(async () => { drained.resolve(); });
    const session = createSession(client, host);
    await session.open();
    stream.push({ control: control(), event: { type: 'audio-frame', requestId: 'r1', outputTrackId: 'track', frameSequence: '1', frame: new Uint8Array(640), format: AUDIO_FORMAT } });
    stream.push({ control: control(), event: { type: 'output-track', requestId: 'r1', outputTrackId: 'track', lifecycle: 'completed', reasonCode: '' } });
    await vi.waitFor(() => expect(host.playback.finishOutputTrack).toHaveBeenCalledTimes(1));
    const result = await session.interruptOutput({ outputTrackId: 'track', interruptAgentTurn });
    if (interruptAgentTurn) {
      expect(result).toMatchObject({ ack: { ok: true } });
      expect(client.interruptOutput).toHaveBeenCalledWith(expect.objectContaining({ interruptAgentTurn: true }));
    } else {
      expect(result).toBeNull();
      expect(client.interruptOutput).not.toHaveBeenCalled();
    }
    expect(session.getState().activeOutputTrackIds).toEqual([]);
    await session.close();
  });

  it('does not let a stale subscribe rejection discard the replacement session', async () => {
    const stale = createDeferred<NimiRealtimeSubscription<NimiAgentRealtimeEvent>>();
    const client = createClient({ stream: createEventStream() });
    vi.mocked(client.open)
      .mockResolvedValueOnce({ ...openResult(), realtimeSessionId: 'old-session' })
      .mockResolvedValueOnce({ ...openResult(), realtimeSessionId: 'new-session' });
    vi.mocked(client.subscribe).mockImplementationOnce(() => stale.promise);
    const session = createSession(client, createHost());
    const opening = session.open().catch((error: unknown) => error);
    await vi.waitFor(() => expect(client.subscribe).toHaveBeenCalledTimes(1));
    await session.close();
    await session.open();
    stale.reject(new Error('old subscribe failed'));
    await opening;
    await expect(session.sendText({ requestId: 'next', text: 'hello' })).resolves.toMatchObject({ ack: { ok: true } });
    expect(client.appendInput).toHaveBeenLastCalledWith(expect.objectContaining({ realtimeSessionId: 'new-session' }));
    await session.close();
    expect(client.close).toHaveBeenLastCalledWith(expect.objectContaining({ realtimeSessionId: 'new-session' }));
  });

  it('opens without implicit capture, serializes Host frames, honors blocked pressure, and hands output to Host', async () => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    let captureInput: Parameters<NimiAgentRealtimeHostMediaPort['microphone']['beginCapture']>[0] | null = null;
    const captureStop = vi.fn(async () => undefined);
    const playbackWrite = vi.fn(async () => undefined);
    const host = createHost({
      beginCapture: async (input) => {
        captureInput = input;
        return {
          status: 'ready',
          capture: {
            inputTrackId: 'input-track-1',
            utteranceId: 'utterance-1',
            stop: captureStop,
          },
        };
      },
      writeAudioFrame: playbackWrite,
    });
    const appendInput = vi.fn(async (input: Parameters<NimiAgentRealtimeClient['appendInput']>[0]) => (
      operation(input.input.type === 'capture-stopped' ? control('blocked') : control())
    ));
    const client = createClient({ stream, appendInput });
    const session = createSession(client, host);

    await session.open();
    expect(host.microphone.beginCapture).not.toHaveBeenCalled();

    await expect(session.requestCapture()).resolves.toEqual({ status: 'started' });
    expect(captureInput).not.toBeNull();
    await captureInput!.onFrame({ frameSequence: '1', frame: new Uint8Array([1, 2]) });
    expect(appendInput).toHaveBeenCalledWith(expect.objectContaining({
      agentHandle: HANDLE,
      input: {
        type: 'audio-frame',
        inputTrackId: 'input-track-1',
        utteranceId: 'utterance-1',
        frameSequence: '1',
        frame: new Uint8Array([1, 2]),
      },
    }));

    stream.push({
      control: control(),
      event: {
        type: 'audio-frame',
        requestId: 'request-1',
        outputTrackId: 'output-track-1',
        frameSequence: '1',
        frame: new Uint8Array([0, 0]),
        format: AUDIO_FORMAT,
      },
    });
    await vi.waitFor(() => expect(playbackWrite).toHaveBeenCalledWith({
      outputTrackId: 'output-track-1',
      frameSequence: '1',
      frame: new Uint8Array([0, 0]),
      format: AUDIO_FORMAT,
    }));

    stream.push({
      control: control('blocked'),
      event: {
        type: 'transcript',
        inputTrackId: 'input-track-1',
        utteranceId: 'utterance-1',
        text: 'hello',
        final: false,
      },
    });
    await vi.waitFor(() => expect(captureStop).toHaveBeenCalledTimes(1));
    expect(appendInput).toHaveBeenCalledWith(expect.objectContaining({
      input: {
        type: 'capture-stopped',
        inputTrackId: 'input-track-1',
        utteranceId: 'utterance-1',
      },
    }));
    expect(session.getState().pressure).toBe('blocked');
    expect(session.getState().capture).toBe('stopped');

    await session.close();
  });

  it('fails capture closed on OS denial without sending audio', async () => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    const appendInput = vi.fn(async () => operation(control()));
    const client = createClient({ stream, appendInput });
    const host = createHost({
      beginCapture: async () => ({ status: 'permission-denied' }),
    });
    const session = createSession(client, host);

    await session.open();
    const result = await session.requestCapture();

    expect(result.status).toBe('permission-denied');
    expect(session.getState().capture).toBe('permission-denied');
    expect(session.getState().error?.reasonCode).toBe(
      'KIT_AGENT_REALTIME_MICROPHONE_PERMISSION_DENIED',
    );
    expect(appendInput).not.toHaveBeenCalled();
    await session.close();
  });

  it('fences a late open result with a new local session epoch and closes the stale Runtime session', async () => {
    const deferred = createDeferred<Awaited<ReturnType<NimiAgentRealtimeClient['open']>>>();
    const client = createClient({
      stream: createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>(),
      open: () => deferred.promise,
    });
    const session = createSession(client, createHost());

    const opening = session.open();
    await Promise.resolve();
    const closing = session.close();
    await vi.waitFor(() => expect(session.getState().lifecycle).toBe('closing'));
    deferred.resolve(openResult());

    await expect(opening).rejects.toMatchObject({
      reasonCode: 'KIT_AGENT_REALTIME_STALE_SESSION_EPOCH',
    });
    await closing;
    expect(client.close).toHaveBeenCalledWith({
      agentHandle: HANDLE,
      realtimeSessionId: 'realtime-session-1',
      generation: '1',
    });
    expect(session.getState().lifecycle).toBe('closed');
  });

  it('keeps the media session open after a successful request terminal and accepts another turn', async () => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    const client = createClient({ stream });
    const host = createHost();
    const session = createSession(client, host);
    const observed = vi.fn();
    session.subscribeEvents(observed);
    await session.open();
    stream.push({ control: control(), event: { type: 'terminal', reasonCode: 'ACTION_EXECUTED' } });
    await vi.waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
    expect(session.getState()).toMatchObject({ lifecycle: 'ready', error: null });
    expect(host.playback.close).not.toHaveBeenCalled();
    await expect(session.sendText({ requestId: 'request-2', text: 'second turn' })).resolves.toBeTruthy();
    expect(client.appendInput).toHaveBeenCalledTimes(1);
    await session.close();
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it('preserves a non-closed terminal reason as the typed visible failure', async () => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    const session = createSession(createClient({ stream }), createHost());
    await session.open();

    stream.push({
      control: control('normal', 'ready'),
      event: { type: 'terminal', reasonCode: 'AGENT_REALTIME_OWNER_FAILED' },
    });

    await vi.waitFor(() => {
      expect(session.getState().lifecycle).toBe('failed');
      expect(session.getState().error?.reasonCode).toBe('AGENT_REALTIME_OWNER_FAILED');
    });
    await session.close();
  });

  it.each(['ended', 'failed'] as const)('stops input when its event stream %s and releases the old session before reopening', async (ending) => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    const client = createClient({ stream });
    const host = createHost();
    const session = createSession(client, host);
    await session.open();

    if (ending === 'failed') stream.fail(new Error('revoked'));
    else await stream.subscription.cancel();

    await vi.waitFor(() => expect(session.getState().lifecycle).toBe('failed'));
    expect(session.getState().error?.message).toContain(ending === 'failed' ? 'revoked' : 'ended');
    await expect(session.sendText({ requestId: 'stale-input', text: 'hello' }))
      .rejects.toMatchObject({ reasonCode: 'KIT_AGENT_REALTIME_SESSION_INACTIVE' });
    expect(client.appendInput).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(host.playback.close).toHaveBeenCalledTimes(1));
    const nextStream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    vi.mocked(client.subscribe).mockResolvedValueOnce(nextStream.subscription);
    await expect(session.open()).resolves.toBeTruthy();
    await session.close();
  });

  it.each(['speech-status', 'transcript'] as const)('releases capture on its %s completion without recommitting input or surfacing a late frame failure', async (completion) => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    const pendingFrame = createDeferred<Awaited<ReturnType<NimiAgentRealtimeClient['appendInput']>>>();
    let captureInput: Parameters<NimiAgentRealtimeHostMediaPort['microphone']['beginCapture']>[0] | undefined;
    const stop = vi.fn(async () => undefined);
    const host = createHost({ beginCapture: async (input) => {
      captureInput = input;
      return { status: 'ready', capture: { inputTrackId: 'capture-1', utteranceId: 'utterance-1', stop } };
    } });
    const client = createClient({ stream, appendInput: () => pendingFrame.promise });
    const session = createSession(client, host);
    await session.open();
    await session.requestCapture();
    const frame = captureInput!.onFrame({ frameSequence: '1', frame: new Uint8Array([1, 2]) });
    const frameResult = frame.catch((error: unknown) => error);
    stream.push({ control: control(), event: completion === 'speech-status'
      ? { type: 'speech-status', inputTrackId: 'capture-1', utteranceId: 'utterance-1', state: 'stopped' }
      : { type: 'transcript', inputTrackId: 'capture-1', utteranceId: 'utterance-1', text: 'hello', final: true },
    });
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    pendingFrame.reject(new Error('the completed input no longer accepts frames'));
    await frameResult;
    expect(session.getState()).toMatchObject({ lifecycle: 'ready', capture: 'stopped', error: null });
    expect(client.appendInput).toHaveBeenCalledTimes(1);
    await session.close();
  });

  it('keeps a Runtime operation failure recoverable and leaves close available', async () => {
    const stream = createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>();
    const appendInput = vi.fn(async () => {
      throw new Error('temporary append failure');
    });
    const client = createClient({ stream, appendInput });
    const session = createSession(client, createHost());
    await session.open();

    await expect(session.sendText({ requestId: 'request-retry', text: 'hello' }))
      .rejects.toThrow('temporary append failure');
    expect(session.getState()).toMatchObject({
      lifecycle: 'ready',
      error: { message: 'temporary append failure' },
    });

    await expect(session.close()).resolves.toBeTruthy();
    expect(client.close).toHaveBeenCalledTimes(1);
    expect(session.getState().lifecycle).toBe('closed');
  });
});

function createSession(
  client: NimiAgentRealtimeClient,
  host: NimiAgentRealtimeHostMediaPort,
) {
  return createNimiAgentRealtimeSession({
    agentRealtime: client,
    agentHandle: HANDLE,
    inputAudio: AUDIO_FORMAT,
    turnDetection: 'server-vad',
    host,
  });
}

function createClient(input: {
  readonly stream: ReturnType<typeof createEventStream<NimiRealtimeEventEnvelope<NimiAgentRealtimeEvent>>>;
  readonly open?: NimiAgentRealtimeClient['open'];
  readonly appendInput?: NimiAgentRealtimeClient['appendInput'];
}): NimiAgentRealtimeClient {
  return {
    open: vi.fn(input.open ?? (async () => openResult())),
    appendInput: vi.fn(input.appendInput ?? (async () => operation(control()))),
    subscribe: vi.fn(async () => input.stream.subscription),
    status: vi.fn(async () => control()),
    interruptOutput: vi.fn(async () => operation(control())),
    close: vi.fn(async () => operation(control('normal', 'closed'))),
  };
}

function createHost(input: {
  readonly beginCapture?: NimiAgentRealtimeHostMediaPort['microphone']['beginCapture'];
  readonly writeAudioFrame?: NimiAgentRealtimeHostMediaPort['playback']['writeAudioFrame'];
} = {}): NimiAgentRealtimeHostMediaPort {
  const beginCapture: NimiAgentRealtimeHostMediaPort['microphone']['beginCapture']
    = input.beginCapture ?? (async () => ({ status: 'device-unavailable' as const }));
  return {
    microphone: {
      beginCapture: vi.fn(beginCapture),
    },
    playback: {
      writeAudioFrame: vi.fn(input.writeAudioFrame ?? (async () => undefined)),
      finishOutputTrack: vi.fn(async () => undefined),
      interruptOutputTrack: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
    },
  };
}

function openResult() {
  return {
    conversationAnchorId: 'conversation-anchor-1',
    realtimeSessionId: 'realtime-session-1',
    channelId: 'channel-1',
    generation: '1',
    negotiatedInputAudio: AUDIO_FORMAT,
    negotiatedOutputAudio: AUDIO_FORMAT,
    control: control(),
  } as const;
}

function operation(value: NimiRealtimeControlStatus): NimiRealtimeOperationResult {
  return {
    ack: { ok: true, reasonCode: '', actionHint: '' },
    control: value,
  };
}

function control(
  backpressure: NimiRealtimeControlStatus['backpressure'] = 'normal',
  lifecycle: NimiRealtimeControlStatus['lifecycle'] = 'ready',
): NimiRealtimeControlStatus {
  return {
    realtimeSessionId: 'realtime-session-1',
    channelId: 'channel-1',
    subscriptionId: 'subscription-1',
    adapterKind: 'local-agent',
    lifecycle,
    generation: '1',
    sequence: '1',
    correlationId: 'correlation-1',
    backpressure,
    bufferedItems: backpressure === 'normal' ? 0 : 1,
    bufferCapacity: 1,
    terminalReason: lifecycle === 'closed' ? 'cancelled' : '',
    actionHint: '',
    occurredAt: null,
  };
}

function createEventStream<T>() {
  const queue: T[] = [];
  const waiters: Array<(result: IteratorResult<T>) => void> = [];
  const rejecters: Array<(error: Error) => void> = [];
  let ended = false;
  const subscription: NimiRealtimeSubscription<NimiAgentRealtimeEvent> = {
    [Symbol.asyncIterator]() {
      return {
        next: async () => {
          const value = queue.shift();
          if (value !== undefined) return { done: false as const, value };
          if (ended) return { done: true as const, value: undefined };
          return new Promise<IteratorResult<T>>((resolve, reject) => {
            waiters.push(resolve);
            rejecters.push(reject);
          });
        },
      } as AsyncIterator<T>;
    },
    cancel: async () => {
      ended = true;
      rejecters.length = 0;
      for (const resolve of waiters.splice(0)) {
        resolve({ done: true, value: undefined });
      }
    },
  } as NimiRealtimeSubscription<NimiAgentRealtimeEvent>;
  return {
    subscription,
    fail(error: Error) {
      ended = true;
      waiters.length = 0;
      for (const reject of rejecters.splice(0)) reject(error);
    },
    push(value: T) {
      const resolve = waiters.shift();
      if (resolve) rejecters.shift();
      if (resolve) resolve({ done: false, value });
      else queue.push(value);
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}
