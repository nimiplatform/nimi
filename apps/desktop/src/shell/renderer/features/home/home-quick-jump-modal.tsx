import { capabilityIcon } from '@nimiplatform/kit/ui';
import type { HomeQuickJumpItem, HomeQuickJumpSearch } from '@nimiplatform/home-shell-ui';
import { STOREFRONT_SEARCH_MAX_LENGTH } from '@nimiplatform/storefront-ui/core';
import type { TFunction } from 'i18next';
import {
  Activity,
  AppWindow,
  Cloud,
  Compass,
  Download,
  HardDrive,
  Layers,
  Network,
  Plug,
  Server,
  UserRound,
  Wrench,
} from 'lucide-react';
import type { LocalAgentListItem } from '../agents/local-agent-list-model.js';
import type { HomeNavigation } from '../../app-shell/providers/home-navigation.js';
import { AppArtworkIcon } from '../apps/apps-card-visuals.js';
import { groupAppsEntries } from '../apps/apps-entry-groups.js';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import { displayRuntimeConfigCapabilityLabel } from '../runtime-config/runtime-config-capability-labels.js';


export function homeCatalogSearch(t: TFunction, navigation: HomeNavigation): HomeQuickJumpSearch {
  return {
    labels: {
      apps: t('Navigation.apps'),
      worlds: t('Explore.sectionWorlds'),
      characters: t('runtimeConfig.overview.quickJump.characters'),
    },
    appMaxLength: STOREFRONT_SEARCH_MAX_LENGTH,
    onSearch: (catalog, term) => {
      if (catalog === 'apps') void navigation.push({ id: 'apps', appsSearch: term });
      else if (catalog === 'worlds') void navigation.push({ id: 'explore', exploreSearchKind: 'worlds', worldSearch: term });
      else void navigation.push({ id: 'explore', exploreSearchKind: 'characters', search: term });
    },
  };
}

export type HomeQuickJumpActions = Readonly<{
  onOpenApp: (appId: string, entryKey: string) => void;
  onOpenPartner: (localAgentRef: string) => void;
  onOpenCapability: (capability: string) => void;
  onOpenExplore: () => void;
  onOpenApps: () => void;
  onOpenModelLibrary: () => void;
  onOpenAIProfiles: () => void;
  onOpenCloud: () => void;
  onOpenExternalExecutors?: () => void;
  onOpenConnections: () => void;
  onOpenIntegrations: () => void;
  onOpenDownloads: () => void;
  onOpenAIActivity: () => void;
  onOpenTroubleshooting: () => void;
  onOpenDataStorage: () => void;
}>;

const QUICK_JUMP_CAPABILITIES = [
  'text.generate',
  'image.generate',
  'audio.synthesize',
  'audio.transcribe',
  'video.generate',
  'music.generate',
  'text.embed',
] as const;

