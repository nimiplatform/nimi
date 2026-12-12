import { useTranslation } from 'react-i18next';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import { ChatPartnerAvatarCard } from '../chat/chat-partner-avatar-card.js';
import type { PartnerDirectoryItem } from './partner-directory-model.js';
import { PartnerArtwork, usePartnerMediaVisibility, usePartnerSource } from './partner-media.js';

export function PartnerDirectoryRow({ partner, accountId, scopeKey, enabled, selected, onSelect }: {
  partner: PartnerDirectoryItem;
  accountId: string;
  scopeKey: string;
  enabled: boolean;
  selected: boolean;
  onSelect(): void;
}) {
  const { t } = useTranslation();
  const { element, visible } = usePartnerMediaVisibility<HTMLButtonElement>(enabled);
  const source = usePartnerSource(partner, accountId, scopeKey, visible);
  const name = partner.displayName || t('runtimeConfig.partners.unnamed');
  const active = partner.lifecycle === AgentLifecycleStatus.ACTIVE;
  const statusText = !active
    ? t(`runtimeConfig.partners.lifecycle.${partner.lifecycle}`, { defaultValue: t('runtimeConfig.partners.lifecycle.0') })
    : undefined;
  const label = active
    ? `${t('Chat.hoverCardOpenChat')}: ${name}`
    : `${t('Chat.partnerCard.open', { name })}${statusText ? ` · ${statusText}` : ''}`;

  const button = (
    <button
      type="button"
      ref={element}
      data-testid="partner-row"
      data-sidebar-result
      data-view-key={partner.localAgentRef}
      data-active={selected ? 'true' : undefined}
      aria-label={label}
      aria-current={selected ? 'page' : undefined}
      onClick={active ? undefined : onSelect}
      className="desktop-sidebar__row contacts-conversation-row flex min-h-[52px] w-full min-w-0 items-center gap-2.5 rounded-[var(--nimi-radius-sm)] px-2.5 py-2 text-left transition-colors"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--nimi-surface-panel)] text-xs font-semibold text-[var(--nimi-text-secondary)]">
        <PartnerArtwork source={source.data} avatarUrl={source.avatarUrl} name={name} variant="avatar" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-[var(--nimi-text-primary)]">{name}</span>
        {statusText ? (
          <span className="mt-0.5 block truncate text-xs text-[var(--nimi-text-muted)]">{statusText}</span>
        ) : null}
      </span>
    </button>
  );
  return active ? (
    <ChatPartnerAvatarCard partner={partner} name={name} avatarUrl={source.avatarUrl} placement="rail" onSelect={onSelect}>
      {button}
    </ChatPartnerAvatarCard>
  ) : button;
}
