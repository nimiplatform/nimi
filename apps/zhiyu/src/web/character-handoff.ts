import { parseNimiAppCharacterSourceRef, type NimiAppCharacterSourceRef } from '@nimiplatform/sdk/app';

export function readZhiyuCharacterHandoff(hash: string): { ref: NimiAppCharacterSourceRef } | { invalid: true } | null {
  if (!hash) return null;
  if (hash.length > 8192) return { invalid: true };
  const params = new URLSearchParams(hash.slice(1));
  if (!params.has('sourceRef')) return null;
  if (params.size !== 1) return { invalid: true };
  try {
    const ref = parseNimiAppCharacterSourceRef(JSON.parse(params.get('sourceRef')!));
    return { ref };
  } catch {
    return { invalid: true };
  }
}

export function clearZhiyuCharacterHandoffHash() {
  if (typeof window === 'undefined' || !window.location?.hash) return;
  if (readZhiyuCharacterHandoff(window.location.hash) === null) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}
