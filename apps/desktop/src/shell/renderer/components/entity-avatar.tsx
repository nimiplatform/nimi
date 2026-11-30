import { MediaAvatar } from '@nimiplatform/kit/features/media';
import type { AvatarMeshPaletteId } from '@nimiplatform/kit/ui';
import type { RealmModel } from '@nimiplatform/sdk/realm';

type EntityAvatarProps = {
  imageUrl?: string | null;
  media?: RealmModel<'MediaDeliveryDto'> | null;
  refreshMedia?: () => Promise<RealmModel<'MediaDeliveryDto'> | null>;
  name: string;
  seed?: string | null;
  meshPalette?: AvatarMeshPaletteId | null;
  kind: 'agent' | 'source' | 'human';
  sizeClassName?: string;
  className?: string;
  imageClassName?: string;
  fallbackClassName?: string;
  radiusClassName?: string;
  innerRadiusClassName?: string;
  textClassName?: string;
  shape?: 'circle' | 'rounded';
};

const SYNTHETIC_ENTITY_BORDER_STYLE = {
  background: 'linear-gradient(135deg, #c084fc 0%, #a855f7 45%, #7c3aed 100%)',
  boxShadow:
    '0 0 0 1px rgba(192,132,252,0.55), 0 0 10px rgba(168,85,247,0.35), 0 0 18px rgba(124,58,237,0.22)',
} as const;

export function EntityAvatar(props: EntityAvatarProps) {
  const sizeClassName = props.sizeClassName || 'h-10 w-10';
  const usesSourceShape = props.kind === 'agent' || props.kind === 'source';
  const usesRoundedShape = usesSourceShape || props.shape === 'rounded';
  const radiusClassName =
    props.radiusClassName || (usesRoundedShape ? 'rounded-[var(--nimi-radius-md)]' : 'rounded-full');
  const innerRadiusClassName =
    props.innerRadiusClassName || (usesRoundedShape ? 'rounded-[var(--nimi-radius-sm)]' : 'rounded-full');

  if (usesSourceShape) {
    return (
      <div
        className={`${sizeClassName} ${radiusClassName} overflow-hidden p-[2px] ${props.className || ''}`.trim()}
        style={SYNTHETIC_ENTITY_BORDER_STYLE}
      >
        <MediaAvatar
          externalUrl={props.imageUrl}
          delivery={props.media}
          refresh={props.refreshMedia}
          alt={props.name}
          shape="rounded"
          tone="accent"
          className={`h-full w-full ${innerRadiusClassName} ${props.imageClassName || ''}`.trim()}
          fallbackClassName={`${props.fallbackClassName || ''} ${props.textClassName || ''}`.trim() || undefined}
        />
      </div>
    );
  }

  return (
    <MediaAvatar
      externalUrl={props.imageUrl}
      delivery={props.media}
      refresh={props.refreshMedia}
      alt={props.name}
      seed={props.seed ?? props.name}
      meshPalette={props.meshPalette}
      shape={props.shape ?? 'circle'}
      tone="neutral"
      className={`${sizeClassName} ${radiusClassName} ${props.className || ''} ${props.imageClassName || ''}`.trim()}
      fallbackClassName={`${props.fallbackClassName || ''} ${props.textClassName || ''}`.trim() || undefined}
    />
  );
}
