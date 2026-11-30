import { useDesktopI18nResource } from '../../i18n/i18n-context';

import {
  ActionMenu,
  Button,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  type NimiMenuItem,
} from '@nimiplatform/kit/ui';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import {
  AlertIcon,
  DotsIcon,
  MessageIcon,
  TrashIcon,
  UserPlusIcon,
} from './profile-detail-view-parts.js';

export function ProfileDetailLoadingState({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="mx-auto w-full max-w-[var(--nimi-home-content-max-w)] space-y-6">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
        <div className="h-20 w-20 shrink-0 animate-pulse motion-reduce:animate-none rounded-full bg-[var(--nimi-surface-active)]" />
        <div className="min-w-0 flex-1 space-y-3">
          <div className="h-7 w-48 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-active)]" />
          <div className="h-4 w-28 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-active)]" />
          <div className="flex flex-wrap gap-2 pt-1">
            <div className="h-9 w-28 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-action)] bg-[var(--nimi-surface-active)]" />
            <div className="h-9 w-24 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-action)] bg-[var(--nimi-surface-active)]" />
          </div>
          <div className="space-y-2 pt-1">
            <div className="h-4 w-full max-w-[460px] animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-active)]" />
            <div className="h-4 w-3/4 max-w-[360px] animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-active)]" />
          </div>
          <div className="flex flex-wrap gap-4 pt-1">
            <div className="h-4 w-32 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-active)]" />
            <div className="h-4 w-24 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-active)]" />
          </div>
        </div>
      </div>

      <DesktopRecessedWell padding="lg" className="space-y-4">
        <div className="space-y-2">
          <div className="h-5 w-36 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-active)]" />
          <div className="h-4 w-64 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-active)]" />
        </div>
        <ProfileDetailTabFallback />
      </DesktopRecessedWell>
    </div>
  );
}

export function ProfileDetailErrorState(input: {
  backLabel: string;
  label: string;
  onClose: () => void;
  retryLabel?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-1 items-center justify-center py-8">
      <DesktopRecessedWell
        padding="lg"
        className="w-full max-w-md border-[color-mix(in_srgb,var(--nimi-status-danger)_28%,transparent)] text-center"
      >
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--nimi-status-danger)_12%,var(--nimi-surface-card))] text-[var(--nimi-status-danger)]">
          <AlertIcon className="h-5 w-5" />
        </div>
        <p className="mt-3 text-sm font-medium text-[var(--nimi-status-danger)]">{input.label}</p>
        <div className="mt-4 flex justify-center gap-2">
          {input.onRetry ? (
            <Button tone="primary" size="sm" onClick={input.onRetry}>
              {input.retryLabel}
            </Button>
          ) : null}
          <Button tone="secondary" size="sm" onClick={input.onClose}>
            {input.backLabel}
          </Button>
        </div>
      </DesktopRecessedWell>
    </div>
  );
}

export function ProfileDetailTabFallback() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3">
      <div className="h-32 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)]" />
      <div className="h-32 animate-pulse motion-reduce:animate-none rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)]" />
    </div>
  );
}

export function ProfileDetailActionButtons(input: {
  onMessage: () => void;
  onAddFriend?: () => void;
  showAddFriendButton?: boolean;
  addFriendLabel?: string;
  canAddFriend?: boolean;
  addFriendHint?: string | null;
  showMessageButton: boolean;
  showMoreButton?: boolean;
  showMenu?: boolean;
  onShowMenuChange?: (open: boolean) => void;
  onBlock?: () => void;
  onUnblock?: () => void;
  onRemove?: () => void;
  onReport?: () => void;
}) {
  const i18n = useDesktopI18nResource().instance;
  const addFriendLabel = input.addFriendLabel || i18n.t('ProfileView.addFriend', { defaultValue: 'Add Friend' });
  const moreLabel = i18n.t('Common.moreOptions', { defaultValue: 'More options' });
  const menuItems: NimiMenuItem[] = [
    ...(input.onReport ? [{ id: 'report', label: i18n.t('Relationship.report.action'), icon: <AlertIcon className="h-4 w-4" />, tone: 'danger' as const, onSelect: input.onReport }] : []),
    ...(input.onBlock ? [{
      id: 'block',
      label: i18n.t('Common.block', { defaultValue: 'Block' }),
      icon: <AlertIcon className="h-4 w-4" />,
      tone: 'danger' as const,
      onSelect: input.onBlock,
    }] : []),
    ...(input.onUnblock ? [{
      id: 'unblock',
      label: i18n.t('Profile.unblock', { defaultValue: 'Unblock' }),
      icon: <AlertIcon className="h-4 w-4" />,
      onSelect: input.onUnblock,
    }] : []),
    ...(input.onRemove ? [{
      id: 'remove',
      label: i18n.t('Profile.removeFriend', { defaultValue: 'Remove Friend' }),
      icon: <TrashIcon className="h-4 w-4" />,
      tone: 'danger' as const,
      onSelect: input.onRemove,
    }] : []),
  ];
  return (
    <>
      {input.showMessageButton ? (
        <Button leadingIcon={<MessageIcon className="h-4 w-4" />} tone="primary" onClick={input.onMessage}>
          {i18n.t('Profile.message', { defaultValue: 'Message' })}
        </Button>
      ) : null}
      {input.showAddFriendButton && input.onAddFriend ? (
        <Tooltip
          content={input.canAddFriend === false && input.addFriendHint
            ? input.addFriendHint
            : addFriendLabel}
          placement="bottom"
          contentClassName={input.canAddFriend === false && input.addFriendHint ? 'whitespace-pre-wrap max-w-xs text-left' : undefined}
        >
          <Button
            leadingIcon={<UserPlusIcon className="h-4 w-4" />}
            tone="secondary"
            onClick={input.onAddFriend}
            disabled={input.canAddFriend === false}
          >{addFriendLabel}</Button>
        </Tooltip>
      ) : null}
      {input.showMoreButton ? (
        <Popover
          open={input.showMenu}
          onOpenChange={(open) => input.onShowMenuChange?.(open)}
        >
          <Tooltip content={moreLabel} placement="bottom">
            <PopoverTrigger asChild>
              <IconButton
                icon={<DotsIcon className="h-4 w-4" />}
                tone="secondary"
                aria-label={moreLabel}
              />
            </PopoverTrigger>
          </Tooltip>
          <PopoverContent align="end" sideOffset={6} className="p-1">
            <ActionMenu items={menuItems} ariaLabel={moreLabel} />
          </PopoverContent>
        </Popover>
      ) : null}
    </>
  );
}
