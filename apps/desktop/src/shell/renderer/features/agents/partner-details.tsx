import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ActionMenu, Avatar, Button, IconButton, InlineAlert, LoadingSkeleton, Popover, PopoverContent, PopoverTrigger, type NimiMenuItem } from '@nimiplatform/kit/ui';
import { AgentCenter, type AgentCenterI18n } from '@nimiplatform/kit/features/agent-center';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import { ArrowLeft, MessageCircle, MoreHorizontal, Settings, List, Sparkles, Trash2, UserRound } from 'lucide-react';
import { useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { useDesktopAgentCenterSession } from './agent-center-session.js';
import { SourceDetailSkeleton } from '../source-detail/source-detail-skeleton.js';
import { CharacterSourceDetailPage } from '../source-detail/source-detail-world-character-view.js';
import { useRuntimeSetupTaskStore } from '../runtime-config/runtime-setup-task-store.js';
import { openRuntimeSetupTaskFromEntry } from '../runtime-config/runtime-setup-task-open.js';
import { capturedPartnerDisplay } from './captured-partner.js';
import { partnerRecordQuery } from './partner-directory-model.js';
import { usePartnerChat } from './use-partner-chat.js';
import { PartnerStatus } from './partner-status.js';
import { PartnerActivity } from './partner-activity.js';
import { PartnerDisplay } from './partner-display.js';
import { PartnerLifeSpacePresence } from './partner-life-space-presence.js';
import { PartnerRemovalDialog } from './partner-removal-dialog.js';

const P = 'runtimeConfig.partners';

// @nimi-authority: rule.nimi.desktop.product-surfaces.partners
export function PartnerDetails({ localAgentRef, accountId, scopeKey }: { localAgentRef: string; accountId: string; scopeKey: string }) {
  const { t, i18n } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const navigation = useHomeNavigation();
  const destination = useHomeDestination();
  const selected = useQuery(partnerRecordQuery(bindings.sdk, accountId, scopeKey, localAgentRef));
  const partner = selected.data;
  const active = !selected.isError && partner?.lifecycle === AgentLifecycleStatus.ACTIVE;
  const reference = useQuery({ queryKey: ['home-partner-reference', accountId, scopeKey, localAgentRef],
    queryFn: () => bindings.sdk.resolveDesktopAgentReference({ localAgentRef }), enabled: active, staleTime: 0, gcTime: 0, networkMode: 'always' });
  const settings = destination.partner?.settingsSection;
  const showActivity = Boolean(destination.partner?.activity);
  const session = useDesktopAgentCenterSession({ agentHandle: active && !reference.isError ? reference.data?.reference?.agentHandle : null });
  const [actionError, setActionError] = useState<string | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [removalOpen, setRemovalOpen] = useState(false);
  const chat = usePartnerChat(accountId);
  const chatError = chat.failed === 'partner-chat' ? t('Chat.receiverUnavailable') : chat.failed ? t(`${P}.actionFailed`) : null;
  const setupStore = useRuntimeSetupTaskStore();
  const copy = useMemo<AgentCenterI18n>(() => ({ language: i18n.resolvedLanguage || i18n.language,
    exists: key => key === 'AgentCenter.chrome.title' || i18n.exists(key),
    t: (key, values) => key === 'AgentCenter.chrome.title' ? t(`${P}.settings`) : t(key, values) as string,
  }), [i18n, t]);
  const openSetup = (capabilityContract: string, creation = false) => {
    void openRuntimeSetupTaskFromEntry(setupStore, {
      navigation, capabilityContract, loadSource: async origin => ({ kind: creation ? 'app' : 'local-agent',
        ...(creation ? { ownerAppId: bindings.sdk.appId() } : {}), accountId,
        returnFocus: 'home:' + encodeURIComponent(JSON.stringify(origin)) }),
      openTask: taskId => bindings.app.commands.runtimeConfigNavigation.openSetupTask(taskId),
    }).catch(() => setActionError(t(`${P}.actionFailed`)));
  };
  if (selected.isPending) {
    return settings || showActivity ? <LoadingSkeleton lines={4} /> : <SourceDetailSkeleton variant="partner" />;
  }
  if (selected.isError || !partner) return <InlineAlert tone="warning" action={<Button size="sm" onClick={() => { void selected.refetch(); }}>{t('Common.retry')}</Button>}>{t(`${P}.unavailable`)}</InlineAlert>;
  const moreMenuItems: NimiMenuItem[] = [
    {
      id: 'manage',
      label: t(settings ? `${P}.profile` : `${P}.manage`),
      icon: settings ? <ArrowLeft size={15} /> : <Settings size={15} />,
      disabled: !settings && (!active || reference.isPending || reference.isError),
      onSelect: () => {
        void navigation.push({ ...destination, partner: { localAgentRef, ...(settings ? {} : { settingsSection: 'overview' }) } });
      },
    },
    ...(session && active ? [{
      id: 'avatar',
      label: t(`${P}.avatar.configure`),
      icon: <UserRound size={15} />,
      onSelect: () => { void navigation.push({ ...destination, partner: { localAgentRef, settingsSection: 'appearance' } }); },
    }] : []),
    {
      id: 'activity',
      label: t(showActivity ? `${P}.profile` : `${P}.activity.title`),
      icon: <List size={15} />,
      onSelect: () => {
        void navigation.push({ ...destination, partner: { localAgentRef, ...(showActivity ? {} : { activity: {} }) } });
      },
    },
    {
      id: 'partner-chat',
      label: t('Chat.contactsOpenPartnerChat'),
      icon: <Sparkles size={15} />,
      disabled: !active || Boolean(chat.openingRef),
      onSelect: () => { void chat.openChat(partner, 'partner-chat'); },
    },
    {
      id: 'remove-partner',
      label: t(`${P}.remove.action`),
      icon: <Trash2 size={15} />,
      tone: 'danger',
      onSelect: () => setRemovalOpen(true),
    },
  ];
  const actions = <div className="flex flex-wrap items-center justify-end gap-2 max-[760px]:justify-start">
          <Button tone="primary" className="px-4" disabled={!active || Boolean(chat.openingRef) || reference.isError} onClick={() => { void chat.openChat(partner); }}><MessageCircle size={16} />{t('Chat.contactsOpenConversation')}</Button>
          <Popover open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
            <PopoverTrigger asChild>
              <IconButton
                tone="secondary"
                aria-label={t('SourceDetail.worldCharacter.morePartnerActions', { defaultValue: 'More partner actions' })}
                icon={<MoreHorizontal size={16} />}
              />
            </PopoverTrigger>
            <PopoverContent align="end" className="p-1.5">
              <ActionMenu
                ariaLabel={t('SourceDetail.worldCharacter.morePartnerActions', { defaultValue: 'More partner actions' })}
                items={moreMenuItems}
                onRequestClose={() => setMoreMenuOpen(false)}
              />
            </PopoverContent>
          </Popover>
        </div>;
  const renderStatusContent = (layout: 'grid' | 'stack') => (
    <div className="space-y-3">
      {layout === 'stack' ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--nimi-text-muted)]">
          <span>{partner.createdAt ? t(`${P}.created`, { time: new Date(partner.createdAt).toLocaleDateString() }) : t(`${P}.creationUnknown`)}</span>
          <span className="font-medium text-[var(--nimi-text-secondary)]">{t(`${P}.lifecycle.${partner.lifecycle}`, { defaultValue: t(`${P}.lifecycle.0`) })}</span>
        </div>
      ) : null}
      {session ? <PartnerStatus session={session} layout={layout} onManage={section => { void navigation.push({ ...destination, partner: { localAgentRef, settingsSection: section } }); }} /> : null}
      {session && active ? <PartnerLifeSpacePresence session={session} agentHandle={!reference.isError ? reference.data?.reference?.agentHandle : null} accountId={accountId} scopeKey={scopeKey} /> : null}
      {reference.isError || actionError || chatError ? <InlineAlert tone="warning">{actionError || chatError || t(`${P}.managerUnavailable`)}</InlineAlert> : null}
    </div>
  );
  const profile = capturedPartnerDisplay(partner)?.detail;
  const avatar = profile?.avatarUrl ?? reference.data?.reference?.avatarUrl;
  const showFallbackCard = settings || showActivity || !profile;
  return <div className="space-y-5" data-testid="partner-details">
    {removalOpen ? <PartnerRemovalDialog
      accountId={accountId}
      scopeKey={scopeKey}
      localAgentRef={localAgentRef}
      name={partner.displayName || t(`${P}.unnamed`)}
      onClose={() => setRemovalOpen(false)}
    /> : null}
    {!settings && !showActivity && profile ? <CharacterSourceDetailPage source={profile}
      onOpenWorld={() => { void navigation.push({ id: 'world-detail', worldId: profile.worldId }); }}
      onPrimaryAction={() => { void chat.openChat(partner); }}
      partner={{ displayName: partner.displayName, avatarUrl: avatar, actions, status: renderStatusContent('stack'),
        worldUnavailable: true,
        sourceNotice: <p className="text-xs text-[var(--nimi-text-secondary)]">{profile.worldName}</p>,
      }} /> : showFallbackCard ? <header data-testid="partner-fallback-header" className="desktop-recessed-well p-5">
      {settings || showActivity ? (
        <div className="mb-3">
          <Button
            tone="ghost"
            size="sm"
            leadingIcon={<ArrowLeft size={15} />}
            onClick={() => { void navigation.replace({ ...destination, partner: { localAgentRef } }); }}
          >
            {t(`${P}.profile`)}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4"><Avatar alt={partner.displayName} size="lg" src={avatar || undefined} fallback={partner.displayName.slice(0, 1)} />
          <div><h2 className="desktop-module-title">{partner.displayName || t(`${P}.unnamed`)}</h2>
            <p className="mt-1 text-xs text-[var(--nimi-text-secondary)]">
              {partner.createdAt ? t(`${P}.created`, { time: new Date(partner.createdAt).toLocaleString() }) : t(`${P}.creationUnknown`)}
              {active ? ` · ${t(`${P}.lifecycle.${partner.lifecycle}`, { defaultValue: t(`${P}.lifecycle.0`) })}` : null}
            </p></div></div>
        {actions}
      </div>
      {!active ? <p className="mt-4 text-sm text-[var(--nimi-text-secondary)]">{t(`${P}.lifecycle.${partner.lifecycle}`, { defaultValue: t(`${P}.lifecycle.0`) })}</p> : null}
      {settings && (reference.isError || actionError || chatError) ? <InlineAlert tone="warning" className="mt-4">{actionError || chatError || t(`${P}.managerUnavailable`)}</InlineAlert> : null}
      {profile?.worldName ? <p className="mt-2 text-sm text-[var(--nimi-text-secondary)]">{profile.worldName}</p> : null}
    </header> : null}
    {!settings && !showActivity && !profile ? <div className="space-y-4">{renderStatusContent('grid')}
      <InlineAlert tone="warning">{t(`${P}.sourceUnavailable`)}</InlineAlert>
    </div> : null}
    {showActivity ? !active || reference.isError || (!reference.isPending && !reference.data?.reference?.agentHandle)
      ? <InlineAlert tone="warning">{t(`${P}.activity.unavailable`)}</InlineAlert>
      : reference.isPending ? <LoadingSkeleton lines={4} />
        : <PartnerActivity key={reference.data!.reference!.agentHandle} agentHandle={reference.data!.reference!.agentHandle} /> : null}
    {settings && session ? <>{settings === 'ai-config' ? <p className="text-sm text-[var(--nimi-text-secondary)]">{t(`${P}.sharedAI`)}</p> : null}
      <AgentCenter session={session} activeSection={settings} chrome="embedded" identity={{ displayName: partner.displayName, avatarUrl: avatar ?? undefined }} i18n={copy}
        desktopDisplay={reference.data?.reference?.agentHandle && !reference.isError
          ? <PartnerDisplay key={reference.data.reference.agentHandle} session={session}
              handle={reference.data.reference.agentHandle} name={partner.displayName} /> : null}
        onSectionChange={settingsSection => { void navigation.replace({ ...destination, partner: { localAgentRef, settingsSection } }); }}
        placementActions={{ close: () => { void navigation.replace({ ...destination, partner: { localAgentRef } }); },
          openRuntimeSettings: () => bindings.app.commands.runtimeConfigNavigation.openPage('aiSettings'),
          openMachineLoadout: capability => openSetup(capability), openReferenceVoiceSetup: scope => openSetup(scope === 'creation' ? 'voice.create' : 'audio.synthesize', scope === 'creation') }} />
      </> : settings && active && reference.isPending ? <LoadingSkeleton lines={3} /> : null}
  </div>;
}
