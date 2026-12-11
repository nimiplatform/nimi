import { useEffect, useRef, useState } from 'react';
import { Button, InlineAlert, OverlayShell, TextField } from '@nimiplatform/kit/ui';
import { joinAvatarPresentation, type AvatarPresentationPlayer } from '@nimiplatform/kit/features/avatar/visual-presentation';
import type { NimiAppRuntimeClient, NimiVisualSessionOpened } from '@nimiplatform/sdk/app';
import { useLabRendererHost } from '../../renderer/context.js';
import { useTranslation } from '../../shell/i18n/index.js';

type Capability = 'video.portrait.animate' | 'video.transform' | 'realtime.interact';
type Session = {
  id: string;
  generation: string;
  sequence: number;
  player: AvatarPresentationPlayer;
  inputAudio: NimiVisualSessionOpened['inputAudio'];
  ai: NimiAppRuntimeClient['ai'];
};
async function portraitPcm(file: File, format: NonNullable<NimiVisualSessionOpened['inputAudio']>) {
  const decoder = new OfflineAudioContext(format.channelCount, 1, format.sampleRateHz);
  const data = await decoder.decodeAudioData(await file.arrayBuffer());
  const context = new OfflineAudioContext(format.channelCount, data.length, format.sampleRateHz);
  const source = context.createBufferSource();
  source.buffer = data;
  source.connect(context.destination);
  source.start();
  const rendered = await context.startRendering();
  const channels = Array.from({ length: format.channelCount }, (_, index) => rendered.getChannelData(index));
  const buffer = new Uint8Array(rendered.length * format.channelCount * 2);
  const view = new DataView(buffer.buffer);
  for (let frame = 0; frame < rendered.length; frame++) {
    for (let channel = 0; channel < channels.length; channel++) {
      const sample = Math.max(-1, Math.min(1, channels[channel]![frame]!));
      view.setInt16((frame * channels.length + channel) * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
    }
  }
  return buffer;
}
export function LabVisualSessionLauncher({ capability }: { capability: Capability }) {
  const { t } = useTranslation(),
    client = useLabRendererHost().sdk.localAppClient;
  const [open, setOpen] = useState(false),
    [notice, setNotice] = useState(''),
    [closure, setClosure] = useState(''),
    [busy, setBusy] = useState(false),
    [live, setLive] = useState(false);
  const [text, setText] = useState(''),
    [persona, setPersona] = useState(''),
    [sceneInstruction, setSceneInstruction] = useState(''),
    [image, setImage] = useState<File>(),
    [audio, setAudio] = useState<File>(),
    [ref, setRef] = useState<File>();
  const [refKind, setKind] = useState<'garment' | 'background' | 'object'>('garment');
  const video = useRef<HTMLVideoElement>(null),
    active = useRef<Session | null>(null),
    imageUpload = useRef<AbortController | null>(null),
    epoch = useRef(0),
    closureSequence = useRef(0),
    turn = useRef(0);
  const camera = capability === 'video.transform',
    hosted = capability === 'realtime.interact';
  const msg = (key: string) => t('CapabilityTests.visualSession.' + key);
  const showError = (e: unknown) => setNotice(e instanceof Error ? e.message : String(e));
  function stopLocal() {
    imageUpload.current?.abort();
    epoch.current++;
    turn.current++;
    const session = active.current;
    active.current = null;
    setLive(false);
    setBusy(false);
    void session?.player.close().catch(showError);
    return session;
  }
  async function close() {
    const session = stopLocal();
    if (!session) return;
    const sequence = ++closureSequence.current;
    setClosure(msg('confirmingClose'));
    const result = await session.ai.visualSessions.close({ visualSessionId: session.id }).catch(() => ({ ended: false }));
    if (sequence === closureSequence.current) setClosure(msg(result.ended ? 'closed' : 'notEnded'));
  }
  useEffect(() => () => {
    imageUpload.current?.abort();
    const session = active.current;
    active.current = null;
    epoch.current++;
    closureSequence.current++;
    turn.current++;
    if (session) {
      void session.player.close().catch(() => undefined);
      void session.ai.visualSessions.close({ visualSessionId: session.id }).catch(() => undefined);
    }
  }, [capability, client]);
  async function uploadImage(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error(msg('input'));
    imageUpload.current?.abort();
    const controller = new AbortController();
    imageUpload.current = controller;
    try {
      const uploaded = await client.ai.artifacts.uploadStream({
        body: file,
        mimeType: file.type as 'image/png' | 'image/jpeg' | 'image/webp',
        signal: controller.signal,
      });
      return uploaded.artifactId;
    } finally {
      if (imageUpload.current === controller) imageUpload.current = null;
    }
  }
  async function start() {
    if (busy || active.current) return;
    const lifetime = ++epoch.current;
    setBusy(true);
    try {
      if (!video.current || (!camera && !image)) throw new Error(msg('input'));
      const id = image && !camera ? await uploadImage(image) : '';
      if (lifetime !== epoch.current) return;
      const result = await client.ai.visualSessions.open(
        camera
          ? { mode: 'camera-transform', transformKind: 'background_replacement', instruction: text }
          : hosted
            ? { mode: 'hosted-conversation', persona, portraitArtifactId: id, resolution: '720p' }
            : { portraitArtifactId: id, resolution: '720p' },
      );
      let remoteEnded = false;
      void client.ai.visualSessions.waitForEnd({ visualSessionId: result.visualSessionId }).then(event => {
        if (lifetime !== epoch.current) return;
        remoteEnded = event.endReason === 'remote-disconnected';
        stopLocal();
        setNotice(msg('disconnected'));
      }, error => {
        if (lifetime !== epoch.current) return;
        void close();
        showError(error);
      });
      let player: AvatarPresentationPlayer | undefined;
      try {
        if (lifetime !== epoch.current || !video.current) return;
        player = await joinAvatarPresentation(video.current, result.presentation, (kind, subscribed) => {
          if (kind === 'video' && subscribed && lifetime === epoch.current) setNotice(msg('peer'));
        });
        if (lifetime !== epoch.current) return;
        active.current = {
          id: result.visualSessionId,
          sequence: 0,
          generation: result.generation,
          player,
          inputAudio: result.inputAudio,
          ai: client.ai,
        };
        setLive(true);
        setNotice(msg('pending'));
      } finally {
        if (active.current?.id !== result.visualSessionId) {
          void player?.close().catch(() => undefined);
          if (!remoteEnded) void client.ai.visualSessions.close({ visualSessionId: result.visualSessionId }).catch(() => undefined);
        }
      }
    } catch (error) {
      if (lifetime === epoch.current) showError(error);
    } finally {
      if (lifetime === epoch.current) setBusy(false);
    }
  }
  const step = (s: Session) => ({ visualSessionId: s.id, generation: s.generation, sequence: String(++s.sequence) });
  async function send() {
    const s = active.current;
    if (!s) return;
    const generation = ++turn.current;
    if (hosted) {
      await s.ai.visualSessions.append({ ...step(s), kind: 'user-text', text });
      if (generation === turn.current) s.player.resume();
      return;
    }
    if (!audio || !s.inputAudio) throw new Error(msg('input'));
    const format = s.inputAudio;
    const sampleBytes = format.channelCount * 2;
    const framesPerChunk = Math.min(Math.floor(format.maximumFrameBytes / sampleBytes),
      Math.floor(format.sampleRateHz * format.frameDurationMs / 1000));
    if (framesPerChunk < 1) throw new Error(msg('input'));
    const frameBytes = framesPerChunk * sampleBytes;
    const pcm = await portraitPcm(audio, format);
    if (generation !== turn.current) return;
    if (text) await s.ai.visualSessions.append({ ...step(s), kind: 'reply-text', text });
    for (let offset = 0; offset < pcm.length && generation === turn.current; offset += frameBytes) {
      await s.ai.visualSessions.append({ ...step(s), kind: 'pcm', pcm: pcm.subarray(offset, offset + frameBytes) });
      if (generation !== turn.current) return;
      if (offset === 0) s.player.resume();
      await new Promise((resolve) => setTimeout(resolve, format.frameDurationMs));
    }
  }
  async function interrupt() {
    const s = active.current;
    if (!s) return;
    turn.current++;
    s.player.suspend();
    const next = await s.ai.visualSessions.interrupt({ visualSessionId: s.id, generation: s.generation });
    s.generation = next.generation;
    s.sequence = 0;
    setNotice(msg('paused'));
  }
  async function change() {
    const s = active.current;
    if (!s || !ref) throw new Error(msg('input'));
    const generation = s.generation;
    const currentTurn = turn.current;
    const id = await uploadImage(ref);
    if (active.current !== s || s.generation !== generation || turn.current !== currentTurn) return;
    if (camera)
      await s.ai.visualSessions.append({
        ...step(s),
        kind: 'camera-edit',
        transformKind:
          refKind === 'garment'
            ? 'virtual_tryon'
            : refKind === 'object'
              ? 'subject_replacement'
              : 'background_replacement',
        instruction: text,
        imageArtifactIds: [id],
      });
    else
      await s.ai.visualSessions.append({
        ...step(s),
        kind: 'scene',
        referenceKind: refKind,
        imageArtifactId: id,
        instruction: sceneInstruction,
      });
    if (active.current === s && turn.current === currentTurn) setNotice(msg('applied'));
  }
  return (
    <>
      <Button size="sm" tone="secondary" onClick={() => setOpen(true)}>
        {msg(hosted ? 'hosted' : 'title')}
      </Button>
      <OverlayShell
        open={open}
        kind="drawer"
        size="lg"
        closeLabel={t('Common.close')}
        title={msg('title')}
        onClose={() => {
          void close().catch(showError);
          setOpen(false);
        }}
      >
        <div className="grid gap-3 p-4">
          <video ref={video} autoPlay playsInline className="w-full rounded-md bg-black" />
          {!camera && (
            <label>
              {msg('source')}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={live || busy}
                onChange={(e) => setImage(e.target.files?.[0])}
              />
            </label>
          )}
          {hosted && (
            <label>
              {msg('persona')}
              <TextField value={persona} disabled={busy || live} onChange={(e) => setPersona(e.currentTarget.value)} />
            </label>
          )}
          <label>
            {msg(hosted ? 'message' : camera ? 'operator' : 'drive')}
            <TextField value={text} onChange={(e) => setText(e.currentTarget.value)} />
          </label>
          {!hosted && !camera && (
            <label>
              {t('CapabilityTests.visualJob.audio')}
              <input type="file" accept="audio/*" onChange={(e) => setAudio(e.target.files?.[0])} />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={live || busy || (!camera && !image) || (hosted && !persona.trim()) || (camera && !text.trim())}
              onClick={() => void start()}
            >
              {msg('start')}
            </Button>
            {(hosted || camera) && (
              <Button
                disabled={!live}
                onClick={() => {
                  const session = active.current;
                  if (!session) return;
                  const closeOwned = () => {
                    if (active.current === session) void close().catch(showError);
                  };
                  void session.player
                    .startCapture(camera ? 'camera' : 'microphone', closeOwned)
                    .catch((error) => {
                      if (active.current !== session) return;
                      showError(error);
                      void close().catch(showError);
                    });
                }}
              >
                {msg('capture')}
              </Button>
            )}
            {!camera && (
              <>
                <Button disabled={!live || (hosted ? !text.trim() : !audio)} onClick={() => void send().catch(showError)}>
                  {msg(hosted ? 'send' : 'sendAudio')}
                </Button>
                <Button disabled={!live} onClick={() => void interrupt().catch(showError)}>
                  {msg('pause')}
                </Button>
              </>
            )}
            <Button disabled={!live} onClick={() => void close().catch(showError)}>
              {msg('close')}
            </Button>
          </div>
          <label>
            {msg('scene')}
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setRef(e.target.files?.[0])} />
          </label>
          <select aria-label={msg('scene')} value={refKind} onChange={(e) => setKind(e.target.value as typeof refKind)}>
            {(['object', 'garment', 'background'] as const).map((k) => (
              <option key={k} value={k}>
                {msg(k)}
              </option>
            ))}
          </select>
          {!camera && (
            <label>
              {msg('operator')}
              <TextField value={sceneInstruction} onChange={(e) => setSceneInstruction(e.currentTarget.value)} />
            </label>
          )}
          <Button disabled={!live || !ref} onClick={() => void change().catch(showError)}>
            {msg('change')}
          </Button>
          {notice && <InlineAlert tone="info">{notice}</InlineAlert>}
          {closure && <InlineAlert tone="info">{closure}</InlineAlert>}
        </div>
      </OverlayShell>
    </>
  );
}
