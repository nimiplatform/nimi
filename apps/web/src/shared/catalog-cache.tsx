import { createContext, useContext, useMemo, type ReactNode } from 'react';
import {
  storefrontHomeSchema,
  storefrontPageSchema,
  type StorefrontFilters,
  type StorefrontCard,
  type StorefrontDetail,
  type StorefrontHome,
  type StorefrontPage,
} from '@nimiplatform/storefront-ui/core';
import type { CatalogPage, ExploreTab } from '../explore/explore-data.js';
import { isPublished, type WebProduct } from './publication.js';

export const QUICK_LAUNCH_LIMIT = 6;
const DIRECTORY_TTL = 5 * 60_000;
const TAXONOMY_TTL = 30 * 60_000;
const STORAGE_KEY = 'nimi.web.public-catalog';

type WorldPeoplePosition = { term: string; pageCount: number };
type Entry<T> = { value: T; savedAt: number };
type PublicCatalog = {
  home?: Entry<StorefrontHome>;
  apps?: Entry<StorefrontPage>;
};

function snapshot<T>(entry: Entry<T> | undefined, ttl = DIRECTORY_TTL) {
  return entry && { value: entry.value, fresh: Date.now() - entry.savedAt < ttl };
}

function directorySnapshot<T>(entry: Entry<T> | undefined, products: readonly WebProduct[]) {
  if (!entry) return;
  return {
    value: entry.value,
    fresh: Date.now() - entry.savedAt < 60_000 && products.every((product) => !product.web || isPublished(product)),
  };
}

function restoreEntry<T>(entry: unknown, parse: (value: unknown) => T): Entry<T> | undefined {
  if (!entry || typeof entry !== 'object' || !('savedAt' in entry) || !('value' in entry)) return;
  const { savedAt, value } = entry;
  if (typeof savedAt !== 'number' || savedAt > Date.now() || Date.now() - savedAt >= TAXONOMY_TTL) return;
  return { savedAt, value: parse(value) };
}

// Only public, unfiltered first pages survive a reload. Never serialize Realm
// results, search terms, access decisions, PC state or an authenticated session.
function restorePublic(owner: string): PublicCatalog {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const saved = JSON.parse(raw);
    if (saved?.owner !== owner) return {};
    return {
      home: restoreEntry(saved.home, storefrontHomeSchema.parse),
      apps: restoreEntry(saved.apps, storefrontPageSchema.parse),
    };
  } catch {
    // Blocked storage or obsolete data must not prevent a network read.
    return {};
  }
}

export function clearPublicCatalog() {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage may be disabled for this origin.
  }
}

function appPageKey(filters: StorefrontFilters) {
  const entries = Object.entries(filters).filter(([, value]) => value !== undefined);
  if (!entries.length) return 'apps';
  return JSON.stringify(entries.sort(([a], [b]) => a.localeCompare(b)));
}

function remember<T>(pages: Map<string, Entry<T>>, key: string, value: T) {
  // Bound the number of distinct searches retained as the user types.
  pages.delete(key);
  pages.set(key, { savedAt: Date.now(), value });
  if (pages.size > 16) pages.delete(pages.keys().next().value!);
}

export class AccountCatalogCache {
  readonly exploreSession = new AbortController();
  private readonly saved: PublicCatalog;
  private readonly apps = new Map<string, Entry<StorefrontPage>>();
  private readonly worldPeople = new Map<string, Entry<WorldPeoplePosition>>();
  private readonly explore = new Map<string, Entry<CatalogPage>>();
  private readonly visits = new Map<string, StorefrontCard>();

  recordVisit(product: StorefrontCard | StorefrontDetail) {
    const { media, primary_genre, accent_color, surface_tone } = product;
    if (!media || !primary_genre || !accent_color || !surface_tone) return;
    this.visits.delete(product.slug);
    this.visits.set(product.slug, { ...product, media, primary_genre, accent_color, surface_tone });
    if (this.visits.size > QUICK_LAUNCH_LIMIT) this.visits.delete(this.visits.keys().next().value!);
  }

  recentProducts() {
    return Array.from(this.visits.values()).reverse();
  }

  constructor(private readonly owner?: string) {
    this.saved = owner ? restorePublic(owner) : {};
  }

  private save() {
    if (!this.owner) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ owner: this.owner, ...this.saved }));
    } catch {
      // Keep the in-memory view if the tab's storage quota is exhausted.
      clearPublicCatalog();
    }
  }

  readHome() {
    const home = this.saved.home?.value;
    if (!home || (!home.hero_spotlight.length && !home.shelves.length)) return snapshot(this.saved.home, TAXONOMY_TTL);
    return directorySnapshot(this.saved.home, [...home.hero_spotlight.map((s) => s.product), ...home.shelves.flatMap((s) => s.items)]);
  }

  writeHome(value: StorefrontHome) {
    this.saved.home = { value, savedAt: Date.now() };
    this.save();
  }

  private page(filters: StorefrontFilters) {
    const key = appPageKey(filters);
    return this.apps.get(key) ?? (key === 'apps' ? this.saved.apps : undefined);
  }

  // An explicit refresh keeps the current view while forcing the next read.
  invalidateDirectory(filters?: StorefrontFilters) {
    const entry = filters ? this.page(filters) : this.saved.home;
    if (entry) entry.savedAt = 0;
  }

  readPage(filters: StorefrontFilters) {
    const entry = this.page(filters);
    return directorySnapshot(entry, entry?.value.products ?? []);
  }

  writePage(filters: StorefrontFilters, value: StorefrontPage) {
    const key = appPageKey(filters);
    remember(this.apps, key, value);
    if (key === 'apps' && value.products.length <= 50) {
      this.saved.apps = this.apps.get(key);
      this.save();
    }
  }

  readExplore(tab: ExploreTab, q: string, limit: number) {
    return snapshot(this.explore.get(`${tab}:${limit}:${q}`));
  }

  writeExplore(tab: ExploreTab, q: string, limit: number, value: CatalogPage) {
    if (this.exploreSession.signal.aborted) return;
    remember(this.explore, `${tab}:${limit}:${q}`, value);
  }

  // Remember the requested range per history entry, never the people, their
  // access decisions or opaque cursors. A revisit reads from the fresh world.
  readWorldPeople(entry: string, worldId: string) {
    return this.worldPeople.get(`${entry}:${worldId}`)?.value;
  }

  writeWorldPeople(entry: string, worldId: string, position: WorldPeoplePosition) {
    if (!this.exploreSession.signal.aborted) remember(this.worldPeople, `${entry}:${worldId}`, position);
  }

  expireExploreSession(error: unknown) {
    this.clearExplore();
    this.exploreSession.abort(error);
  }

  clearExplore() {
    // One item can occur in several searches and the directory.
    this.explore.clear();
    this.worldPeople.clear();
  }
}

const CatalogContext = createContext<AccountCatalogCache | null>(null);

export function AccountCatalogProvider({ owner, children }: { owner: string; children: ReactNode }) {
  const cache = useMemo(() => new AccountCatalogCache(owner), [owner]);
  return <CatalogContext.Provider value={cache}>{children}</CatalogContext.Provider>;
}

export function useAccountCatalogCache() {
  const shared = useContext(CatalogContext);
  return useMemo(() => shared ?? new AccountCatalogCache(), [shared]);
}
