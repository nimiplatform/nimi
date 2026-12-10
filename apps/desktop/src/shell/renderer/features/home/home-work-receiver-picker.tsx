import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { hasElectronInvoke, listenShell } from '@nimiplatform/kit/shell/renderer/bridge';
import type { PcWorkHandoffReceiver } from '@nimiplatform/sdk/runtime/wire-types';
import { useTranslation } from 'react-i18next';
import { LOCAL_DEVELOPMENT_REGISTRATIONS_CHANGED_EVENT } from '../../../shared/local-development-events.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import { resolvePcWorkReceiverEntry } from './use-home-session-overview.js';

export function receiverInventoryKey(entries: readonly DesktopAppsEntry[]): string {
  return JSON.stringify(entries.filter(entry => entry.localDevelopment || entry.committedRelease).map(entry =>
    [entry.identity.entryKey, entry.committedRelease?.releaseRef, entry.localDevelopment?.receiverSelectorDigest]));
}

export function receiverLabels(receivers: readonly PcWorkHandoffReceiver[], entries: readonly DesktopAppsEntry[], verified: string, imported: string) {
  const labels = receivers.map(item => {
    if (!receivers.some(other => other !== item && other.displayName === item.displayName)) return item.displayName;
    const entry = resolvePcWorkReceiverEntry(entries, item);
    const source = entry?.localDevelopment?.canonicalProjectRoot
      ?? (entry?.committedRelease ? (entry.identity.sourceClass === 'verified' ? verified : imported) : item.appId);
    return item.displayName + ' · ' + source;
  });
  return labels.map((label, index) => labels.indexOf(label) === labels.lastIndexOf(label)
    ? label : label + ' · ' + receivers[index]!.activitySourceRef);
}

export function HomeWorkReceiverPicker({ accountKey, entries }: { accountKey: string; entries: readonly DesktopAppsEntry[] }) {
  const inventoryKey = receiverInventoryKey(entries);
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
  useEffect(() => {
    if (!hasElectronInvoke()) return;
    const subscription = listenShell(LOCAL_DEVELOPMENT_REGISTRATIONS_CHANGED_EVENT, () => {
      void client.invalidateQueries({ queryKey: ['desktop', 'apps-overview'] });
    });
    return () => { void subscription.then(stop => stop()); };
  }, [client]);
  const options = query.data?.candidates ?? [];
  const labels = receiverLabels(options, entries, t('Apps.sourceBadge.verified'), t('Apps.sourceBadge.userImported'));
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
          {options.map((item, index) => (
            <option key={item.activitySourceRef} value={item.activitySourceRef}>{labels[index]}</option>
          ))}
        </select>
      </label>
      {query.isError && <button type="button" onClick={() => void query.refetch()}>{t('Common.retry')}</button>}
      {choose.isError && <span role="alert">{t('runtimeConfig.overview.workReceiverError')}</span>}
    </div>
  );
}
