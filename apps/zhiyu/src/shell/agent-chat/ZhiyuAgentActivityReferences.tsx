import { useCallback, useMemo } from 'react';
import { useAgentActivityReferences } from '@nimiplatform/kit/features/chat/runtime';
import { AgentActivityReferences } from '@nimiplatform/kit/features/chat/ui';
import type { NimiLocalAppActivityClient } from '@nimiplatform/sdk/app';
import { useZhiyuTransportConnected } from '../../production/transport-context.js';
import { getZhiyuLocalAppClient } from '../auth/runtime-platform';

function readLiveClient(transportConnected: boolean) {
  if (!transportConnected) return null;
  try {
    return getZhiyuLocalAppClient();
  } catch {
    return null;
  }
}

export function ZhiyuAgentActivityReferences({ agentHandle, navigationKey }: { readonly agentHandle: string | null | undefined; readonly navigationKey?: number }) {
  const transportConnected = useZhiyuTransportConnected();
  const liveClient = readLiveClient(transportConnected);
  const activity = useMemo<Pick<NimiLocalAppActivityClient, 'list' | 'subscribe' | 'open'>>(() => ({
    list: async input => {
      void liveClient;
      return getZhiyuLocalAppClient().activity.list(input);
    },
    subscribe: async input => {
      void liveClient;
      return getZhiyuLocalAppClient().activity.subscribe(input);
    },
    open: async input => {
      void liveClient;
      const current = getZhiyuLocalAppClient();
      if ('open' in current.activity) return current.activity.open(input);
      throw new Error('Opening a native App is unavailable in this browser.');
    },
  }), [liveClient]);
  const listReferences = useCallback(async () => {
    void liveClient;
    return getZhiyuLocalAppClient().agents.listReferences();
  }, [liveClient]);
  const state = useAgentActivityReferences({
    agentHandle: transportConnected && liveClient ? agentHandle : null,
    listReferences,
    activity,
  });
  return <AgentActivityReferences key={agentHandle ?? 'none'} {...state} navigationKey={navigationKey} copy={{
    title: '与这位伙伴相关的应用消息', loading: '正在读取应用消息…',
    unavailable: '应用消息暂时不可用。', incomplete: '当前显示已读取的部分消息。',
    sourceUnavailable: '来源暂不可用',
    open: '在来源应用中查看', opening: '正在打开…',
    openFailed: '来源应用或对象暂时无法打开，请稍后重试。', retry: '重试', more: '更多应用消息',
  }} />;
}
