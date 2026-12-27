import { hasPublishedWebEntry, type StorefrontCard } from '@nimiplatform/storefront-ui/core';

export type WebProduct = Pick<StorefrontCard, 'app_id' | 'slug' | 'blocked' | 'web' | 'active_revision'>;

// Eligibility belongs to the actual response, never a paginated array or a
// serialized display snapshot. A new response for a slug supersedes old links.
type Publication = { app: string; activeRevision: number | null; version: string; client?: string; until: number; sequence: number };
const current = new Map<string, Publication>();
const withdrawn = new Map<string, number>();
const observed = new WeakMap<object, { until: number; sequence: number }>();
function samePublication(record: Publication, product: WebProduct) {
  return record.app === product.app_id && record.activeRevision === product.active_revision
    && record.version === product.web?.version && record.client === product.web.client_id;
}

let requestSequence = 0;
export const startPublicationRead = () => ++requestSequence;
const deadlines = new Set<number>();
const readers = new Set<() => void>();
let revision = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function schedule() {
  clearTimeout(timer);
  const now = Date.now();
  let next = Infinity;
  for (const [slug, record] of current) {
    if (record.until <= now) current.delete(slug);
  }
  for (const deadline of deadlines) {
    if (deadline <= now) deadlines.delete(deadline);
    else next = Math.min(next, deadline);
  }
  if (readers.size && Number.isFinite(next)) timer = setTimeout(changed, next - now);
}

function changed() {
  schedule();
  revision++;
  readers.forEach((listener) => listener());
}

export function observeProducts(items: readonly WebProduct[], until: number, sequence: number) {
  for (const product of items) {
    const { slug, web } = product;
    if (sequence <= (withdrawn.get(slug) ?? 0)) continue;
    const latest = current.get(slug);
    const older = latest && latest.sequence > sequence;
    if (older && !samePublication(latest, product)) continue;
    if (!web || !hasPublishedWebEntry(product) || until <= Date.now()) {
      if (older) continue;
      withdrawn.set(slug, sequence);
      current.delete(slug);
      continue;
    }
    observed.set(web, { until, sequence });
    deadlines.add(until);
    if (!older) {
      if (latest && !samePublication(latest, product)) withdrawn.set(slug, sequence - 1);
      current.set(slug, { app: product.app_id, activeRevision: product.active_revision, version: web.version, client: web.client_id, until, sequence });
    }
  }
  changed();
}

export function withdrawProduct(slug: string) {
  // Invalidate every request already in flight, including other filtered lists.
  withdrawn.set(slug, requestSequence);
  if (current.delete(slug)) changed();
}

export function subscribePublication(listener: () => void) {
  readers.add(listener);
  schedule();
  return () => {
    readers.delete(listener);
    if (!readers.size) clearTimeout(timer);
  };
}

export const publicationRevision = () => revision;

export function isPublished(product: WebProduct, now = Date.now()) {
  const { web } = product;
  const record = current.get(product.slug);
  const receipt = web && observed.get(web);
  return Boolean(web && hasPublishedWebEntry(product) && record && record.until > now
    && samePublication(record, product)
    && receipt && receipt.until > now && receipt.sequence > (withdrawn.get(product.slug) ?? 0));
}
