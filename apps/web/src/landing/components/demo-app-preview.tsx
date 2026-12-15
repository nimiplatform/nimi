import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogBody, DialogContent, DialogTitle, EmptyState } from '@nimiplatform/kit/ui';
import type { HeroDemo } from '../content/landing-content.js';
import type { DemoAppTab, PreviewDestination, PreviewScreen } from '../content/demo-navigation.js';
import { COURTYARD_PARTNER } from '../content/demo-tour.js';
import { previewApps } from '../content/preview-apps.js';
import { AppPreviewLocaleProvider } from '../i18n/app-preview-locale.js';
import { loadAppPreview, type DeferredApp, type LoadedPreview } from './app-preview-loaders.js';
import { DemoWindowHeader, type DemoWindowClose } from './demo-window-header.js';
import { DemoErrorBoundary } from './demo-error-boundary.js';
import type { DemoZhiyuWindowHeaderProps } from './demo-zhiyu-preview.js';
import { DemoAppsWorkspace, DemoZhiyuPreview } from './lazy-demo-surfaces.js';

const DemoUtopiaPreview = lazy(async () => {
  const [module] = await Promise.all([
    import('./demo-utopia-preview.js'),
    typeof document !== 'undefined' && import('../demo-utopia.css'),
  ]);
  return { default: module.DemoUtopiaPreview };
});

export const DEMO_PREVIEW_APP_IDS = previewApps.map(({ id }) => id);
const previewsById = new Map(previewApps.map(app => [app.id, app]));

function DeferredPreview({ app, preview, screen, guiding, fallback, unavailable }: {
  app: DeferredApp;
  preview: HeroDemo['appPreview'];
  screen: PreviewScreen;
  guiding: boolean;
  fallback: ReactNode;
  unavailable: ReactNode;
}) {
  const [loaded, setLoaded] = useState<LoadedPreview | 'failed'>();
  // The parent keys this view by App and locale. Zhiyu's companion list can
  // change independently and must not replace the active App's component.
  const [initialPreview] = useState(preview);
  useEffect(() => {
    let canceled = false;
    void loadAppPreview(app, initialPreview).then(
      result => { if (!canceled) setLoaded(result); },
      () => { if (!canceled) setLoaded('failed'); },
    );
    return () => { canceled = true; };
  }, [app, initialPreview]);

  if (!loaded) return fallback;
  if (loaded === 'failed') return unavailable;
  return (
    <AppPreviewLocaleProvider locale={preview.locale} messages={loaded.messages}>
      <loaded.View screen={screen} guiding={guiding} />
    </AppPreviewLocaleProvider>
  );
}