export function buildHomeQuickJumpItems(input: {
  t: TFunction;
  apps: readonly DesktopAppsEntry[];
  iconUrls?: ReadonlyMap<string, string | null>;
  partners: readonly LocalAgentListItem[];
  capabilities?: readonly string[];
  actions: HomeQuickJumpActions;
}): HomeQuickJumpItem[] {
  const { t, apps, iconUrls, partners, actions } = input;
  const capabilityList = input.capabilities?.length ? input.capabilities : QUICK_JUMP_CAPABILITIES;

  const installedApps = groupAppsEntries(apps.filter((entry) => entry.committedRelease || entry.localDevelopment));
  const appItems: HomeQuickJumpItem[] = installedApps.flatMap(({ entries }) => entries.map((entry) => {
    const multiple = entries.length > 1;
    const resolvedIcon = entry.iconUrl ?? (!multiple ? iconUrls?.get(entry.identity.appId) : null) ?? null;
    const isLocalDevOnly = Boolean(entry.localDevelopment && !entry.committedRelease);
    const badge = isLocalDevOnly ? t('Apps.sourceBadge.devTag')
      : entry.identity.sourceClass === 'user_imported' ? t('Apps.sourceBadge.userImported')
      : multiple ? t('Apps.sourceBadge.verified') : undefined;
    return {
      id: `app:${multiple ? entry.identity.entryKey : entry.identity.appId}`,
      group: 'apps' as const,
      label: entry.identity.displayName,
      badge,
      keywords: `${entry.identity.displayName} ${entry.identity.appId} ${isLocalDevOnly ? `${t('Apps.sourceBadge.devTag')} ${t('runtimeConfig.overview.appsWorkbench.devBadge')}` : ''} ${entry.summary ?? ''}`,
      icon: (
        <AppArtworkIcon
          appId={entry.identity.appId}
          displayName={entry.identity.displayName}
          iconUrl={resolvedIcon}
          size="xs"
        />
      ),
      onSelect: () => actions.onOpenApp(entry.identity.appId, entry.identity.entryKey),
    };
  }));

  const partnerItems: HomeQuickJumpItem[] = partners.map((partner) => ({
    id: `partner:${partner.localAgentRef}`,
    group: 'partners' as const,
    label: partner.displayName,
    keywords: `${partner.displayName} partner agent companion`,
    icon: <UserRound size={15} aria-hidden="true" />,
    onSelect: () => actions.onOpenPartner(partner.localAgentRef),
  }));

  const capabilityItems: HomeQuickJumpItem[] = capabilityList.map((capability) => {
    const Icon = capabilityIcon(capability);
    const label = displayRuntimeConfigCapabilityLabel(capability, t);
    return {
      id: `capability:${capability}`,
      group: 'capabilities' as const,
      label,
      keywords: `${label} ${capability}`,
      icon: <Icon size={15} aria-hidden="true" />,
      onSelect: () => actions.onOpenCapability(capability),
    };
  });

  const pageItems: HomeQuickJumpItem[] = [
    {
      id: 'page:explore',
      group: 'pages',
      label: t('Navigation.explore'),
      keywords: `${t('Navigation.explore')} explore world character`,
      icon: <Compass size={15} aria-hidden="true" />,
      onSelect: actions.onOpenExplore,
    },
    {
      id: 'page:apps',
      group: 'pages',
      label: t('Navigation.apps'),
      keywords: `${t('Navigation.apps')} apps catalog store`,
      icon: <AppWindow size={15} aria-hidden="true" />,
      onSelect: actions.onOpenApps,
    },
    {
      id: 'page:ai-profiles',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.aiProfiles'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.aiProfiles')} profile loadout`,
      icon: <Layers size={15} aria-hidden="true" />,
      onSelect: actions.onOpenAIProfiles,
    },
    {
      id: 'page:model-library',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.modelLibrary'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.modelLibrary')} model local`,
      icon: <Layers size={15} aria-hidden="true" />,
      onSelect: actions.onOpenModelLibrary,
    },
    {
      id: 'page:cloud',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.cloudServices'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.cloudServices')} cloud api connector`,
      icon: <Cloud size={15} aria-hidden="true" />,
      onSelect: actions.onOpenCloud,
    },
    ...(actions.onOpenExternalExecutors ? [{
      id: 'page:external-executors',
      group: 'pages' as const,
      label: t('runtimeConfig.overview.quickJump.items.externalExecutors'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.externalExecutors')} external executor comfyui ollama workflow`,
      icon: <Server size={15} aria-hidden="true" />,
      onSelect: actions.onOpenExternalExecutors,
    }] : []),
    {
      id: 'page:ai-activity',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.aiActivity'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.aiActivity')} spend cost usage billing`,
      icon: <Activity size={15} aria-hidden="true" />,
      onSelect: actions.onOpenAIActivity,
    },
    {
      id: 'page:connections',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.connections'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.connections')} remote primary runtime`,
      icon: <Network size={15} aria-hidden="true" />,
      onSelect: actions.onOpenConnections,
    },
    {
      id: 'page:integrations',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.integrations'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.integrations')} mcp telegram feishu weixin`,
      icon: <Plug size={15} aria-hidden="true" />,
      onSelect: actions.onOpenIntegrations,
    },
    {
      id: 'page:downloads',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.downloads'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.downloads')} download transfer`,
      icon: <Download size={15} aria-hidden="true" />,
      onSelect: actions.onOpenDownloads,
    },
    {
      id: 'page:storage',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.dataStorage'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.dataStorage')} disk storage cache`,
      icon: <HardDrive size={15} aria-hidden="true" />,
      onSelect: actions.onOpenDataStorage,
    },
    {
      id: 'page:troubleshooting',
      group: 'pages',
      label: t('runtimeConfig.overview.quickJump.items.troubleshooting'),
      keywords: `${t('runtimeConfig.overview.quickJump.items.troubleshooting')} logs support repair`,
      icon: <Wrench size={15} aria-hidden="true" />,
      onSelect: actions.onOpenTroubleshooting,
    },
  ];

  return [...appItems, ...partnerItems, ...capabilityItems, ...pageItems];
}
