import type { Ref } from 'react';
import { cn } from '@nimiplatform/kit/ui';
import type { HeroDemoAppItem } from '../content/landing-content.js';

export function AppArtworkIcon({ item, size, defer }: {
  item: HeroDemoAppItem;
  size: 'xs' | 'lg';
  defer?: Ref<HTMLImageElement>;
}) {
  return (
    <img ref={defer} src={defer ? undefined : item.iconSrc} data-src={defer && item.iconSrc} alt="" loading="lazy" decoding="async"
      className={cn('shrink-0 object-contain', size === 'xs' ? 'h-6 w-6 rounded-md' : 'h-16 w-16 rounded-2xl')} />
  );
}
