import type { HomeDestination, HomeNavigation } from '../../app-shell/providers/home-navigation.js';

export function isAppsCatalogListingDestination(destination: HomeDestination): boolean {
  return destination.id === 'apps'
    && !destination.appSlug
    && !destination.appId
    && !destination.appEntryKey;
}

export function buildAppsCatalogReturnDestination(destination: HomeDestination): HomeDestination {
  return {
    id: 'apps',
    ...(destination.appsGenre ? { appsGenre: destination.appsGenre } : {}),
    ...(destination.appsCarrier ? { appsCarrier: destination.appsCarrier } : {}),
    ...(destination.appsSearch ? { appsSearch: destination.appsSearch } : {}),
  };
}

export function buildAppsSearchDestination(
  destination: HomeDestination,
  query: string,
  { choosingSource, resetFilters }: { choosingSource: boolean; resetFilters?: boolean },
): HomeDestination {
  // A source picker borrows the search field for its App ID. Editing it leaves
  // the picker, while ordinary detail pages keep their selected entry and tab.
  return {
    ...(choosingSource ? buildAppsCatalogReturnDestination(destination) : destination),
    appsSearch: query.trim() ? query : undefined,
    ...(resetFilters ? { appsGenre: undefined, appsCarrier: undefined } : {}),
  };
}

export function navigateBackToAppsCatalog(
  navigation: HomeNavigation,
  destination: HomeDestination,
  enteredFromAppsCatalog: boolean,
): void {
  if (enteredFromAppsCatalog && navigation.getSnapshot().canGoBack) {
    void navigation.back();
    return;
  }
  void navigation.push(buildAppsCatalogReturnDestination(destination));
}
