import React from 'react';
import { createRoot } from 'react-dom/client';
import { NimiMotionProvider, NimiThemeProvider } from '@nimiplatform/kit/ui';
import { AccountRouter } from './account-router.js';
import './account-foundation.css';

const darkMode = window.matchMedia('(prefers-color-scheme: dark)');
function subscribeScheme(update: () => void) {
  darkMode.addEventListener('change', update);
  return () => darkMode.removeEventListener('change', update);
}

function AccountRoot() {
  const dark = React.useSyncExternalStore(subscribeScheme, () => darkMode.matches);
  return (
    <NimiThemeProvider scheme={dark ? 'dark' : 'light'}>
      <NimiMotionProvider>
        <AccountRouter />
      </NimiMotionProvider>
    </NimiThemeProvider>
  );
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root mount node');

createRoot(rootElement).render(
  <React.StrictMode>
    <AccountRoot />
  </React.StrictMode>,
);
