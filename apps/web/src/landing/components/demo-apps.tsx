import { lazy, Suspense, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Ellipsis, Play } from 'lucide-react';
import { Button, IconButton, NimiOverlayContainer, NimiTabs, Popover, PopoverContent, PopoverTrigger, ScrollArea, SearchField } from '@nimiplatform/kit/ui';
import { AppDiscovery, useDiscoveryImages, useDiscoveryView, type DiscoveryApp } from '@nimiplatform/storefront-ui';
import type { DemoAppTab } from '../content/demo-navigation.js';
import type { HeroDemo, HeroDemoAppItem } from '../content/landing-content.js';
import { discoveryFeatures, discoveryShelves, discoveryTasks } from '../content/demo-discovery.js';
import { previewGenres } from '../content/preview-apps.js';
import { AppArtworkIcon } from './demo-app-artwork.js';
import { DemoAppOverview, discoveryMedia } from './demo-app-media.js';
import { DemoAppAccess } from './demo-app-access.js';
import { DemoErrorBoundary } from './demo-error-boundary.js';

const AppAbout = lazy(() => import('./demo-app-about.js'));

// Home moves between an embedded window and a dialog. Keep its menus inside
// that same focus and dismissal boundary when the window moves.
function DemoAppMenu({ children }: { children: ReactNode }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  return (
    <div className="contents" ref={setContainer}>
      <NimiOverlayContainer value={container}>
        <Popover>{children}</Popover>
      </NimiOverlayContainer>
    </div>
  );
}

function AppDetails({ app, apps, locale, tab, onTabChange, onBack, onLaunch }: {
  app: HeroDemoAppItem;
  apps: HeroDemo['apps'];
  locale: 'zh' | 'en';
  tab: DemoAppTab;
  onTabChange: (tab: DemoAppTab) => void;
  onBack: () => void;
  onLaunch: (id: string) => void;
}) {
  const zh = locale === 'zh';
  const group = useId();
  const gallerySelection = useState(0);
  const [aboutOpen, setAboutOpen] = useState(false);
  const tabs = [{ value: 'overview', label: apps.tabs[0] }];
  if (app.access.length) tabs.push({ value: 'access', label: apps.tabs[1] });
  if (app.capabilities.length) tabs.push({ value: 'ai-models', label: apps.tabs[2] });
  const panel = (value: DemoAppTab) => ({
    id: `${group}-panel-${value}`,
    role: tabs.length > 1 ? 'tabpanel' : undefined,
    'aria-labelledby': tabs.length > 1 ? `${group}-tab-${value}` : undefined,
    hidden: value !== tab,
  });
  return (
    <ScrollArea className="demo-app-details min-h-0 flex-1" contentClassName="demo-app-detail-content">
      <Button tone="ghost" size="sm" className="-ml-2 mb-3" onClick={onBack}>
        <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />{apps.backLabel}
      </Button>
      <header className="demo-app-detail-summary" data-tour-anchor="app">
        <AppArtworkIcon item={app} size="lg" />
        <h3>{app.name}</h3>
        <p>{app.task}</p>
        <div className="demo-app-detail-actions">
          <Button tone="primary" data-tour-anchor="launch" aria-label={apps.launchLabel} onClick={() => onLaunch(app.id)}>
            <Play size={14} aria-hidden="true" />
            <span className="demo-launch-label">{apps.launchLabel}</span>
            <span className="demo-launch-short">{zh ? '预览' : 'Preview'}</span>
          </Button>
          <DemoAppMenu>
            <PopoverTrigger asChild>
              <IconButton icon={<Ellipsis size={17} />} tone="secondary" aria-label={apps.moreInfoLabel} />
            </PopoverTrigger>
            <PopoverContent align="end" data-demo-nested-dialog className="grid max-w-[80vw] gap-2 text-sm">
              <span className="break-all">{app.id}</span>
              <a className="underline" href="/demo/third-party-NOTICES.txt" target="_blank" rel="noreferrer">
                {zh ? '图片来源与许可' : 'Artwork and licenses'}
              </a>
            </PopoverContent>
          </DemoAppMenu>
        </div>
      </header>
      {tabs.length > 1 && (
        <NimiTabs className="mt-3 w-full" ariaLabel={app.name} value={tab}
          items={tabs.map(item => ({
            ...item, id: `${group}-tab-${item.value}`, ariaControls: `${group}-panel-${item.value}`,
          }))}
          onValueChange={value => onTabChange(value as DemoAppTab)} />
      )}
      <div {...panel('overview')} className="sf demo-app-intro">
        {tab === 'overview' && <DemoAppOverview item={app} locale={locale} launchLabel={apps.launchLabel}
          versionLabel={apps.versionLabel} onLaunch={onLaunch} selection={gallerySelection} />}
        <details onToggle={event => setAboutOpen(event.currentTarget.open)}>
          <summary><ChevronRight size={16} aria-hidden="true" />{apps.aboutTitle} {app.name}</summary>
          {aboutOpen && (
            <DemoErrorBoundary fallback={<p>{zh ? '暂时无法加载介绍。' : 'Unable to load the introduction.'}</p>}>
              <Suspense fallback={<p role="status">{zh ? '正在加载介绍…' : 'Loading introduction…'}</p>}>
                <AppAbout app={app} locale={locale} />
              </Suspense>
            </DemoErrorBoundary>
          )}
        </details>
      </div>
      {app.access.length > 0 && <div {...panel('access')} className="mt-4">
        {tab === 'access' && <DemoAppAccess app={app} locale={locale} />}
      </div>}
      {app.capabilities.length > 0 && <div {...panel('ai-models')} className="mt-4">
        {tab === 'ai-models' && (
          <>
            <h2>{zh ? '此应用使用的 AI 能力' : 'AI capabilities used by this app'}</h2>
            <p className="demo-muted my-3">{zh ? '运行应用时，可在 Nimi Home 选择模型。预览使用示例数据。' : 'Choose models in Nimi Home when you run the app. This preview uses sample data.'}</p>
            {app.capabilities.map(({ key, label, localOnly }) => (
              <div key={key} className="demo-setting-row">
                <strong>{label}{localOnly && (zh ? ' · 仅本机' : ' · Local only')}</strong>
                <code>{key}</code>
              </div>
            ))}
          </>
        )}
      </div>}
    </ScrollArea>
  );
}

