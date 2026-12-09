import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';

export function HomeWorkReceiverPicker({ accountKey, inventoryKey }: { accountKey: string; inventoryKey: string }) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const client = useQueryClient();
  const queryKey = ['home-pc-work-receiver', accountKey, inventoryKey] as const;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => sdk.accountProduct().sessions.getPcWorkHandoffReceiver({}, { signal }),
    retry: false,
  });
  const choose = useMutation({
    mutationFn: (launchSelector: Uint8Array) => sdk.accountProduct().sessions.setPcWorkHandoffReceiver({ launchSelector }),
    onSuccess: (result) => {
      client.setQueryData<typeof query.data>(queryKey, (data) => data && { ...data, selected: result.selected });
    },
  });
  const options = query.data?.candidates ?? [];
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <label className="inline-flex items-center gap-2">
        {t('runtimeConfig.overview.workReceiver')}
        <select
          className="rounded-md border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-2 py-1"
          disabled={!options.length || choose.isPending}
          value={query.data?.selected?.activitySourceRef ?? ''}
          onChange={(e) => {
            const sourceRef = e.currentTarget.value;
            const receiver = options.find((item) => item.activitySourceRef === sourceRef);
            if (!sourceRef || receiver) choose.mutate(receiver?.launchSelector ?? new Uint8Array());
          }}
        >
          <option value="">{t(query.isError ? 'runtimeConfig.overview.workReceiverError' : query.isPending ? 'Common.loading' : options.length ? 'runtimeConfig.overview.workReceiverNone' : 'runtimeConfig.overview.workReceiverNotInstalled')}</option>
          {options.map((item) => <option key={item.activitySourceRef} value={item.activitySourceRef}>{item.displayName}</option>)}
        </select>
      </label>
      {query.isError && <button type="button" onClick={() => void query.refetch()}>{t('Common.retry')}</button>}
      {choose.isError && <span role="alert">{t('runtimeConfig.overview.workReceiverError')}</span>}
    </div>
  );
}
