import { Suspense, lazy, useState } from 'react';
import {
  createBrowserRouter,
  createRoutesFromElements,
  Outlet,
  Route,
  RouterProvider,
  ScrollRestoration,
} from 'react-router-dom';

import { useWebLocaleSync } from './shared/use-page-locale.js';
import {
  AccountErrorFallback,
  AccountManagementPage,
  AccountRecoveryPage,
  AccountRoutes,
  ProviderLinkCallbackPage,
  WebAccountPage,
  type AccountRouteContext,
} from './account-router.js';

export type { AccountRouteContext };

const loadLanding = async () => ({ Component: (await import('./landing/App.js')).App });
const loadingShell = <div className="public-route-loading-shell" aria-busy="true" />;
const StaticPage = lazy(async () => ({
  default: (await import('./pages/static-page.js')).StaticPage,
}));
const PlatformPage = lazy(async () => ({
  default: (await import('./pages/platform-page.js')).PlatformPage,
}));
const DevelopersPage = lazy(async () => {
  const [page] = await Promise.all([
    import('./pages/developers-page.js'),
    import('./pages/developers-story.css'),
  ]);
  return { default: page.DevelopersPage };
});
const PublicNotFoundPage = lazy(async () => ({
  default: (await import('./pages/public-site-shell.js')).PublicNotFoundPage,
}));
const PublicRouteErrorBoundary = lazy(async () => ({
  default: (await import('./pages/public-site-shell.js')).PublicRouteErrorBoundary,
}));

function SharedRouteErrorElement() {
  return (
    <Suspense fallback={<AccountErrorFallback />}>
      <PublicRouteErrorBoundary />
    </Suspense>
  );
}

function RootRouteLayout() {
  useWebLocaleSync();
  return (
    <>
      <ScrollRestoration />
      <Outlet />
    </>
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005a
export function SiteRouter() {
  const [router] = useState(() =>
    createBrowserRouter(
      createRoutesFromElements(
        <Route element={<RootRouteLayout />} errorElement={<SharedRouteErrorElement />} hydrateFallbackElement={loadingShell}>
          <Route path="/" lazy={loadLanding} />
          <Route path="/index.html" lazy={loadLanding} />
          <Route element={<AccountRoutes />}>
            <Route path="/login" element={<WebAccountPage />} />
            <Route path="/register" element={<WebAccountPage />} />
            <Route path="/account/recovery" element={<AccountRecoveryPage />} />
            <Route path="/account/2fa" element={<WebAccountPage />} />
            <Route
              path="/account/*"
              element={<AccountManagementPage />}
              errorElement={<SharedRouteErrorElement />}
            />
            <Route path="/account/oauth/callback" element={<ProviderLinkCallbackPage />} />
          </Route>
          <Route path="/home" element={<StaticPage kind="home" />} />
          <Route path="/home.html" element={<StaticPage kind="home" />} />
          <Route path="/apps" element={<StaticPage kind="apps" />} />
          <Route path="/apps.html" element={<StaticPage kind="apps" />} />
          <Route path="/apps/:slug" element={<StaticPage kind="apps" />} />
          <Route path="/platform" element={<PlatformPage />} />
          <Route path="/platform.html" element={<PlatformPage />} />
          <Route path="/developers" element={<DevelopersPage />} />
          <Route path="/developers.html" element={<DevelopersPage />} />
          <Route path="/download" element={<StaticPage kind="download" />} />
          <Route path="/download.html" element={<StaticPage kind="download" />} />
          <Route path="/code-signing" element={<StaticPage kind="code-signing" />} />
          <Route path="/code-signing.html" element={<StaticPage kind="code-signing" />} />
          <Route path="/privacy" element={<StaticPage kind="privacy" />} />
          <Route path="/terms" element={<StaticPage kind="terms" />} />
          <Route path="*" element={<PublicNotFoundPage />} />
        </Route>,
      ),
    ),
  );
  return (
    <Suspense fallback={loadingShell}>
      <RouterProvider router={router} />
    </Suspense>
  );
}
