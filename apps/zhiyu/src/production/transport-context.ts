import { createContext, useContext } from 'react';

export const ZhiyuTransportConnectedContext = createContext(true);

export function useZhiyuTransportConnected() {
  return useContext(ZhiyuTransportConnectedContext);
}
