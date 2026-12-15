import { useAppPreviewLocale } from '../../i18n/app-preview-locale.js';

const views = {
  'io.github.nimiplatform.ai-pose-gallery-zh': async () => (await import('./characters.js')).Atlas,
  'io.github.nimiplatform.airi': async () => (await import('./characters.js')).Airi,
  'io.github.nimiplatform.bolt-diy': async () => (await import('./coding.js')).Bolt,
  'io.github.nimiplatform.dyad': async () => (await import('./coding.js')).Dyad,
  'io.github.nimiplatform.open-design': async () => (await import('./design.js')).OpenDesign,
  'io.github.nimiplatform.open-pencil': async () => (await import('./design.js')).OpenPencil,
  'io.github.nimiplatform.opencut': async () => (await import('./video.js')).OpenCut,
  'io.github.nimiplatform.screenshot-to-code': async () => (await import('./coding.js')).ScreenshotToCode,
  'io.github.nimiplatform.shinsekai': async () => (await import('./characters.js')).Shinsekai,
  'io.github.nimiplatform.toonflow-app': async () => (await import('./video.js')).Toonflow,
};

export async function loadCreativePreview(appId: keyof typeof views) {
  const View = await views[appId]();
  return function CreativePreview() {
    const { previewLocale } = useAppPreviewLocale();
    return <View zh={previewLocale === 'zh'} />;
  };
}
