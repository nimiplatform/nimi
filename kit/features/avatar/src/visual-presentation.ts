/** The Runtime-issued channel handle exists only for the admitted Session. */
export interface AvatarPresentationGrant {
  readonly transport: string;
  readonly channelId: string;
  readonly participantId: string;
  readonly applicationId: string;
  readonly joinToken: string;
  readonly expiresAtUnixSeconds: string | bigint | number;
  readonly renderParticipantId?: string;
}

export interface AvatarPresentationPlayer {
  suspend(): void;
  resume(): void;
  startCapture(kind: 'microphone' | 'camera', onDeviceLost: () => void): Promise<void>;
  close(): Promise<void>;
}

/** Receives the performer's tracks. Playback changes do not acknowledge a remote interrupt. */
export async function joinAvatarPresentation(
  video: HTMLVideoElement,
  grant: AvatarPresentationGrant,
  onTrack?: (track: 'audio' | 'video', subscribed: boolean) => void,
): Promise<AvatarPresentationPlayer> {
  if (grant.transport !== 'artc') throw new Error('Unsupported visual presentation transport');
  const {
    default: AliRtc,
    AliRtcLogLevel,
    AliRtcSdkChannelProfile,
    AliRtcSdkClientRole,
    AliRtcSubscribeState,
    AliRtcVideoTrack,
    AliRtcRawDataStreamType,
  } = await import('aliyun-rtc-sdk');
  AliRtc.setLogLevel(AliRtcLogLevel.NONE);
  const engine = AliRtc.getInstance({ instanceId: crypto.randomUUID() });
  const renderId = grant.renderParticipantId;
  let remoteId = '';
  let suspended = false;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const captureTracks = new Set<MediaStreamTrack>();
  video.playsInline = true;
  video.autoplay = true;

  function trackChanged(kind: 'audio' | 'video', uid: string, state: number) {
    if (signal.aborted || (renderId && uid !== renderId)) return;
    if (state === AliRtcSubscribeState.AliRtcStateSubscribed) {
      remoteId = uid;
      if (!suspended && kind === 'video')
        engine.setRemoteViewConfig(video, uid, AliRtcVideoTrack.AliRtcVideoTrackCamera);
      if (!suspended && kind === 'audio') engine.muteAllRemoteAudioPlaying(false);
      onTrack?.(kind, true);
    } else if (state === AliRtcSubscribeState.AliRtcStateNoSubscribe) {
      if (kind === 'video' && uid === remoteId) remoteId = '';
      onTrack?.(kind, false);
    }
  }
  engine.on('videoSubscribeStateChanged', (uid, _old, state) => trackChanged('video', uid, state));
  engine.on('audioSubscribeStateChanged', (uid, _old, state) => trackChanged('audio', uid, state));
  try {
    engine.setChannelProfile(AliRtcSdkChannelProfile.AliRtcSdkInteractiveLive);
    await engine.publishLocalAudioStream(false);
    await engine.publishLocalVideoStream(false);
    await engine.setClientRole(AliRtcSdkClientRole.AliRtcSdkLive);
    await engine.joinChannel(grant.joinToken, grant.participantId);
  } catch (error) {
    await engine.destroy();
    // The vendor's free-form reason and extra data can contain channel credentials.
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    const category = typeof code === 'number' && Number.isSafeInteger(code)
      ? ` (RTC ${code})`
      : error instanceof DOMException && ['NotAllowedError', 'NotSupportedError', 'SecurityError', 'NetworkError'].includes(error.name)
        ? ` (${error.name})` : '';
    throw new Error(`Could not join the presentation channel${category}`);
  }

  return {
    async startCapture(kind, onDeviceLost) {
      if (signal.aborted) throw new Error('The presentation channel has closed');
      const audio = kind === 'microphone';
      if (audio) await engine.startAudioCapture();
      else await engine.startPreview();
      let track: MediaStreamTrack | undefined;
      try {
        track = audio
          ? await engine.getAudioTrack()
          : await engine.getVideoTrack({ streamType: AliRtcRawDataStreamType.AliRtcSdkStreamTypeCapture });
        // Permission can outlive the player. Retrieve even a late track to release it.
        if (signal.aborted) {
          track?.stop();
          return;
        }
        if (!track) throw new Error(`Could not get the ${kind} track`);
        captureTracks.add(track);
        await engine.setClientRole(AliRtcSdkClientRole.AliRtcSdkInteractive);
        if (signal.aborted) return;
        if (audio) await engine.publishLocalAudioStream(true);
        else await engine.publishLocalVideoStream(true);
        if (!signal.aborted) track.addEventListener('ended', onDeviceLost, { once: true, signal });
      } catch (error) {
        if (signal.aborted) throw error;
        if (track) {
          captureTracks.delete(track);
          track.stop();
        }
        if (audio) await engine.stopAudioCapture();
        else await engine.stopPreview();
        throw error;
      }
    },
    suspend() {
      if (signal.aborted || suspended) return;
      suspended = true;
      engine.muteAllRemoteAudioPlaying(true);
      video.pause();
      if (remoteId) engine.setRemoteViewConfig(null, remoteId, AliRtcVideoTrack.AliRtcVideoTrackCamera);
    },
    resume() {
      if (signal.aborted || !suspended) return;
      suspended = false;
      if (remoteId) engine.setRemoteViewConfig(video, remoteId, AliRtcVideoTrack.AliRtcVideoTrackCamera);
      engine.muteAllRemoteAudioPlaying(false);
    },
    async close() {
      if (signal.aborted) return;
      lifetime.abort();
      engine.muteAllRemoteAudioPlaying(true);
      for (const track of captureTracks) track.stop();
      captureTracks.clear();
      video.pause();
      video.srcObject = null;
      remoteId = '';
      await engine.destroy();
    },
  };
}
