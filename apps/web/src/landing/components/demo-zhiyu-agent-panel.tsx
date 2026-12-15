import { useEffect, useMemo } from 'react';
import { Globe2 } from 'lucide-react';
import {
  AgentCenter,
  createAgentCenterI18n,
  type AgentCenterSectionId,
  type AgentCenterSession,
  type AgentCenterTranslationKey,
} from '@nimiplatform/kit/features/agent-center';
import type { HeroDemoZhiyuPartner, HeroDemoZhiyuPreview } from '../content/landing-content.js';
import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useHeroDemoSession } from './hero-demo-context.js';
import {
  createDemoZhiyuAgentCenterSession,
  createDemoZhiyuAgentClient,
  type DemoZhiyuAgentCenterSession,
} from './demo-zhiyu-agent-center.js';

export type ZhiyuPanelSession = DemoZhiyuAgentCenterSession & { partnerId: string };

export function DemoAgentPanel({
  partner,
  content,
  avatarFallback,
  session,
  onSession,
  activeTab,
  onActiveTabChange,
  onClose,
  onOpenRuntimeSettings,
  onAvatarLaunch,
}: {
  partner: HeroDemoZhiyuPartner;
  content: HeroDemoZhiyuPreview;
  avatarFallback: string;
  session: AgentCenterSession | null;
  onSession: (current: ZhiyuPanelSession | null) => void;
  activeTab?: AgentCenterSectionId;
  onActiveTabChange: (tab: AgentCenterSectionId) => void;
  onClose: () => void;
  onOpenRuntimeSettings: () => void;
  onAvatarLaunch: () => void;
}) {
  const { copy } = content;
  const { previewLocale } = useAppPreviewLocale();
  const { agentClients } = useHeroDemoSession();
  const client = agentClients.get(partner.id, () => createDemoZhiyuAgentClient(partner, content));

  // Keep a selected partner's session alive when hiding the panel. The
  // composer also observes its committed appearance and Resource Pack.
  useEffect(() => {
    const created = createDemoZhiyuAgentCenterSession(client);
    onSession({ ...created, partnerId: partner.id });
    const unsubscribe = client.subscribeChanges(() => { void created.session.refresh(); });
    return () => {
      unsubscribe();
      created.session.dispose();
      onSession(null);
    };
  }, [client, partner.id, onSession]);
  const i18n = useMemo(() => {
    const overrides: Partial<Record<AgentCenterTranslationKey, string>> = {
      'AgentCenter.chrome.title': copy.panelTitle,
      'AgentCenter.chrome.eyebrow': copy.panelEyebrow,
      'AgentCenter.chrome.closeLabel': copy.panelCloseLabel,
      'AgentCenter.chrome.navLabel': copy.panelNavLabel,
      'AgentCenter.chrome.projectionLoadFailed': copy.panelLoadFailed,
    };
    return createAgentCenterI18n({
      language: previewLocale,
      t(key) {
        return overrides[key as AgentCenterTranslationKey] || key;
      },
    });
  }, [copy, previewLocale]);
  if (!activeTab || !session) return null;
  const worldLabel: string | null = null;
  return (
    <aside
      className="zhiyu-agent-center mr-3 my-6 flex h-[calc(100cqh-48px)] min-h-0 w-[min(460px,calc(100cqw-96px))] max-w-full shrink-0 flex-col gap-2 [grid-area:side]"
      data-zhiyu-region="agent-panel"
      data-zhiyu-agent-center-placement="kit"
      data-zhiyu-agent-panel-mode="agent"
      data-zhiyu-agent-center-side-sheet="desktop"
      data-zhiyu-agent-panel-tab={activeTab}
      aria-label={copy.panelAriaLabel}
    >
      {partner.hostMoodLabel || partner.hostActivityLabel || worldLabel ? (
        <div
          className="flex min-w-0 shrink-0 flex-wrap items-center gap-1.5 px-1"
          data-zhiyu-agent-center-host-context="true"
        >
          {partner.hostMoodLabel ? (
            <span
              className="rounded-full bg-violet-500/10 px-2 py-px text-[10px] font-semibold text-violet-700"
              data-zhiyu-agent-center-state-chip="mood"
            >
              {partner.hostMoodLabel}
            </span>
          ) : null}
          {partner.hostActivityLabel ? (
            <span
              className="rounded-full bg-sky-500/10 px-2 py-px text-[10px] font-semibold text-sky-700"
              data-zhiyu-agent-center-state-chip="activity"
            >
              {partner.hostActivityLabel}
            </span>
          ) : null}
          {worldLabel ? (
            <span
              className="inline-flex min-w-0 items-center gap-1 text-[10.5px] text-[var(--nimi-text-secondary)]"
              data-zhiyu-agent-center-world-name={worldLabel}
            >
              <Globe2 aria-hidden="true" size={12} />
              <span className="truncate">{worldLabel}</span>
            </span>
          ) : null}
        </div>
      ) : null}
      <AgentCenter
        activeSection={activeTab}
        chrome="standalone"
        i18n={i18n}
        identity={{
          displayName: partner.name,
          avatarUrl: partner.avatarUrl,
          avatarFallback,
        }}
        onSectionChange={onActiveTabChange}
        placementActions={{
          close: onClose,
          openRuntimeSettings: onOpenRuntimeSettings,
          launchAvatar: onAvatarLaunch,
        }}
        session={session}
        showResourcePack
      />
    </aside>
  );
}
