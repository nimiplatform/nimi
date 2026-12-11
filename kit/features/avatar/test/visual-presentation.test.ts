import { beforeEach, expect, it, vi } from 'vitest';
import { joinAvatarPresentation } from '../src/visual-presentation.js';

const engine = vi.hoisted(() => ({
  on: vi.fn(), setChannelProfile: vi.fn(), setClientRole: vi.fn(), joinChannel: vi.fn(),
  publishLocalAudioStream: vi.fn(), publishLocalVideoStream: vi.fn(),
  startAudioCapture: vi.fn(), startPreview: vi.fn(), stopAudioCapture: vi.fn(), stopPreview: vi.fn(),
  getAudioTrack: vi.fn(), getVideoTrack: vi.fn(),
}));
vi.mock('aliyun-rtc-sdk', () => ({
  default: { setLogLevel: vi.fn(), getInstance: () => engine }, AliRtcLogLevel: {}, AliRtcSdkChannelProfile: {},
  AliRtcSdkClientRole: {}, AliRtcSubscribeState: {}, AliRtcVideoTrack: {}, AliRtcRawDataStreamType: {},
}));
beforeEach(() => vi.resetAllMocks());

it.each(['microphone', 'camera'] as const)('releases %s hardware when publishing fails', async kind => {
  const player = await joinAvatarPresentation(document.createElement('video'), {
    transport: 'artc', channelId: 'ch', participantId: 'p', applicationId: 'app', joinToken: 'fixture', expiresAtUnixSeconds: 1,
  });
  const track = { stop: vi.fn() };
  const audio = kind === 'microphone';
  (audio ? engine.getAudioTrack : engine.getVideoTrack).mockResolvedValue(track);
  const error = new Error('publish failed');
  (audio ? engine.publishLocalAudioStream : engine.publishLocalVideoStream).mockRejectedValueOnce(error);
  await expect(player.startCapture(kind, vi.fn())).rejects.toBe(error);
  expect(audio ? engine.startAudioCapture : engine.startPreview).toHaveBeenCalledOnce();
  expect(audio ? engine.stopAudioCapture : engine.stopPreview).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
});