type AppsProps = {
  apps: HeroDemo['apps'];
  preview: HeroDemo['appPreview'];
  onLaunch: (appId: string, screen?: 'discovery') => void;
};

export type AppSelection = { appId?: string; tab: DemoAppTab };

export function DemoAppsSurface({ initialAppId, initialTab = 'overview', ...props }: AppsProps & {
  initialAppId?: string;
  initialTab?: DemoAppTab;
}) {
  const [selection, setSelection] = useState<AppSelection>({ appId: initialAppId, tab: initialTab });
  return <DemoAppsWorkspace {...props} selection={selection} onSelect={setSelection} />;
}

export function DemoAppsWorkspace({ apps, preview, selection, onSelect, onLaunch }: AppsProps & {
  selection: AppSelection;
  onSelect: (selection: AppSelection) => void;
}) {
  const selected = apps.items.find(item => item.id === selection.appId);
  return (
    <div className="demo-apps-workspace flex h-full min-h-0 flex-col">
      {selected ? (
        <AppDetails key={selected.id} app={selected} apps={apps} locale={preview.locale}
          tab={selection.tab} onTabChange={tab => onSelect({ appId: selected.id, tab })}
          onLaunch={onLaunch} onBack={() => onSelect({ tab: 'overview' })} />
      ) : (
        <DemoDiscovery apps={apps} preview={preview} onLaunch={onLaunch} />
      )}
    </div>
  );
}

