import { CoreClient } from '../core-client/index.js';
import { RuntimeTypedClient, type RuntimeTypedCallOptions } from '../core-generated/runtime-typed-client.js';
import type { NimiAppFeatureAvailability } from '../core/app/local-app-runtime-platform.js';
import type { RuntimeClientSession } from '../realm/runtime-client.js';
import { createNimiError, isNimiError } from '../types/index.js';
import type { RuntimeConnectionStateDto } from '../core-generated/realm-typed-client.js';
import { createNimiAppAIConfigClient, type NimiAppAIConfigClient } from '../core/ai/capability-configuration.js';
import { appOpeningError, RuntimeDataChannelTransport, type RuntimeDataChannel } from './remote-data-channel.js';
import {
  REMOTE_TUNNEL_BUFFER_LOW_THRESHOLD,
  REMOTE_TUNNEL_CHANNEL_LABEL,
  REMOTE_TUNNEL_CHANNEL_PROTOCOL,
  createRemoteTunnelClient,
  getRemoteAppTunnelStatus,
  requestRemoteAppWake,
  type RemoteTunnelClient,
} from './remote-tunnel-channel.js';

export type { RuntimeDataChannel } from './remote-data-channel.js';
export {
  REMOTE_TUNNEL_BUFFER_LOW_THRESHOLD,
  REMOTE_TUNNEL_CHANNEL_LABEL,
  REMOTE_TUNNEL_CHANNEL_PROTOCOL,
  REMOTE_TUNNEL_CHUNK_BYTES,
  REMOTE_TUNNEL_CREDIT_LOW_WATERMARK,
  REMOTE_TUNNEL_INITIAL_WINDOW_BYTES,
  REMOTE_TUNNEL_MAX_ACTIVE_STREAMS,
  REMOTE_TUNNEL_MAX_BUFFERED_BYTES,
  REMOTE_TUNNEL_MAX_FRAME_BYTES,
  RemoteAppWakeStatus,
  RemoteTunnelFrame,
  RemoteTunnelFrameKind,
  RemoteTunnelResetCode,
  RemoteTunnelStreamKind,
  RemoteTunnelWebSocketOpcode,
  RuntimeTunnelChannelTransport,
  createRemoteTunnelClient,
  decodeRemoteTunnelFrame,
  encodeRemoteTunnelFrame,
  getRemoteAppTunnelStatus,
  requestRemoteAppWake,
  tunnelResetReasonCode,
  type CreateRemoteTunnelClientOptions,
  type RemoteAppTunnelStatus,
  type RemoteAppWakeResult,
  type RemoteAppWakeStatusName,
  type RemoteTunnelClient,
  type RemoteTunnelHeader,
  type RemoteTunnelWebSocketChannel,
  type RemoteTunnelWebSocketOpenOptions,
  type RuntimeTunnelChannelTransportOptions,
} from './remote-tunnel-channel.js';

export type RuntimePeerDescription = { type: 'offer' | 'answer'; sdp: string };
export interface RuntimePeerConnection {
  readonly localDescription: { type: string; sdp?: string } | null;
  readonly iceGatheringState: string;
  readonly connectionState: string;
  createDataChannel(): RuntimeDataChannel;
  createTunnelChannel?(): RuntimeDataChannel;
  createOffer(): Promise<RuntimePeerDescription>;
  setLocalDescription(description: RuntimePeerDescription): Promise<void>;
  setRemoteDescription(description: RuntimePeerDescription): Promise<void>;
  onGatheringChange(listener: () => void): () => void;
  onIceCandidate?(listener: (candidate: string | null) => void): () => void;
  onConnectionChange(listener: () => void): () => void;
  close(): void;
}
const DEFAULT_DISCONNECT_GRACE_MS = 15_000;
const STREAM_METADATA_ATTRIBUTE = 'a=nimi-runtime-stream-metadata:1';
const OFFER_GATHER_TIMEOUT_MS = 15_000;
const OFFER_GATHER_CANDIDATE_GRACE_MS = 2_500;
const ANSWER_FAST_POLL_INTERVAL_MS = 300;
const ANSWER_FAST_POLL_WINDOW_MS = 3_000;
const ANSWER_POLL_INTERVAL_MS = 1_500;