/** The same App dialog is opened by a library launch and by the ecosystem directory. */
export function DemoAppPreview({ opened, guiding, apps, preview, onClose, onBody, caption, headerActions, inline = false, chromeless = false }: {
  opened?: PreviewDestination;
  inline?: boolean;
  chromeless?: boolean;
  guiding: boolean;
  apps: HeroDemo['apps'];
  preview: HeroDemo['appPreview'];
  onClose: () => void;
  onBody?: (node: HTMLDivElement | null) => void;
  caption?: ReactNode;
  headerActions?: ReactNode;
}) {
  const app = apps.items.find(item => item.id === opened?.appId);
  const [details, setDetails] = useState<DemoAppTab | null>(null);
  const dismiss = () => {
    if (
      typeof document !== 'undefined' &&
      document.querySelector('[data-demo-nested-dialog], dialog[open]')
    ) {
      return;
    }
    onClose();
  };

  useEffect(() => {
    if (!app || inline) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[data-demo-nested-dialog], dialog[open]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [app, inline, onClose]);

  const closeControl: DemoWindowClose = { label: apps.closeLabel, onClose: dismiss };
  const actions = opened?.screen === 'discovery' && !inline ? (
    <Button size="sm" tone="secondary" className="demo-preview-details" onClick={() => setDetails('overview')}>
      {preview.locale === 'zh' ? '应用详情' : 'App details'}
    </Button>
  ) : headerActions;
  const mergedZhiyuHeader: DemoZhiyuWindowHeaderProps | undefined =
    app?.id === 'nimi.zhiyu' && !chromeless
      ? { title: app.name, iconSrc: app.iconSrc, close: closeControl, children: inline ? undefined : actions }
      : undefined;

  const definition = app && previewsById.get(app.id);
  const lang = preview.locale === 'zh' ? 'zh-CN' : 'en';
  const fallback = (
    <>
      {mergedZhiyuHeader && <DemoWindowHeader {...mergedZhiyuHeader} />}
      <div className={inline ? 'tour-load-state' : 'tour-load-state flex-1'} aria-busy="true">{app?.name}</div>
    </>
  );
  const unavailable = (
    <div className="flex flex-1 items-center justify-center p-6">
      <EmptyState title={apps.previewUnavailableTitle} description={apps.previewUnavailableBody} />
    </div>
  );

  let replica: ReactNode = unavailable;
  if (definition && opened) {
    if (definition.id === 'nimi.zhiyu' || definition.id === 'nimi.utopia') {
      const { screen, partnerId = COURTYARD_PARTNER } = opened;
      replica = (
        <AppPreviewLocaleProvider key={preview.locale} locale={preview.locale} messages={preview.messages}>
          {definition.id === 'nimi.zhiyu' ? (
            <DemoZhiyuPreview
              content={preview.zhiyu}
              guiding={guiding}
              initialDiscovery={screen === 'discovery'}
              initialPartnerId={screen === 'companion' || screen === 'memory' ? partnerId : null}
              initialPanel={screen === 'memory' ? 'cognition' : undefined}
              windowHeader={mergedZhiyuHeader}
              hideWindowChrome={chromeless}
            />
          ) : <DemoUtopiaPreview content={preview.utopia} />}
        </AppPreviewLocaleProvider>
      );
    } else {
      replica = (
        <DeferredPreview
          key={`${definition.id}:${preview.locale}`}
          app={definition}
          preview={preview}
          screen={opened.screen}
          guiding={guiding}
          fallback={fallback}
          unavailable={unavailable}
        />
      );
    }
  }
  const failed = (
    <>
      {mergedZhiyuHeader && <DemoWindowHeader {...mergedZhiyuHeader} />}
      {unavailable}
    </>
  );
  const body = (
    <DemoErrorBoundary key={app?.id} fallback={failed}>
      <Suspense fallback={fallback}>{replica}</Suspense>
    </DemoErrorBoundary>
  );

  if (inline && app) {
    const content = (
      <div ref={onBody} className={chromeless ? 'demo-embedded-app-body h-full' : 'demo-embedded-app-body'}
        data-tour-surface="" data-tour-anchor="app-content" data-demo-app-id={app.id} lang={lang}>
        {body}
      </div>
    );
    if (chromeless) return content;
    return (
      <section className="hero-demo-frame demo-embedded-app" aria-label={app.name} data-testid="demo-embedded-app">
        {!mergedZhiyuHeader && <DemoWindowHeader title={app.name} iconSrc={app.iconSrc} close={closeControl} />}
        {content}
      </section>
    );
  }

  return (
    <Dialog
      open={Boolean(app)}
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent
        onClose={dismiss}
        className="demo-window-dialog demo-app-dialog"
        data-testid="demo-app-preview"
      >
        <DialogTitle className="sr-only">{app?.name ?? ''}</DialogTitle>
        {(!mergedZhiyuHeader || details) && (
          <DemoWindowHeader title={app?.name ?? ''} iconSrc={app?.iconSrc} close={closeControl}>
            {!details && actions}
          </DemoWindowHeader>
        )}
        <DialogBody className="min-h-0 flex-1 p-0">
          {app && (
            <div ref={onBody} hidden={Boolean(details)} className="flex h-full min-h-0 flex-col" data-tour-surface="" data-demo-app-id={app.id} lang={lang}>
              {body}
            </div>
          )}
          {app && details && (
            <Suspense fallback={<div className="tour-load-state" aria-busy="true">{app.name}</div>}>
              <DemoAppsWorkspace apps={apps} preview={preview} selection={{ appId: app.id, tab: details }}
                onSelect={selection => selection.appId ? setDetails(selection.tab) : dismiss()}
                onLaunch={() => setDetails(null)} />
            </Suspense>
          )}
        </DialogBody>
        {caption && <div className="tour-dialog-caption">{caption}</div>}
      </DialogContent>
    </Dialog>
  );
}
