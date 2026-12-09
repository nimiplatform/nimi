/// <reference types="vite/client" />
import React from 'react';
import { createRoot } from 'react-dom/client';
import { NimiMotionProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { createNimiRendererHostBinding, createNimiRendererThemeController, type NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import '../styles.css';
import './styles.css';
import { getCurrentLocale } from '../shell/i18n/index.js';
import { installDocumentLangSync } from '../shell/i18n/document-lang.js';
import { LabThemeProvider, resolveLabInitialThemeSnapshot } from '../shell/theme.js';
import { setLabRemoteRuntime } from '../shell/local-app-runtime-platform.js';
import { LabWebApp } from './app.js';

// The browser never installs the native shell bridge or constructs a local Host.
setLabRemoteRuntime(null);
const errors = [
  'VITE_NIMI_LAB_WEB_CLIENT_ID',
  'VITE_NIMI_REALM_ENVIRONMENT_ID',
  'VITE_NIMI_OFFICIAL_WEB_URL',
].filter(key => !import.meta.env[key]);
if (window.location.protocol !== 'https:') errors.push('HTTPS');
const disposeLanguage = installDocumentLangSync();
const root = document.getElementById('root')!;
root.classList.add('nimi-workbench-host');
const overlays = document.createElement('div'); document.body.append(overlays);
const themeController = createNimiRendererThemeController(resolveLabInitialThemeSnapshot());
const rendererHost = createNimiRendererHostBinding<NimiRendererHostMethodMap>({
  opaqueScopePrefix: 'lab-web-renderer', declaredMethods: [], capabilities: [],
  localization: getCurrentLocale() === 'zh' ? { locale: 'zh-CN', language: 'zh', direction: 'ltr' } : { locale: 'en-US', language: 'en', direction: 'ltr' },
  targets: { renderer: root, overlay: overlays }, theme: themeController,
  operations: { invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
  overlays: { target: overlays, acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
  surfaceLifecycle: { reportReadyCandidate: () => undefined },
});
const reactRoot = createRoot(root);
reactRoot.render(
  <React.StrictMode>
    <LabThemeProvider onThemeSnapshotChange={themeController.setSnapshot}>
      <NimiMotionProvider>
        <TooltipProvider>
          <LabWebApp rendererHost={rendererHost} configurationErrors={errors} />
        </TooltipProvider>
      </NimiMotionProvider>
    </LabThemeProvider>
  </React.StrictMode>,
);
if (import.meta.hot) import.meta.hot.dispose(() => { reactRoot.unmount(); overlays.remove(); disposeLanguage(); });