export type RuntimePeerFactory = (stunUrls: readonly string[]) => RuntimePeerConnection;
export type RemoteRuntimeConnectState = 'gathering' | 'waiting-for-pc' | 'awaiting-pc-approval' | 'connecting' | 'connected' | 'closed';
export type RemoteRuntimeConnectOptions = {
  readonly peerFactory?: RuntimePeerFactory;
  readonly expectedBindingId?: string;
  readonly expectedSourceRevision?: number;
  readonly disconnectGraceMs?: number;
  readonly enableTunnel?: boolean;
  readonly signal?: AbortSignal;
  readonly onState?: (state: RemoteRuntimeConnectState) => void;
};

// @nimi-authority: rule.nimi.sdks.client-core.remote-runtime-carrier
// @nimi-authority: rule.nimi.runtime.remote-access.direct-transport
export async function connectRemoteRuntime(session: RuntimeClientSession, options: RemoteRuntimeConnectOptions = {}) {
  if (!session.active || options.signal?.aborted) throw unavailable();
  const current = await session.read();
  if (!current.primary) throw createNimiError({ message: 'Bind your primary Runtime in PC Home first.', reasonCode: 'PRIMARY_RUNTIME_NOT_BOUND', source: 'realm' });
  if (options.expectedBindingId !== undefined && current.primary.bindingId !== options.expectedBindingId) {
    throw createNimiError({ message: 'The primary Runtime binding changed.', reasonCode: 'PRIMARY_RUNTIME_BINDING_CHANGED', source: 'realm' });
  }
  if (options.expectedSourceRevision !== undefined && current.source.sourceRevision !== options.expectedSourceRevision) {
    throw createNimiError({ message: 'The registered App source changed.', reasonCode: 'RUNTIME_CLIENT_SOURCE_CHANGED', source: 'realm' });
  }
  if (current.primary.presence === 'offline') {
    throw createNimiError({ message: 'The primary PC has not contacted Realm recently.', reasonCode: 'PRIMARY_RUNTIME_OFFLINE', source: 'realm' });
  }
  if (current.primary.presence === 'unknown') {
    throw createNimiError({ message: 'Realm could not check the primary PC’s presence.', reasonCode: 'RUNTIME_COORDINATION_UNAVAILABLE', source: 'realm' });
  }
  // Owner management does not need the ordinary App's AI/Agent operation clients.
  const appClients = current.source.role === 'official_manager' ? null : (await import('./remote-app.js')).createRemoteRuntimeAppClients;
  if (!session.active || options.signal?.aborted) throw unavailable();
  assertStunUrls(current.stunUrls);
  const sourceHasTunnel = current.source.role === 'app'
    && Array.isArray(current.source.appAccess)
    && current.source.appAccess.includes('remote.tunnel');
  const wantsTunnel = current.source.role === 'app'
    && (options.enableTunnel === true || (options.enableTunnel !== false && sourceHasTunnel));
  const peer = (options.peerFactory ?? createBrowserRuntimePeer)(current.stunUrls);
  const channel = peer.createDataChannel();
  let tunnelChannel: RuntimeDataChannel | undefined;
  if (wantsTunnel) {
    if (typeof peer.createTunnelChannel === 'function') {
      // Open DC2 alongside DC1 on the same RTCPeerConnection.
      // Closing DC2 NEVER closes DC1.
      tunnelChannel = peer.createTunnelChannel();
    } else if (options.enableTunnel === true) {
      channel.close();
      peer.close();
      throw createNimiError({
        message: 'This platform needs a WebRTC tunnel data channel adapter.',
        reasonCode: 'SDK_RUNTIME_REMOTE_ADAPTER_REQUIRED',
        source: 'sdk',
      });
    }
  }
  const controller = new AbortController();
  const disconnectGraceMs = typeof options.disconnectGraceMs === 'number'
    && Number.isFinite(options.disconnectGraceMs) && options.disconnectGraceMs >= 0
    ? options.disconnectGraceMs
    : DEFAULT_DISCONNECT_GRACE_MS;
  let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  const clearDisconnectTimer = () => {
    if (disconnectTimer !== null) {
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
    }
  };
  let transport: RuntimeDataChannelTransport | undefined;
  let tunnelClient: RemoteTunnelClient | undefined;
  let closed = false;
  const dispose: Array<() => void> = [];
  const close = () => {
    if (closed) return;
    closed = true;
    clearDisconnectTimer();
    controller.abort();
    tunnelClient?.close();
    tunnelChannel?.close();
    transport?.close();
    channel.close();
    peer.close();
    for (const off of dispose) off();
    session.signal.removeEventListener('abort', close); options.signal?.removeEventListener('abort', close);
    options.onState?.('closed');
  };
  session.signal.addEventListener('abort', close, { once: true });
  options.signal?.addEventListener('abort', close, { once: true });
  dispose.push(peer.onConnectionChange(() => {
    const state = peer.connectionState;
    if (state === 'failed' || state === 'closed') {
      close();
      return;
    }
    if (state === 'disconnected') {
      if (disconnectTimer === null) {
        if (!(disconnectGraceMs > 0)) {
          close();
          return;
        }
        disconnectTimer = setTimeout(() => {
          disconnectTimer = null;
          if (!closed && peer.connectionState !== 'connected') close();
        }, disconnectGraceMs);
      }
      return;
    }
    if (state === 'connected') {
      clearDisconnectTimer();
    }
  }));
  dispose.push(channel.onClose(close));
  try {
    options.onState?.('gathering');
    const offer = await peer.createOffer();
    let candidateSeen = false;
    let notifyCandidate: (() => void) | null = null;
    const offPreCandidate = typeof peer.onIceCandidate === 'function'
      ? peer.onIceCandidate(candidate => {
        if (candidate) {
          candidateSeen = true;
          notifyCandidate?.();
        }
      })
      : () => {};
    try {
      await peer.setLocalDescription(offer);
      await waitForOfferGathering(
        peer,
        () => candidateSeen || hasIceCandidate(peer.localDescription?.sdp),
        listener => {
          notifyCandidate = listener;
          return () => { notifyCandidate = null; };
        },
        controller.signal,
        OFFER_GATHER_TIMEOUT_MS,
        OFFER_GATHER_CANDIDATE_GRACE_MS,
      );
    } finally {
      offPreCandidate();
    }
    const sdp = peer.localDescription?.sdp;
    if (!sdp || hasRelayCandidate(sdp)) throw unavailable();
    // The original v1 decoders reject unknown fields. Signal support before
    // opening the channel, without changing ICE candidates or call metadata.
    const extended = sdp.replace(/^m=/m, STREAM_METADATA_ATTRIBUTE + '\r\nm=');
    const offerSdp = extended.length <= 32768 ? extended : sdp;
    const proposed = await session.createConnection(offerSdp, current.primary.bindingId);
    const initialAwaitingApproval = (proposed.status as string) === 'awaiting_pc_approval';
    options.onState?.(initialAwaitingApproval ? 'awaiting-pc-approval' : 'waiting-for-pc');
    const answer = await waitForConnectionAnswer(session, proposed, controller.signal, options.onState, initialAwaitingApproval);
    if (answer.status === 'rejected') throw createNimiError({
      message: answer.rejectionReason === 'SOURCE_NOT_ALLOWED' ? 'This source is not allowed. Check its access in PC Home.' : 'A direct connection could not be established.',
      reasonCode: answer.rejectionReason || 'DIRECT_CONNECTION_UNAVAILABLE', source: 'runtime' });
    if (!answer.answerSdp || hasRelayCandidate(answer.answerSdp)) throw unavailable();
    const streamMetadata = offerSdp !== sdp && answer.answerSdp.split(/\r?\nm=/, 1)[0]!.split(/\r?\n/).includes(STREAM_METADATA_ATTRIBUTE);
    options.onState?.('connecting');
    // Subscribe before applying the answer so even a loopback peer's first
    // ordered frame belongs to this connection. Owner sessions do not send it.
    let features: NimiAppFeatureAvailability | undefined;
    let notifyReady: (() => void) | undefined;
    transport = new RuntimeDataChannelTransport(channel, () => session.active,
      current.source.role === 'app' ? value => { features = value; notifyReady?.(); } : undefined);
    transport.signal.addEventListener('abort', close, { once: true });
    await peer.setRemoteDescription({ type: 'answer', sdp: answer.answerSdp });
    await waitForPrimaryChannel(
      () => channel.readyState === 'open' && (current.source.role === 'official_manager' || !!features),
      listener => { notifyReady = listener; return channel.onOpen(listener); },
      transport.signal,
      () => channel.readyState === 'open' && current.source.role === 'app' && !features ? appOpeningError() : unavailable(),
    );
    if (!session.active || closed) throw unavailable();
    const runtime = new RuntimeTypedClient(new CoreClient({ transport }));
    options.onState?.('connected');
    const base = { identity: session.identity, primary: current.primary, sourceRevision: current.source.sourceRevision, close };
    if (current.source.role === 'official_manager') {
      return Object.freeze({ ...base, get closed() { return closed; }, role: 'official_manager' as const, management: Object.freeze({
        state: () => runtime.getRuntimeServiceState({}),
        access: () => runtime.getRemoteAccessState({}),
        pauseSource: (clientId: string, paused: boolean) => runtime.setRemoteSourcePaused({ clientId, paused, expectedBindingId: current.primary!.bindingId }),
        appAIConfig: (appId: string): RemoteManagerAppAIConfigClient => createRemoteManagerAppAIConfigClient(appId, runtime),
        stop: () => runtime.requestRuntimeStop({}),
      }) });
    }
    if (tunnelChannel) {
      tunnelClient = createRemoteTunnelClient({
        channel: tunnelChannel,
        ...(typeof peer.createTunnelChannel === 'function' ? { createChannel: () => peer.createTunnelChannel!() } : {}),
        isPeerOpen: () => !closed && session.active && !transport?.closed,
        runtime,
      });
    }
    return Object.freeze({
      ...base,
      get closed() { return closed; },
      role: 'app' as const,
      features: features!,
      ...appClients!(runtime, current.appId, { personalWorkspace: features!.personalWorkspace, streamMetadata }),
      getRemoteAppTunnelStatus: (callOptions?: RuntimeTypedCallOptions) => getRemoteAppTunnelStatus(runtime, callOptions),
      requestRemoteAppWake: (callOptions?: RuntimeTypedCallOptions) => requestRemoteAppWake(runtime, callOptions),
      ...(tunnelClient ? { tunnel: tunnelClient } : {}),
    });
  } catch (reason) { close(); throw reason; }
}

