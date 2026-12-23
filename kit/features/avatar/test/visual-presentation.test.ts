import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { joinAvatarPresentation } from '../src/visual-presentation.js';

const engine = vi.hoisted(() => ({
  on: vi.fn(), setChannelProfile: vi.fn(), setClientRole: vi.fn(), joinChannel: vi.fn(),
  publishLocalAudioStream: vi.fn(), publishLocalVideoStream: vi.fn(),
  startAudioCapture: vi.fn(), startPreview: vi.fn(), stopAudioCapture: vi.fn(), stopPreview: vi.fn(),
  getAudioTrack: vi.fn(), getVideoTrack: vi.fn(),
  muteAllRemoteAudioPlaying: vi.fn(), destroy: vi.fn(),
}));
vi.mock('aliyun-rtc-sdk', () => ({
  default: { setLogLevel: vi.fn(), getInstance: () => engine }, AliRtcLogLevel: {}, AliRtcSdkChannelProfile: {},
  AliRtcSdkClientRole: {}, AliRtcSubscribeState: {}, AliRtcVideoTrack: {}, AliRtcRawDataStreamType: {},
}));
beforeEach(() => vi.resetAllMocks());

function pauseCall(method: Mock) {
  let resume!: (result?: unknown) => void;
  const pending = new Promise(resolve => { resume = resolve; });
  const reached = new Promise<void>(resolve => {
    method.mockImplementationOnce(() => {
      resolve();
      return pending;
    });
  });
  return { reached, resume };
}

describe.each(['microphone', 'camera'] as const)('%s capture', kind => {
  const audio = kind === 'microphone';
  const start = audio ? engine.startAudioCapture : engine.startPreview;
  const stop = audio ? engine.stopAudioCapture : engine.stopPreview;
  const getTrack = audio ? engine.getAudioTrack : engine.getVideoTrack;
  const role = engine.setClientRole;
  const publish = audio ? engine.publishLocalAudioStream : engine.publishLocalVideoStream;

  async function join() {
    const video = document.createElement('video');
    video.pause = vi.fn();
    const player = await joinAvatarPresentation(video, {
      transport: 'artc', channelId: 'ch', participantId: 'p', applicationId: 'app', joinToken: 'fixture', expiresAtUnixSeconds: 1,
    });
    role.mockClear();
    publish.mockClear();
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    getTrack.mockResolvedValue(track);
    return { player, track };
  }

  it.each(['start', 'getTrack', 'role', 'publish'] as const)('closes while waiting for %s', async step => {
    const { player, track } = await join();
    const method = { start, getTrack, role, publish }[step];
    const { reached, resume } = pauseCall(method);
    const onDeviceLost = vi.fn();
    const capture = player.startCapture(kind, onDeviceLost);
    await reached;
    await player.close();
    expect(engine.destroy).toHaveBeenCalledOnce();
    const hasTrack = step === 'role' || step === 'publish';
    if (hasTrack) expect(track.stop).toHaveBeenCalledOnce();

    resume(step === 'getTrack' ? track : undefined);
    await capture;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(role).toHaveBeenCalledTimes(hasTrack ? 1 : 0);
    expect(publish).toHaveBeenCalledTimes(step === 'publish' ? 1 : 0);
    track.dispatchEvent(new Event('ended'));
    expect(onDeviceLost).not.toHaveBeenCalled();
  });

  it('preserves a late publish error without stopping the track twice', async () => {
    const { player, track } = await join();
    const { reached, resume } = pauseCall(publish);
    const capture = player.startCapture(kind, vi.fn());
    await reached;
    await player.close();
    const error = new Error('publish cancelled');
    resume(Promise.reject(error));
    await expect(capture).rejects.toBe(error);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
  });

  it('does not let publishing reopen a device when no track was returned', async () => {
    const { player } = await join();
    getTrack.mockResolvedValueOnce(undefined);
    await expect(player.startCapture(kind, vi.fn())).rejects.toThrow(/track/);
    expect(role).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('releases hardware when publishing fails', async () => {
    const { player, track } = await join();
    const error = new Error('publish failed');
    publish.mockRejectedValueOnce(error);
    await expect(player.startCapture(kind, vi.fn())).rejects.toBe(error);
    expect(start).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    await player.close();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('publishes and reports device loss while open', async () => {
    const { player, track } = await join();
    const onDeviceLost = vi.fn();
    await player.startCapture(kind, onDeviceLost);
    expect(publish).toHaveBeenCalledWith(true);
    track.dispatchEvent(new Event('ended'));
    expect(onDeviceLost).toHaveBeenCalledOnce();
    await player.close();
  });

  it('ignores device loss and rejects new capture after close', async () => {
    const { player, track } = await join();
    const onDeviceLost = vi.fn();
    await player.startCapture(kind, onDeviceLost);
    await player.close();
    track.dispatchEvent(new Event('ended'));
    expect(onDeviceLost).not.toHaveBeenCalled();
    await expect(player.startCapture(kind, vi.fn())).rejects.toThrow(/closed/);
    expect(start).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });
});
