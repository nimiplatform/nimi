import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type NimiAIConfigDeleteSlotInput,
  type NimiAIConfigOverwriteInput,
  type NimiAIConfigQuery,
} from '@nimiplatform/sdk/ai';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';

export const DESKTOP_NIMI_APP_ID = 'nimi.desktop';

export function desktopNimiAppAIConfigQueryKey(appId: string, query?: NimiAIConfigQuery) {
  const exactAppId = appId.trim();
  if (!exactAppId || exactAppId !== appId) {
    throw new Error('Nimi App AIConfig requires one exact appId.');
  }
  const base = ['app-ai-config', exactAppId] as const;
  return query ? [...base, 'slots', query.slotId ?? '', query.includeRecords ? 'records' : 'single'] as const : base;
}

/** Runtime-owned App AIConfig read-through; React Query is not persistence. */
export function useDesktopNimiAppAIConfig(appId: string, query?: NimiAIConfigQuery) {
  const sdk = useDesktopRendererSdk();
  return useQuery({
    queryKey: desktopNimiAppAIConfigQueryKey(appId, query),
    queryFn: () => (appId === sdk.appId() ? sdk.appProduct().aiConfig : sdk.accountProduct().appAIConfig(appId)).get(query),
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
}

/** Whole-object mutation through the Desktop first-party semantic client. */
export function useOverwriteDesktopNimiAppAIConfig(appId: string) {
  const sdk = useDesktopRendererSdk();
  const queryClient = useQueryClient();
  const queryKey = desktopNimiAppAIConfigQueryKey(appId);
  return useMutation({
    mutationFn: (input: NimiAIConfigOverwriteInput) => (
      (appId === sdk.appId() ? sdk.appProduct().aiConfig : sdk.accountProduct().appAIConfig(appId))
        .overwrite(input)
    ),
    onSuccess(result) {
      if (!result.record || result.record.slotId === 'main') queryClient.setQueryData(queryKey, {
        config: result.config,
        revision: result.revision,
        effectiveSelections: [],
      });
      // Mutation results acknowledge committed/current config but do not own
      // effective state. Refresh it for both commit and typed CAS conflict.
      void queryClient.invalidateQueries({ queryKey });
    },
  });
}

/** Named slot deletion through the Desktop first-party semantic client. */
export function useDeleteDesktopNimiAppAIConfigSlot(appId: string) {
  const sdk = useDesktopRendererSdk();
  const queryClient = useQueryClient();
  const queryKey = desktopNimiAppAIConfigQueryKey(appId);
  return useMutation({
    mutationFn: (input: NimiAIConfigDeleteSlotInput) => (
      (appId === sdk.appId() ? sdk.appProduct().aiConfig : sdk.accountProduct().appAIConfig(appId))
        .deleteSlot(input)
    ),
    onSuccess() {
      void queryClient.invalidateQueries({ queryKey });
    },
  });
}
