import { RemoteSourceAccessState, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';

export type HomeRemoteSummary = Readonly<{
  primaryState: 'this-pc' | 'unbound' | 'other-pc' | 'unknown';
  remoteEnabled: boolean | null;
  connectedClientCount: number;
  pendingConfirmCount: number;
}>;

export function deriveHomeRemoteSummary(input: {
  primarySuccess: boolean;
  primaryData: { bindingId?: string; thisRuntime?: boolean } | undefined;
  remoteData: GetRemoteAccessStateResponse | undefined;
}): HomeRemoteSummary {
  if (!input.primarySuccess || !input.primaryData) {
    return { primaryState: 'unknown', remoteEnabled: null, connectedClientCount: 0, pendingConfirmCount: 0 };
  }
  const primaryState = input.primaryData.thisRuntime
    ? 'this-pc'
    : input.primaryData.bindingId
      ? 'other-pc'
      : 'unbound';
  const { bindingId, thisRuntime } = input.primaryData;
  const remote = thisRuntime && bindingId && bindingId === input.remoteData?.bindingId ? input.remoteData : undefined;
  const remoteEnabled = remote?.enabled ?? null;
  const connectedClientCount = remote?.connections.length ?? 0;
  const pendingConfirmCount = remote?.sources.filter(
    (source) => source.state === RemoteSourceAccessState.PENDING || source.state === RemoteSourceAccessState.CHANGED,
  ).length ?? 0;
  return { primaryState, remoteEnabled, connectedClientCount, pendingConfirmCount };
}
