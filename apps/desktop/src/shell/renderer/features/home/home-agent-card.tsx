import { Avatar } from '@nimiplatform/kit/ui';
import { MediaImage } from '@nimiplatform/kit/features/media';
import type { HomeRecentChatPartner } from './home-recent-conversations-model.js';

// @nimi-authority: rule.nimi.platform.ui-design-system.media-delivery
export function PartnerAvatar({
  displayName,
  avatarUrl,
  media,
  className = 'size-10 text-sm',
  sizes = '40px',
}: Pick<HomeRecentChatPartner, 'displayName' | 'avatarUrl' | 'media'> & { className?: string; sizes?: string }) {
  const asset = media?.assets.avatar ?? media?.assets.portrait ?? media?.assets.referenceImage ?? media?.assets.profileCover;
  const externalUrl = asset?.externalUrl ?? media?.external.avatarUrl ?? media?.external.portraitUrl
    ?? media?.external.referenceImageUrl ?? media?.external.profileCoverUrl ?? avatarUrl;
  const purposes = asset?.delivery?.images.map((set) => set.purpose) ?? [];
  const purpose = (['avatar', 'card', 'detail', 'hero'] as const).find((value) => purposes.includes(value)) ?? 'avatar';
  return (
    <Avatar
      alt={displayName}
      size="md"
      tone="accent"
      className={`${className} shrink-0 shadow-[var(--nimi-elevation-base)]`}
      fallback={(
        <MediaImage
          delivery={asset?.delivery}
          externalUrl={externalUrl}
          purpose={purpose}
          sizes={sizes}
          alt={displayName}
          className="flex h-full w-full items-center justify-center object-cover"
          fallback={<span aria-hidden="true">{[...displayName.trim()][0] || '?'}</span>}
        />
      )}
    />
  );
}
