import { useCallback, useSyncExternalStore, type MouseEventHandler } from 'react';
import { useTranslation } from 'react-i18next';
import { RemoteSourceAccessState } from '@nimiplatform/sdk/runtime/wire-types';
import { useAccountCatalogCache } from '../shared/catalog-cache.js';
import { isPublished, publicationRevision, subscribePublication } from '../shared/publication.js';
import type { StorefrontCard, StorefrontDetail } from '@nimiplatform/storefront-ui/core';
import { withLocaleQuery } from '../shared/locale.js';
import { useAccountManager } from './account-manager-session.js';
import { buildAppLaunchUrl } from './account-center-model.js';
import { matchesPublishedSource, type AdmittedSource } from './account-app-access.js';

export type WebAppEntry =
  | { kind: 'open'; detail: string; href: string; onClick: MouseEventHandler<HTMLAnchorElement> }
  | { kind: 'paused' | 'verify' | 'unavailable'; detail: string };

export function useWebAppEntry() {
  const { i18n } = useTranslation();
  const locale = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const manager = useAccountManager();
  const cache = useAccountCatalogCache();
  const revision = useSyncExternalStore(subscribePublication, publicationRevision, publicationRevision);
  const binding = manager.primary?.bindingId;
  const access = manager.connected && binding && manager.access?.bindingId === binding ? manager.access : null;
  return useCallback((app: StorefrontCard | StorefrontDetail, source?: AdmittedSource): WebAppEntry => {
    const detail = withLocaleQuery(`/account/apps/${encodeURIComponent(app.slug)}`, locale);
    const { web } = app;
    if (!web || app.blocked) return { kind: 'unavailable', detail };
    if (!isPublished(app)) return { kind: 'verify', detail };
    const row = access?.sources.find((candidate) => candidate.clientId === web.client_id);
    if (row?.state === RemoteSourceAccessState.PAUSED) {
      if (source && matchesPublishedSource(app, source) && !row.officialManager
        && row.appId === app.app_id && row.origin === source.origin && row.sourceRevision === String(source.sourceRevision)) {
        return { kind: 'paused', detail };
      }
      return { kind: 'verify', detail };
    }
    // Opening an independently published address makes no claim about AI readiness.
    return {
      kind: 'open', detail, href: buildAppLaunchUrl(web.url, locale),
      onClick(event) {
        if (!isPublished(app)) {
          event.preventDefault();
          return;
        }
        if (event.button === 0 || event.button === 1) cache.recordVisit(app);
      },
    };
  }, [access, cache, locale, revision]);
}
