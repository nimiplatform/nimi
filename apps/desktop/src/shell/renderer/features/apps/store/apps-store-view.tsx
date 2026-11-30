import { useTranslation } from 'react-i18next';
import { StorefrontCatalog, StorefrontDetailPage } from '@nimiplatform/kit/features/storefront';
import type { StorefrontFilters } from '@nimiplatform/kit/core/storefront';
import { homeStorefrontDirectory } from '../apps-storefront-directory.js';
import { StoreDetail, type AppsStoreViewProps } from './apps-store-detail.js';

export function AppsStoreView(props: AppsStoreViewProps) {
  const { i18n, t } = useTranslation(),
    language = i18n.language,
    { destination: d, navigation } = props;
  const filters: StorefrontFilters = {
    q: d.appsSearch,
    genre: d.appsGenre,
    tag: d.appsTag,
    carrier: d.appsCarrier,
    os: d.appsOs,
    origin: d.appsOrigin,
    sort: d.appsSort,
  };
  const onFilters = (f: StorefrontFilters) =>
    void navigation.replace({
      id: 'apps',
      appsView: 'store',
      appsSearch: f.q,
      appsGenre: f.genre,
      appsTag: f.tag,
      appsCarrier: f.carrier,
      appsOs: f.os,
      appsOrigin: f.origin,
      appsSort: f.sort,
    });
  const back = () => void navigation.replace({ ...d, id: 'apps', appsView: 'store', appSlug: undefined, appSection: undefined });
  return (
    <div
      data-testid="apps-store-root"
      className="h-full min-h-0 overflow-y-auto px-4 py-4 md:px-7"
      data-nimi-density="regular"
    >
      {d.appSlug ? (
        <StorefrontDetailPage
          api={homeStorefrontDirectory}
          slug={d.appSlug}
          language={language}
          onBack={back}
          render={(p) => <StoreDetail key={p.app_id} p={p} language={language} onBack={back} {...props} />}
        />
      ) : (
        <StorefrontCatalog
          api={homeStorefrontDirectory}
          language={language}
          filters={filters}
          onFilters={onFilters}
          nav={{
            onOpen: (p) => void navigation.push({ ...d, id: 'apps', appsView: 'store', appSlug: p.slug }),
          }}
          libraryAction={
            <button
              type="button"
              className="sf-action sf-secondary"
              onClick={() => void navigation.push({ id: 'apps', appsView: 'library' })}
            >
              {t('Apps.store.library')}
            </button>
          }
        />
      )}
    </div>
  );
}
