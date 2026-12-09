import { useState, type ReactNode } from 'react';
import type { AvatarStageRendererContext } from './types.js';

function AvatarPlaceholderSurface({
  context,
}: {
  context: AvatarStageRendererContext;
}) {
  const [failedPosterUrl, setFailedPosterUrl] = useState<string | null>(null);
  const asset = context.snapshot.presentation.avatarAssetRef.trim();
  const assetLabel = asset.split('/').at(-1) || asset;
  const posterUrl = context.renderer.posterUrl;
  const showPoster = Boolean(posterUrl) && failedPosterUrl !== posterUrl;
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_30%_20%,var(--nimi-surface-card),var(--nimi-surface-panel)_55%,var(--nimi-surface-canvas))]">
      {showPoster && posterUrl ? (
        <img
          src={posterUrl}
          alt={context.label}
          onError={() => setFailedPosterUrl(posterUrl)}
          className="absolute inset-0 h-full w-full object-cover opacity-34"
        />
      ) : null}
      <span className="absolute inset-[14%] rounded-[42%] border border-[color-mix(in_srgb,var(--nimi-surface-card)_80%,transparent)] bg-[radial-gradient(circle,color-mix(in_srgb,var(--nimi-surface-card)_92%,transparent),var(--nimi-status-info-soft-bg))] shadow-[0_18px_40px_color-mix(in_srgb,var(--nimi-text-primary)_8%,transparent)]" />
      <span className="absolute inset-x-[28%] top-[16%] h-[44%] rounded-[44%_44%_38%_38%] border border-[var(--nimi-status-info-soft-border)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--nimi-surface-card)_94%,transparent),var(--nimi-status-info-soft-bg))]" />
      <span className="absolute inset-x-[24%] bottom-[16%] top-[42%] rounded-[999px_999px_34%_34%] border border-[var(--nimi-status-info-soft-border)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--nimi-surface-card)_88%,transparent),var(--nimi-status-info-soft-bg))]" />
      <span className="absolute bottom-3 rounded-full border border-[color-mix(in_srgb,var(--nimi-surface-card)_80%,transparent)] bg-[color-mix(in_srgb,var(--nimi-text-primary)_84%,transparent)] px-2.5 py-1 text-[length:var(--nimi-type-overline-size)] font-semibold uppercase tracking-[var(--nimi-type-overline-letter-spacing)] text-[color:var(--nimi-text-inverse)]">
        {assetLabel || 'avatar'}
      </span>
    </div>
  );
}

export function renderAvatarPlaceholderSurface(context: AvatarStageRendererContext): ReactNode {
  return <AvatarPlaceholderSurface context={context} />;
}
