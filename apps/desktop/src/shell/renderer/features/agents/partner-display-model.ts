import type { NimiDisplaySelection } from '@nimiplatform/sdk/app';

export type DisplayReceiver = NimiDisplaySelection['receivers'][number];

export function supportsAppearance(data: NimiDisplaySelection, receiver: DisplayReceiver) {
  return receiver.formats.includes(data.format) && (!data.hasMotion || receiver.formats.includes('vrma'));
}

// A label helps tell sources apart. Only the Runtime's opaque selector can be used to open one.
export function receiverName(data: NimiDisplaySelection, receiver: DisplayReceiver) {
  const duplicates = data.receivers.filter(other => other.receiverRef !== receiver.receiverRef
    && other.displayName === receiver.displayName && other.source === receiver.source);
  if (!duplicates.length) return receiver.displayName;
  const detail = duplicates.some(other => other.appId === receiver.appId)
    ? receiver.receiverRef.slice(-8) : receiver.appId;
  return `${receiver.displayName} · ${detail}`;
}