async function waitForConnectionAnswer(
  session: RuntimeClientSession,
  proposed: RuntimeConnectionStateDto,
  connection: AbortSignal,
  onState?: RemoteRuntimeConnectOptions['onState'],
  notifiedAwaitingApproval = false,
) {
  const startedAt = Date.now();
  const deadline = Math.min(Date.parse(proposed.expiresAt), startedAt + 90_000);
  const remaining = deadline - startedAt;
  if (!(remaining > 0)) throw unavailable();
  let rateLimited = false;
  const nextPollInterval = () => (
    !rateLimited && Date.now() - startedAt < ANSWER_FAST_POLL_WINDOW_MS
      ? ANSWER_FAST_POLL_INTERVAL_MS
      : ANSWER_POLL_INTERVAL_MS
  );
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), remaining);
  const signal = AbortSignal.any([connection, timeout.signal]);
  try {
    let wait = nextPollInterval();
    let awaitingApproval = notifiedAwaitingApproval;
    while (session.active && !signal.aborted && Date.now() < deadline) {
      await delay(wait, signal);
      if (signal.aborted || !session.active || Date.now() >= deadline) throw unavailable();
      try {
        const result = await session.readConnection(proposed.connectionId, proposed.bindingId, signal);
        if (signal.aborted || !session.active || Date.now() >= deadline) throw unavailable();
        const status = result.status as string;
        if (status === 'awaiting_pc_approval') {
          if (!awaitingApproval) {
            awaitingApproval = true;
            onState?.('awaiting-pc-approval');
          }
          wait = nextPollInterval();
          continue;
        }
        if (status !== 'pending') return result;
        wait = nextPollInterval();
      } catch (error) {
        if (timeout.signal.aborted) throw unavailable();
        if (!isNimiError(error) || error.source !== 'realm' || error.details?.status !== 429) throw error;
        if (connection.aborted) throw unavailable();
        const retryAfter = error.details.retryAfterMs;
        if (typeof retryAfter !== 'number') throw error;
        rateLimited = true;
        wait = Math.max(ANSWER_POLL_INTERVAL_MS, retryAfter);
        if (Date.now() + wait >= deadline) throw error;
      }
    }
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
}

