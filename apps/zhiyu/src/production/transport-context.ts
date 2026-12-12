import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { createContext, useContext } from 'react';

export const ZhiyuTransportConnectedContext = createContext(true);
export const ZhiyuRuntimeClientContext = createContext<NimiAppRuntimeClient | null>(null);

export function useZhiyuTransportConnected() {
  return useContext(ZhiyuTransportConnectedContext);
}

export function useZhiyuRuntimeClient() {
  return useContext(ZhiyuRuntimeClientContext);
}
