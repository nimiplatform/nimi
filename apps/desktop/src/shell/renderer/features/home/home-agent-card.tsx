import { Avatar } from '@nimiplatform/kit/ui';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useAppStore } from '../../app-shell/providers/app-store.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import type { LocalAgentListItem } from '../agents/local-agent-list-model.js';
import { resolveCurrentPartnerSource } from '../source-detail/data/realm-source-detail-data.js';
import { fetchHomeRecentChatPartners, type HomeRecentChatPartner } from './home-recent-conversations-model.js';

const HOME_PARTNER_ARTWORK_LIMIT = 12;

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

export function useHomePartnerArtwork(ownerUserId: string, agentList: readonly LocalAgentListItem[], enabled: boolean) {
  const sdk = useDesktopRendererSdk();
  const realmBaseUrl = useAppStore((state) => state.runtimeDefaults?.realm.realmBaseUrl ?? '');
  const authorizationRevision = useAppStore((state) => state.auth.authorizationRevision);
  const recent = useQuery({
    queryKey: ['home-recent-chat-partners', ownerUserId, agentList.map((item) => item.localAgentRef).join(',')],
    queryFn: () => fetchHomeRecentChatPartners({ ownerUserId, sdk, agents: agentList }),
    enabled: enabled && agentList.length > 0,
    staleTime: 30_000,
  });
  const partners = recent.data ?? (recent.isError
    ? agentList.map(({ localAgentRef }) => ({ localAgentRef, avatarUrl: null }))
    : []);
  const sources = new Map(agentList.map((agent) => [agent.localAgentRef, agent.sourceRef]));
  const artwork = useQueries({
    queries: partners.slice(0, HOME_PARTNER_ARTWORK_LIMIT).map(({ localAgentRef }) => {
      const sourceRef = sources.get(localAgentRef);
      return {
        queryKey: ['partner-current-source', ownerUserId, `${realmBaseUrl}:${authorizationRevision}`, localAgentRef, sourceRef],
        queryFn: () => resolveCurrentPartnerSource(sdk.realm(), sourceRef!),
        enabled: enabled && Boolean(sourceRef),
        staleTime: 60_000,
        retry: false,
      };
    }),
  });
  return new Map(partners.map(({ localAgentRef, avatarUrl }, index) => [
    localAgentRef,
    { avatarUrl, media: artwork[index]?.data?.media },
  ]));
}