function DemoDiscovery({ apps, preview, onLaunch }: AppsProps) {
  const [query, setQuery] = useState('');
  const [genre, setGenre] = useState('');
  const [format, setFormat] = useState('');
  const view = useDiscoveryView();
  const scroller = useRef<HTMLElement>(null);
  const deferIcon = useDiscoveryImages();
  const zh = preview.locale === 'zh';
  const index = zh ? 0 : 1;
  const needle = query.toLowerCase().trim();
  const filtered = Boolean(needle || genre || format);
  const clear = () => { setQuery(''); setFormat(''); setGenre(''); };
  useLayoutEffect(() => {
    scroller.current!.scrollTop = 0;
    view.offsets.current.clear();
  }, [view.mode, view.offsets, query, genre, format]);

  const byId = new Map(apps.items.map(item => {
    const card: DiscoveryApp = {
      id: item.id,
      name: item.name,
      summary: discoveryTasks[item.id][index],
      ...discoveryMedia(item, preview.locale),
      defaultLocale: 'en',
      icon: <AppArtworkIcon item={item} size="xs" defer={deferIcon} />,
      status: !item.formats.length ? (zh ? '独立项目演示' : 'Independent project') : undefined,
      actionLabel: apps.launchLabel,
      onOpen: () => onLaunch(item.id, 'discovery'),
    };
    return [item.id, card] as const;
  }));
  const features = discoveryFeatures.map(({ id, accent, description, action }) => ({
    app: { ...byId.get(id)!, accent, status: zh ? '交互演示' : 'Interactive demo' },
    description: description[index],
    actionLabel: action[index],
  }));
  const shelves = discoveryShelves.map(shelf => ({
    id: shelf.id, title: shelf.title[index], items: shelf.apps.map(id => byId.get(id)!),
  }));
  const shelf = shelves.find(item => item.id === view.shelfId);
  const results = !filtered && shelf ? shelf.items : apps.items.filter(item => (
    (!shelf || shelf.items.some(app => app.id === item.id)) &&
    (!genre || item.genre === genre) && (!format || item.formats.some(f => f === format)) &&
    (!needle || item.searchText.includes(needle) || discoveryTasks[item.id][index].toLowerCase().includes(needle) ||
      features.some(({ app, description }) => app.id === item.id && description.toLowerCase().includes(needle)))
  )).map(item => byId.get(item.id)!);
  return (
    <section className="demo-apps-overview" aria-label={apps.title} ref={scroller}>
      <div className="demo-discovery-page">
        <header className="demo-discovery-heading">
          <h2>{zh ? '探索应用' : 'Explore apps'}</h2>
          <span>{apps.previewBadge}</span>
        </header>
        <AppDiscovery
          language={preview.locale} apps={results} features={features} shelves={shelves} view={view}
          filtered={filtered} onClear={clear}
          resultTitle={shelf?.title ?? (needle ? (zh ? '搜索结果' : 'Search results') : undefined)}
          genre={{
            contentLayer: 'dialog',
            value: genre, onChange: setGenre, options: [
              { value: '', label: zh ? '全部分类' : 'All categories' },
              ...Object.entries(previewGenres).map(([value, labels]) => ({ value, label: labels[index] })),
            ],
          }}
          platform={{
            value: format, onChange: setFormat, options: [
              { value: '', label: zh ? '全部平台' : 'All platforms' },
              { value: 'pc', label: 'PC' },
              { value: 'web', label: 'Web' },
              { value: 'mobile', label: zh ? '移动端' : 'Mobile' },
            ],
          }}
          search={(
            <SearchField value={query} onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) results[0]?.onOpen();
              }}
              onClear={() => setQuery('')} clearLabel={zh ? '清除搜索' : 'Clear search'}
              placeholder={zh ? '搜索应用' : 'Search apps'} aria-label={apps.searchPlaceholder}
              className="h-8 min-h-8 min-w-0 gap-1.5 rounded-lg px-2"
              trailing={<span role="status" aria-label={results.length + apps.countSuffix} className="demo-muted tabular-nums">{results.length}</span>} />
          )}
        />
      </div>
    </section>
  );
}
