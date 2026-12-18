import { getHeroDemoAppItems } from '../landing/content/core-hero-demo.js';
import type { HeroDemoAppItem } from '../landing/content/landing-content.js';
import type { LandingLocale } from '../landing/i18n/locale.js';
import { APP_CATALOG, type CatalogApp } from './informational-content.js';

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005e
export type AppOrigin = 'nimi-official' | 'open-source-adapted' | 'community';

export type AppAvailabilityPosture =
  | 'catalog-admitted'
  | 'first-party-companion'
  | 'interactive-preview';

export type EcosystemAppEntry = {
  readonly id: string;
  readonly name: string;
  readonly iconSrc?: string;
  readonly description: string;
  readonly tags: ReadonlyArray<string>;
  readonly origin: AppOrigin;
  readonly posture: AppAvailabilityPosture;
  readonly catalog?: CatalogApp;
};

const NIMI_OFFICIAL_APP_IDS = new Set<string>([
  'ai.nimi.desktop-avatar',
  'nimi.harness',
  'nimi.lab',
  'nimi.stage',
  'nimi.zhiyu',
  'nimi.utopia',
  'nimi.parentos',
  'nimi.overtone',
  'nimi.storybook',
  'nimi.realm-persona-studio',
  'nimi.shijing',
  'nimi.inscape',
  'nimi.realm-world-studio',
  'nimi.odd-bureau',
  'nimi.polyagent',
]);

const CATALOG_BY_ID = new Map<string, CatalogApp>(
  APP_CATALOG.map((entry) => [entry.id, entry]),
);

const ECOSYSTEM_ORDER: ReadonlyArray<string> = [
  // Curated initial 6 (balanced 3 Nimi official + 3 open-source adapted across core use cases)
  'nimi.zhiyu',
  'nimi.utopia',
  'nimi.parentos',
  'nimiplatform.vane',
  'openmontage.studio',
  'io.github.nimiplatform.next-ai-draw-io',
  // Remaining open-source adaptations & Nimi official apps
  'nimi.overtone',
  'org.nimiplatform.sillytavern',
  'ai.nimi.videolingo',
  'nimi.storybook',
  'org.nimiplatform.deeptutor',
  'io.github.nimiplatform.open-notebook',
  'io.github.nimiplatform.presenton',
  'nimi.realm-persona-studio',
  'nimi.realm-world-studio',
  'nimi.shijing',
  'nimi.inscape',
  'nimi.odd-bureau',
  'nimi.polyagent',
  'ai.nimi.openwhispr',
  'moneyprinterturbo.studio',
  'nimiplatform.voicestudio',
  'io.github.nimiplatform.jev-search',
  'io.github.nimiplatform.jev-ultrafast',
];

export function resolveAppOrigin(appId: string): AppOrigin {
  return NIMI_OFFICIAL_APP_IDS.has(appId) ? 'nimi-official' : 'open-source-adapted';
}

export function getEcosystemApps(locale: LandingLocale): ReadonlyArray<EcosystemAppEntry> {
  // The independent LangCore study has no Nimi manifest or adaptation.
  const demoItems = getHeroDemoAppItems(locale).filter((app) => app.formats.length > 0);
  const demoById = new Map<string, HeroDemoAppItem>(
    demoItems.map((item) => [item.id, item]),
  );

  const orderedIds = [
    ...ECOSYSTEM_ORDER.filter((id) => demoById.has(id)),
    ...demoItems.map((item) => item.id).filter((id) => !ECOSYSTEM_ORDER.includes(id)),
  ];

  return orderedIds.map((id) => {
    const demoItem = demoById.get(id)!;
    const catalog = CATALOG_BY_ID.get(id);
    const origin = resolveAppOrigin(id);
    const posture: AppAvailabilityPosture = id === 'nimi.zhiyu'
      ? 'first-party-companion'
      : catalog
        ? 'catalog-admitted'
        : 'interactive-preview';

    return {
      id,
      name: demoItem.name,
      iconSrc: demoItem.iconSrc,
      description: demoItem.task,
      tags: demoItem.tags,
      origin,
      posture,
      catalog,
    };
  });
}

export function getEcosystemAppCounts(locale: LandingLocale = 'en'): Readonly<{
  total: number;
  official: number;
  adapted: number;
}> {
  const apps = getEcosystemApps(locale);
  const official = apps.filter((item) => item.origin === 'nimi-official').length;
  return {
    total: apps.length,
    official,
    adapted: apps.length - official,
  };
}
