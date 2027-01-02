import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { UserRound } from 'lucide-react';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { capturedPartnerDisplay } from './captured-partner.js';
import { partnerRecordQuery, type PartnerDirectoryItem } from './partner-directory-model.js';

/** Read each partner's local artwork only near the viewport. */
export function usePartnerMediaVisibility<T extends HTMLElement>(enabled: boolean) {
  const element = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = element.current;
    if (!node || !enabled) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '160px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled]);
  return { element, visible: enabled && visible };
}

export type PartnerPreview = NonNullable<ReturnType<typeof capturedPartnerDisplay>>['card'];

export function usePartnerSource(partner: PartnerDirectoryItem | undefined, accountId: string, scopeKey: string, enabled: boolean) {
  const { sdk } = useDesktopRendererBindings();
  const local = useQuery({
    ...partnerRecordQuery(sdk, accountId, scopeKey, partner?.localAgentRef ?? ''),
    enabled: enabled && Boolean(partner), staleTime: 60_000, retry: false,
  });
  const data = local.data && !local.isError ? capturedPartnerDisplay(local.data)?.card : undefined;
  return { data, avatarUrl: data?.avatarUrl ?? undefined, isError: local.isError, refetch: local.refetch };
}

export function PartnerArtwork({ source, avatarUrl, name, variant = 'card' }: {
  source?: PartnerPreview; avatarUrl?: string; name: string; variant?: 'avatar' | 'card';
}) {
  const { t } = useTranslation();
  const avatar = variant === 'avatar';
  const url = (avatar ? source?.avatarUrl : source?.portraitUrl) ?? source?.avatarUrl ?? avatarUrl;
  return <MediaImage sizes={avatar ? '48px' : '260px'} externalUrl={url} purpose={avatar ? 'avatar' : 'detail'} alt={name} className="partner-artwork"
    fallback={avatar ? <span className="grid h-full w-full place-items-center bg-[var(--nimi-surface-active)] text-sm font-semibold text-[var(--nimi-text-secondary)]">{name.slice(0, 1) || '?'}</span>
      : <span className="partner-artwork-empty"><UserRound aria-hidden="true" size={40} strokeWidth={1.2} /><span>{t('runtimeConfig.partners.gallery.noPortrait')}</span></span>} />;
}
