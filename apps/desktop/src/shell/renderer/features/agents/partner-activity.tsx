import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PillTabs, SelectField } from '@nimiplatform/kit/ui';
import { useAgentActivityReferences } from '@nimiplatform/kit/features/chat/runtime';
import { AgentActivityReferences } from '@nimiplatform/kit/features/chat/ui';
import type { NimiLocalAppActivityClient } from '@nimiplatform/sdk/app';
import { useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';

const P = 'runtimeConfig.partners.activity';
const ALL_SOURCES_VALUE = '__all_sources__';

// @nimi-authority: rule.nimi.desktop.product-surfaces.partner-activity-and-use
export function PartnerActivity({ agentHandle }: { agentHandle: string }) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const navigation = useHomeNavigation();
  const destination = useHomeDestination();
  const filter = destination.partner?.activity ?? {};
  const activity = useMemo(() => ({ list: (input: Parameters<NimiLocalAppActivityClient['list']>[0]) => sdk.appProduct().activity.list(input),
    subscribe: (input: { afterChangeSeq: string }) => sdk.appProduct().activity.subscribe(input),
    open: (input: { activityId: string }) => sdk.appProduct().activity.open(input) }), [sdk]);
  const listReferences = useCallback(() => sdk.appProduct().agents.listReferences(), [sdk]);
  const state = useAgentActivityReferences({ agentHandle, activity, listReferences, ...filter });
  // Choices are names from this partner's loaded published records, not a usage registry.
  const [sources, setSources] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    setSources(previous => {
      const next = new Map(previous);
      for (const record of state.records) next.set(record.source.sourceRef, record.source.displayName || record.source.appId || t(`${P}.sourceUnavailable`));
      return next.size === previous.size && [...next].every(([key, label]) => previous.get(key) === label) ? previous : next;
    });
  }, [state.records, t]);
  const sourceOptions = useMemo(() => [
    { value: ALL_SOURCES_VALUE, label: t(`${P}.allSources`) },
    ...(filter.sourceRef && !sources.has(filter.sourceRef)
      ? [{ value: filter.sourceRef, label: t(`${P}.selectedSource`) }]
      : []),
    ...[...sources].map(([ref, label]) => ({ value: ref, label })),
  ], [filter.sourceRef, sources, t]);
  const change = (next: typeof filter) => {
    if (destination.partner) void navigation.replace({ ...destination, partner: { localAgentRef: destination.partner.localAgentRef, activity: next } });
  };
  return <div data-testid="partner-activity" className="space-y-4">
    <p className="text-sm text-[var(--nimi-text-secondary)]">{t(`${P}.description`)}</p>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <PillTabs ariaLabel={t(`${P}.filter`)} size="sm" value={filter.pendingOnly ? 'pending' : 'all'}
        items={[{ value: 'all', label: t(`${P}.all`) }, { value: 'pending', label: t(`${P}.pending`) }]}
        onValueChange={value => change({ ...filter, pendingOnly: value === 'pending' })} />
      <SelectField
        aria-label={t(`${P}.source`)}
        className="min-w-[160px] max-w-full"
        value={filter.sourceRef ?? ALL_SOURCES_VALUE}
        options={sourceOptions}
        onValueChange={value => change({ ...filter, sourceRef: value === ALL_SOURCES_VALUE ? undefined : value })}
      />
    </div>
    <AgentActivityReferences {...state} presentation="panel" copy={{ title: t(`${P}.title`), loading: t(`${P}.loading`), unavailable: t(`${P}.unavailable`),
      incomplete: t(`${P}.incomplete`), empty: t(filter.pendingOnly ? `${P}.pendingEmpty` : `${P}.empty`),
      open: t(`${P}.open`), opening: t(`${P}.opening`), openFailed: t(`${P}.openFailed`), retry: t('Common.retry'),
      more: t(`${P}.loadMore`), loadMore: t(`${P}.loadMore`), moreFailed: t(`${P}.moreFailed`), sourceUnavailable: t(`${P}.sourceUnavailable`),
      todoStates: { open: t(`${P}.pending`), completed: t(`${P}.completed`), cancelled: t(`${P}.cancelled`) } }} />
  </div>;
}
