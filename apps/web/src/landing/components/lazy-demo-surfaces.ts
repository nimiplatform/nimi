import { lazy } from 'react';

// The overview, Story chapters and App previews reuse these modules. Wait for
// each surface's CSS before showing it, except when rendering outside a browser.
export const DemoAppsSurface = lazy(async () => ({ default: (await import('./demo-apps.js')).DemoAppsSurface }));
export const DemoAppsWorkspace = lazy(async () => ({ default: (await import('./demo-apps.js')).DemoAppsWorkspace }));
export const DemoRuntimeSurface = lazy(async () => ({ default: (await import('./demo-runtime.js')).DemoRuntimeSurface }));

const loadCloudStyles = () => typeof document !== 'undefined' && import('../demo-cloud.css');

export const DemoCloudSurface = lazy(async () => {
  const [module] = await Promise.all([import('./demo-cloud.js'), loadCloudStyles()]);
  return { default: module.DemoCloudSurface };
});

export const DemoCloudSetup = lazy(async () => {
  const [module] = await Promise.all([import('./demo-cloud-setup.js'), loadCloudStyles()]);
  return { default: module.DemoCloudSetup };
});

export const DemoZhiyuPreview = lazy(async () => {
  const [module] = await Promise.all([
    import('./demo-zhiyu-preview.js'),
    typeof document !== 'undefined' && import('../demo-zhiyu.css'),
  ]);
  return { default: module.DemoZhiyuPreview };
});

export const DemoSessionChat = lazy(async () => {
  const [module] = await Promise.all([
    import('./demo-chat.js'),
    typeof document !== 'undefined' && import('../demo-chat.css'),
  ]);
  return { default: module.DemoSessionChat };
});

export const DemoExploreSurface = lazy(async () => {
  const [module] = await Promise.all([
    import('./demo-explore.js'),
    typeof document !== 'undefined' && import('../demo-explore.css'),
  ]);
  return { default: module.DemoExploreSurface };
});

export const DemoIntegrationsSurface = lazy(async () => ({ default: (await import('./demo-connections.js')).DemoIntegrationsSurface }));
export const DemoDownloadsSurface = lazy(async () => ({ default: (await import('./demo-system.js')).DemoDownloadsSurface }));
export const DemoDiagnosticsSurface = lazy(async () => ({ default: (await import('./demo-system.js')).DemoDiagnosticsSurface }));
export const DemoSettingsSurface = lazy(async () => ({ default: (await import('./demo-settings.js')).DemoSettingsSurface }));