export type RemoteManagerAppAIConfigClient = Omit<NimiAppAIConfigClient, 'seedFromAccountDefault'>;
export type RemoteRuntimeConnection = Awaited<ReturnType<typeof connectRemoteRuntime>>;
export type RemoteRuntimeAppConnection = Extract<RemoteRuntimeConnection, { role: 'app' }>;

function createRemoteManagerAppAIConfigClient(
  appId: string,
  runtime: RuntimeTypedClient,
): RemoteManagerAppAIConfigClient {
  const client = createNimiAppAIConfigClient({ appId, runtime });
  return Object.freeze({
    appId: client.appId,
    owner: client.owner,
    get: client.get,
    overwrite: client.overwrite,
    listOptions: client.listOptions,
    deleteSlot: client.deleteSlot,
  });
}

/** Browser adapter. Native clients supply the same small peer/channel carrier
 * through peerFactory; neither adapter starts a local Runtime. */
export function createBrowserRuntimePeer(stunUrls: readonly string[]): RuntimePeerConnection {
  assertStunUrls(stunUrls);
  if (typeof RTCPeerConnection !== 'function') throw createNimiError({ message: 'This platform needs a WebRTC peer adapter.', reasonCode: 'SDK_RUNTIME_REMOTE_ADAPTER_REQUIRED', source: 'sdk' });
  const peer = new RTCPeerConnection({ iceServers: stunUrls.length ? [{ urls: [...stunUrls] }] : [], iceTransportPolicy: 'all' });
  const watch = (name: string, listener: () => void) => { peer.addEventListener(name, listener); return () => peer.removeEventListener(name, listener); };
  return {
    get localDescription() { return peer.localDescription; }, get iceGatheringState() { return peer.iceGatheringState; }, get connectionState() { return peer.connectionState; },
    createDataChannel: () => adaptBrowserChannel(peer.createDataChannel('nimi-runtime-v1', { ordered: true, protocol: 'nimi-runtime-protobuf-v1' }), 256 * 1024),
    createTunnelChannel: () => adaptBrowserChannel(
      peer.createDataChannel(REMOTE_TUNNEL_CHANNEL_LABEL, { ordered: true, protocol: REMOTE_TUNNEL_CHANNEL_PROTOCOL }),
      REMOTE_TUNNEL_BUFFER_LOW_THRESHOLD,
    ),
    createOffer: async () => { const result = await peer.createOffer(); if (!result.sdp) throw unavailable(); return { type: 'offer', sdp: result.sdp }; },
    setLocalDescription: description => peer.setLocalDescription(description), setRemoteDescription: description => peer.setRemoteDescription(description),
    onGatheringChange: listener => watch('icegatheringstatechange', listener),
    onIceCandidate: listener => {
      const receive = (event: RTCPeerConnectionIceEvent) => {
        const candidate = event.candidate?.candidate;
        listener(candidate && candidate.length > 0 ? candidate : null);
      };
      peer.addEventListener('icecandidate', receive);
      return () => peer.removeEventListener('icecandidate', receive);
    },
    onConnectionChange: listener => watch('connectionstatechange', listener), close: () => peer.close(),
  };
}
function adaptBrowserChannel(channel: RTCDataChannel, bufferLowThreshold = 256 * 1024): RuntimeDataChannel {
  channel.binaryType = 'arraybuffer'; channel.bufferedAmountLowThreshold = bufferLowThreshold;
  const watch = (name: string, listener: () => void) => { channel.addEventListener(name, listener); return () => channel.removeEventListener(name, listener); };
  return {
    get readyState() { return channel.readyState; }, get bufferedAmount() { return channel.bufferedAmount; },
    send: bytes => channel.send(new Uint8Array(bytes)), close: () => channel.close(),
    onOpen: listener => watch('open', listener), onClose: listener => watch('close', listener), onBufferLow: listener => watch('bufferedamountlow', listener),
    onMessage: listener => { const receive = (event: MessageEvent) => { if (event.data instanceof ArrayBuffer) listener(new Uint8Array(event.data)); else channel.close(); };
      channel.addEventListener('message', receive); return () => channel.removeEventListener('message', receive); },
  };
}
function assertStunUrls(values: readonly string[]): void {
  if (values.length > 8) throw unavailable();
  for (const value of values) {
    const match = /^(stun|stuns):(.+)$/.exec(value);
    if (!match || /[/?#]/.test(match[2])) throw unavailable();
    const parsed = new URL('https://' + match[2]);
    if (!parsed.hostname || parsed.username || parsed.password || parsed.port === '0') throw unavailable();
  }
}
function hasIceCandidate(sdp?: string): boolean { return typeof sdp === 'string' && sdp.split(/\r?\n/).some(line => line.startsWith('a=candidate:')); }
function hasRelayCandidate(sdp: string): boolean { return sdp.split(/\r?\n/).some(line => line.startsWith('a=candidate:') && /\btyp relay(?:\s|$)/.test(line)); }
function waitForOfferGathering(
  peer: RuntimePeerConnection,
  hasCandidate: () => boolean,
  subscribeCandidate: (listener: () => void) => () => void,
  signal: AbortSignal,
  timeoutMs: number,
  candidateGraceMs: number,
): Promise<void> {
  if (signal.aborted) return Promise.reject(unavailable());
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      offGathering();
      offCandidate();
      clearTimeout(hardTimer);
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      signal.removeEventListener('abort', abort);
    };
    const finish = () => { cleanup(); resolve(); };
    const abort = () => { cleanup(); reject(unavailable()); };
    const armGrace = () => {
      if (graceTimer !== null || !hasCandidate()) return;
      graceTimer = setTimeout(() => {
        graceTimer = null;
        finish();
      }, candidateGraceMs);
    };
    const check = () => {
      if (peer.iceGatheringState === 'complete') {
        finish();
        return;
      }
      armGrace();
    };
    const offGathering = peer.onGatheringChange(check);
    const offCandidate = subscribeCandidate(check);
    const hardTimer = setTimeout(() => {
      if (peer.iceGatheringState === 'complete' || hasCandidate()) {
        finish();
        return;
      }
      abort();
    }, timeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    check();
  });
}
function waitForPrimaryChannel(
  ready: () => boolean,
  subscribe: (listener: () => void) => () => void,
  signal: AbortSignal,
  timeoutError: () => Error,
): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const check = () => { if (ready()) { cleanup(); resolve(); } };
    const abort = () => { cleanup(); reject(signal.reason); };
    const off = subscribe(check);
    const timer = setTimeout(() => { cleanup(); reject(timeoutError()); }, 15_000);
    const cleanup = () => { off(); clearTimeout(timer); signal.removeEventListener('abort', abort); };
    signal.addEventListener('abort', abort, { once: true }); check();
  });
}
function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(unavailable()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, milliseconds);
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
}
function unavailable() { return createNimiError({ message: 'A direct connection to the primary Runtime is unavailable.', reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE', source: 'sdk' }); }
