import React from 'react';
import { LoadingSkeleton } from '@nimiplatform/kit/ui';
import { HomeRecessedWell } from '../stage.js';
import { exploreCopy } from './copy.js';

export function WorldsLoadingSkeleton({ locale, embedded = false }: { locale: 'zh' | 'en'; embedded?: boolean }) {
  const copy = exploreCopy(locale);
  return (
    <div className={`min-h-0 flex-1 space-y-6 ${embedded ? 'py-4' : 'h-full p-6'}`} aria-busy="true">
      <LoadingSkeleton lines={2} label={copy.loading} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => <HomeRecessedWell key={index} padding="lg"><LoadingSkeleton lines={5} /></HomeRecessedWell>)}
      </div>
    </div>
  );
}

export function CharacterGallerySkeleton({ locale }: { locale: 'en' | 'zh' }) {
  return (
    <div role="status" aria-busy="true" className="grid grid-cols-1 gap-4 @min-[460px]:grid-cols-2 @min-[700px]:grid-cols-3 @min-[920px]:grid-cols-4">
      <span className="sr-only">{locale === 'zh' ? '正在加载角色…' : 'Loading characters…'}</span>
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} aria-hidden="true" className="aspect-[3/4] rounded-[18px] bg-[var(--cd-tint)] p-5">
          <LoadingSkeleton lines={3} />
        </div>
      ))}
    </div>
  );
}

export function ExploreCatalogSkeleton({ tab, locale }: { tab: 'worlds' | 'characters'; locale: 'zh' | 'en' }) {
  return tab === 'worlds'
    ? <WorldsLoadingSkeleton locale={locale} embedded />
    : <CharacterGallerySkeleton locale={locale} />;
}
