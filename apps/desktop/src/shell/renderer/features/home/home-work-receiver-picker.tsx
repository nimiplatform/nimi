import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import { Button, InlineAlert, SelectField } from '@nimiplatform/kit/ui';
import type { PcWorkHandoffReceiver } from '@nimiplatform/sdk/runtime/wire-types';
import { useTranslation } from 'react-i18next';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import { resolvePcWorkReceiverEntry } from './use-home-session-overview.js';

// SelectField reserves the empty string for its placeholder.
const NO_RECEIVER = '__no_receiver__';
const UNAVAILABLE_RECEIVER = '__unavailable_receiver__';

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

export function HomeWorkReceiverPicker({ accountKey, entries, onOpen }: {
  accountKey: string;
  entries: readonly DesktopAppsEntry[];
  onOpen(receiver: PcWorkHandoffReceiver): void;
}) {
  const fieldId = useId();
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
  if (query.isError) {
    return (
      <InlineAlert tone="danger" action={
        <Button size="sm" tone="ghost" disabled={query.isFetching} onClick={() => void query.refetch()}>
          {t('Common.retry')}
        </Button>
      }>
        {t('runtimeConfig.overview.workReceiverError')}
      </InlineAlert>
    );
  }
  const candidates = query.data?.candidates ?? [];
  const workbench = candidates.find(item => item.includedWithHome);
  const labels = receiverLabels(candidates, entries, t('Apps.sourceBadge.verified'), t('Apps.sourceBadge.userImported'));
  const emptyLabel = query.isPending ? t('Common.loading')
    : !candidates.length ? t('runtimeConfig.overview.workReceiverNotInstalled')
    : query.data.selected ? t('runtimeConfig.overview.workReceiverClear')
    : t('runtimeConfig.overview.workReceiverNone');
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs">
      {workbench && <Button size="sm" tone="secondary" onClick={() => onOpen(workbench)}>
        {t('runtimeConfig.overview.openWorkbench')}
      </Button>}
      {(!workbench || candidates.length > 1 || !query.data?.selected) && <>
      <label htmlFor={fieldId}>{t('runtimeConfig.overview.workReceiver')}</label>
      <SelectField
        id={fieldId}
        className="w-auto min-w-0 max-w-60"
        contentClassName="max-w-[min(28rem,90vw)] [overflow-wrap:anywhere]"
        disabled={!candidates.length || choose.isPending}
        value={query.data?.selected?.activitySourceRef ?? NO_RECEIVER}
        options={[
          ...(workbench && query.data?.selected ? [] : [{ value: NO_RECEIVER, label: emptyLabel }]),
          ...candidates.map((item, index) => ({ value: item.activitySourceRef, label: item.includedWithHome
            ? t('runtimeConfig.overview.includedWorkbench') : labels[index] })),
        ]}
        onValueChange={(sourceRef) => {
          if (sourceRef === NO_RECEIVER) {
            choose.mutate(new Uint8Array());
            return;
          }
          const receiver = candidates.find((item) => item.activitySourceRef === sourceRef);
          if (receiver) choose.mutate(receiver.includedWithHome ? new Uint8Array() : receiver.launchSelector);
        }}
      />
      </>}
      {choose.isError && <span role="alert">{t('runtimeConfig.overview.workReceiverError')}</span>}
    </div>
  );
}

export function PartnerChatReceiverPicker({ accountKey, entries }: { accountKey: string; entries: readonly DesktopAppsEntry[] }) {
  const fieldId = useId();
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const client = useQueryClient();
  const queryKey = ['home-partner-chat-receiver', accountKey, receiverInventoryKey(entries)] as const;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => sdk.accountProduct().sessions.getPartnerChatReceiver({}, { signal }),
    retry: false,
  });
  const choose = useMutation({
    mutationFn: (sourceRef: string) => sdk.accountProduct().sessions.setPartnerChatReceiver({ sourceRef }),
    onSuccess: ({ selected }) => {
      client.setQueryData<typeof query.data>(queryKey, data => data && { ...data, selected, selectionUnavailable: false });
    },
  });
  const candidates = query.data?.candidates ?? [];
  const unavailable = query.data?.selectionUnavailable;
  const empty = query.isPending ? t('Common.loading')
    : query.isError ? t('Chat.receiverError')
    : candidates.length || unavailable ? t('Chat.receiverNone') : t('Chat.receiverNotInstalled');
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs">
      <label htmlFor={fieldId}>{t('Chat.defaultReceiver')}</label>
      <SelectField
        id={fieldId}
        className="w-auto min-w-0 max-w-60"
        disabled={choose.isPending || (!unavailable && candidates.length === 0)}
        value={unavailable ? UNAVAILABLE_RECEIVER : query.data?.selected?.sourceRef ?? NO_RECEIVER}
        options={[
          ...(unavailable ? [{ value: UNAVAILABLE_RECEIVER, label: t('Chat.receiverSelectionUnavailable'), disabled: true }] : []),
          { value: NO_RECEIVER, label: empty },
          ...candidates.map(item => ({
            value: item.sourceRef,
            label: candidates.some(other => other !== item && item.displayName === other.displayName)
              ? [item.displayName, item.appId, t(item.sourceClass === 'local_development'
                ? 'Apps.sourceBadge.localDevelopment'
                : item.sourceClass === 'verified' ? 'Apps.sourceBadge.verified' : 'Apps.sourceBadge.userImported')].join(' · ')
              : item.displayName,
          })),
        ]}
        onValueChange={value => choose.mutate(value === NO_RECEIVER ? '' : value)}
      />
      {choose.isError && <span role="alert">{t('Chat.receiverError')}</span>}
      {query.isError && <Button size="sm" onClick={() => { void query.refetch(); }}>{t('Common.retry')}</Button>}
    </div>
  );
}
