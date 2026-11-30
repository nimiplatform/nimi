import React, { Suspense, lazy, type PropsWithChildren } from 'react';
import { createRoot } from 'react-dom/client';
import { NimiThemeProvider } from '@nimiplatform/kit/ui';
import { usePrefersReducedMotion } from '@nimiplatform/kit/ui/motion';
import { motion } from 'motion/react';
import {
  DEFAULT_DEV_RENDERER_ENTRY_IMPORT_RETRY_DELAYS_MS,
  createRendererEntryModuleLoader,
} from '@nimiplatform/kit/shell/renderer/bootstrap';
import bootstrapEntryCopy from './locales/en/26-Bootstrap.json';
import { getSystemDarkModeQuery } from './features/settings/settings-device-preferences.js';
import './foundation.css';
import './styles.css';
import '@nimiplatform/storefront-ui/styles.css';
import './features/world/world-atlas.css';
import './features/world/world-detail.css';
import './features/explore/character-discovery.css';
import './features/source-detail/source-detail-character.css';

const entryModuleLoader = createRendererEntryModuleLoader({
    retryDelaysMs: import.meta.env.DEV ? DEFAULT_DEV_RENDERER_ENTRY_IMPORT_RETRY_DELAYS_MS : [],
    setTimeout: window.setTimeout.bind(window),
});
const loadEntryModule = entryModuleLoader.load;

async function preflightRendererAppDependencies(): Promise<void> {
    if (!import.meta.env.DEV) {
        return;
    }
    await Promise.all([
      loadEntryModule('entry:canonical-renderer-factory', () => import('./renderer/factory')),
      loadEntryModule('entry:production-renderer-host', () => import('./renderer/production-host')),
      loadEntryModule('entry:production-renderer-bindings', () => import('./renderer/production-bindings')),
      loadEntryModule('entry:sdk-ai', () => import('@nimiplatform/sdk/ai')),
      loadEntryModule('entry:renderer-log', () => import('@nimiplatform/kit/telemetry')),
    ]);
}

const entryBootCopy = bootstrapEntryCopy as {
    startFailedTitle: string;
    startFailedDescription: string;
    retryStart: string;
    technicalDetails: string;
    rendererEntryFailed: string;
};

const App = lazy(async () => {
    // Start loading the App chunk immediately — in parallel with runtime
    // hooks and i18n init — so the download overlaps with setup work.
    const appPromise = (async () => {
        await preflightRendererAppDependencies();
        return loadEntryModule('entry:renderer-app', () => import('./App'));
    })();
    const mod = await appPromise;
    return { default: mod.default };
});

type EntryErrorBoundaryState = {
    error: Error | null;
};

class EntryErrorBoundary extends React.Component<PropsWithChildren, EntryErrorBoundaryState> {
    constructor(props: PropsWithChildren) {
        super(props);
        this.state = { error: null };
    }

    static getDerivedStateFromError(error: Error): EntryErrorBoundaryState {
        return { error };
    }

    override render() {
        if (this.state.error) {
            return <EntryBootSurface
              title={entryBootCopy.startFailedTitle}
              description={entryBootCopy.startFailedDescription}
              detail={this.state.error.message || entryBootCopy.rendererEntryFailed}
            />;
        }
        return this.props.children;
    }
}

// Rendered when the React tree itself failed, before translations are
// available: plain words, a reload that runs startup again, folded detail.
function EntryBootSurface(props: { title: string; description: string; detail: string }) {
    const prefersReducedMotion = usePrefersReducedMotion();
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--nimi-surface-canvas,transparent)] px-6 text-[var(--nimi-text-primary,CanvasText)]">
        <motion.div
          initial={{ opacity: prefersReducedMotion ? 1 : 0, y: prefersReducedMotion ? 0 : 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.2, ease: [0.2, 0, 0, 1] }}
          className="w-full max-w-lg rounded-lg border border-[var(--nimi-border-subtle,light-dark(#e5e7eb,#334155))] bg-[var(--nimi-surface-card,light-dark(#ffffff,#1e232c))] p-6 shadow-sm"
        >
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--nimi-text-muted,light-dark(#64748b,#94a3b8))]">
            Nimi Runtime
          </p>
          <h1 className="mt-3 text-lg font-semibold text-[var(--nimi-text-primary,light-dark(#111827,#f8fafc))]">
            {props.title}
          </h1>
          <p className="mt-3 break-words text-sm leading-6 text-[var(--nimi-text-secondary,light-dark(#475569,#cbd5e1))]">
            {props.description}
          </p>
          <button
            type="button"
            data-testid="entry-boot-reload"
            onClick={() => window.location.reload()}
            className="mt-5 inline-flex h-9 items-center justify-center rounded-full bg-[var(--nimi-action-primary-bg,light-dark(#1a73e8,#3b82f6))] px-4 text-sm font-semibold text-[var(--nimi-action-primary-text,#ffffff)] transition-[transform,background-color] duration-150 hover:bg-[var(--nimi-action-primary-bg-hover,light-dark(#1557b0,#2563eb))] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--nimi-focus-ring-color,light-dark(#1a73e8,#60a5fa))]"
          >
            {entryBootCopy.retryStart}
          </button>
          <details className="mt-4 text-xs text-[var(--nimi-text-muted,light-dark(#64748b,#94a3b8))]">
            <summary className="cursor-pointer">{entryBootCopy.technicalDetails}</summary>
            <p className="mt-2 break-words font-mono">{props.detail}</p>
          </details>
        </motion.div>
      </div>
    );
}

function shouldAllowNativeContextMenu(event: MouseEvent): boolean {
    const rawTarget = event.target;
    const element = rawTarget instanceof Element
      ? rawTarget
      : (rawTarget instanceof Node ? rawTarget.parentElement : null);
    if (element) {
        if (
            element.matches('input, textarea, [contenteditable="true"]')
            || Boolean(element.closest('[contenteditable="true"]'))
            || (element instanceof HTMLElement && element.isContentEditable)
        ) {
            return true;
        }
    }
    if (window.getSelection()?.toString().trim()) {
        return true;
    }
    return false;
}

if (!import.meta.env.DEV) {
    document.addEventListener('contextmenu', (e) => {
        if (!shouldAllowNativeContextMenu(e)) {
            e.preventDefault();
        }
    });
}
const rootElement = document.getElementById('root');
if (!rootElement) {
    throw new Error('ROOT_MOUNT_NODE_MISSING');
}
// Mount the root immediately. Entry failures stay fail-closed, but they must
// never collapse into an unobservable blank webview.
createRoot(rootElement).render(
  <EntryErrorBoundary>
    <NimiThemeProvider
      accentPack="nimi-accent"
      defaultScheme={getSystemDarkModeQuery()?.matches ? 'dark' : 'light'}
      defaultDensity="compact"
    >
      <Suspense
        fallback={<div className="min-h-screen overflow-hidden bg-[var(--nimi-surface-canvas)]" />}
      >
        <App />
      </Suspense>
    </NimiThemeProvider>
  </EntryErrorBoundary>,
);
