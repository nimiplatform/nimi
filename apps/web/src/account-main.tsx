import React from 'react';
import { createRoot } from 'react-dom/client';
import { NimiMotionProvider } from '@nimiplatform/kit/ui';
import { AccountRouter } from './account-router.js';
import { syncSystemWebColorScheme } from './theme-scheme.js';
import './account-foundation.css';

syncSystemWebColorScheme();

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root mount node');

createRoot(rootElement).render(
  <React.StrictMode>
    <NimiMotionProvider>
      <AccountRouter />
    </NimiMotionProvider>
  </React.StrictMode>,
);
