import { Suspense, lazy, useEffect, useRef, useState, type RefObject } from 'react';
import {
  createBrowserRouter,
  createRoutesFromElements,
  Link,
  Outlet,
  Route,
  RouterProvider,
  ScrollRestoration,
  useLocation,
} from 'react-router-dom';

import { initialPublicPageLocale } from './shared/locale.js';
import { useWebLocaleSync } from './shared/use-page-locale.js';

const accountLoadingShell = <div className="public-route-loading-shell" aria-busy="true" />;

export const WebAccountPage = lazy(async () => {
  const [{ initializeWebAccountI18n }, module] = await Promise.all([
    import('./auth/i18n.js'),
    import('./auth/web-account-page.js'),
  ]);
  await initializeWebAccountI18n().catch(() => undefined);
  return { default: module.WebAccountPage };
});
export const AccountRecoveryPage = lazy(async () => {
  const [{ initializeWebAccountI18n }, module] = await Promise.all([
    import('./auth/i18n.js'),
    import('./auth/account-recovery-page.js'),
  ]);
  await initializeWebAccountI18n().catch(() => undefined);
  return { default: module.AccountRecoveryPage };
});
export const AccountManagementPage = lazy(async () => {
  const [{ initializeWebAccountI18n }, module] = await Promise.all([
    import('./auth/i18n.js'),
    import('./auth/account-management-page.js'),
  ]);
  await initializeWebAccountI18n().catch(() => undefined);
  return { default: module.AccountManagementPage };
});
export const ProviderLinkCallbackPage = lazy(async () => {
  const [{ initializeWebAccountI18n }, module] = await Promise.all([
    import('./auth/i18n.js'),
    import('./auth/provider-link-callback-page.js'),
  ]);
  await initializeWebAccountI18n().catch(() => undefined);
  return { default: module.ProviderLinkCallbackPage };
});

type AccountConfirmation = { loginLocationKey: string; account: Record<string, unknown> };
export type AccountRouteContext = RefObject<AccountConfirmation | null>;

export function AccountRoutes() {
  // The just-confirmed account crosses an SPA navigation in memory only.
  const confirmation = useRef<AccountConfirmation | null>(null);
  return <Outlet context={confirmation} />;
}

export function AccountErrorFallback() {
  const locale = initialPublicPageLocale();
  const isZh = locale === 'zh';
  return (
    <main className="web-account-status" role="alert">
      <img src="/logo.svg" width={44} height={44} alt="Nimi" />
      <h1>{isZh ? '页面暂时无法加载' : 'This page is temporarily unavailable'}</h1>
      <div className="web-account-session-actions">
        <button type="button" className="story-button" onClick={() => window.location.reload()}>
          {isZh ? '重新加载' : 'Reload'}
        </button>
        <Link reloadDocument to={`/?lang=${locale}`}>{isZh ? '返回官网首页' : 'Back to overview'}</Link>
      </div>
    </main>
  );
}

function ExternalPublicRouteHandoff() {
  const location = useLocation();
  useEffect(() => {
    const target = `${location.pathname}${location.search}${location.hash}`;
    window.location.replace(target || '/');
  }, [location.hash, location.pathname, location.search]);
  return accountLoadingShell;
}

function AccountRootLayout() {
  useWebLocaleSync();
  return (
    <>
      <ScrollRestoration />
      <Outlet />
    </>
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005a
export function AccountRouter() {
  const [router] = useState(() =>
    createBrowserRouter(
      createRoutesFromElements(
        <Route element={<AccountRootLayout />} errorElement={<AccountErrorFallback />} hydrateFallbackElement={accountLoadingShell}>
          <Route element={<AccountRoutes />}>
            <Route path="/login" element={<WebAccountPage />} />
            <Route path="/register" element={<WebAccountPage />} />
            <Route path="/account/recovery" element={<AccountRecoveryPage />} />
            <Route path="/account/2fa" element={<WebAccountPage />} />
            <Route
              path="/account/*"
              element={<AccountManagementPage />}
              errorElement={<AccountErrorFallback />}
            />
            <Route path="/account/oauth/callback" element={<ProviderLinkCallbackPage />} />
          </Route>
          <Route path="*" element={<ExternalPublicRouteHandoff />} />
        </Route>,
      ),
    ),
  );
  return (
    <Suspense fallback={accountLoadingShell}>
      <RouterProvider router={router} />
    </Suspense>
  );
}
