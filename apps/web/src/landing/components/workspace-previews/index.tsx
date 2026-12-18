import { useAppPreviewLocale } from '../../i18n/app-preview-locale.js';

const views = {
  'nimi.harness': async () => (await import('./developer.js')).Harness,
  'nimi.lab': async () => (await import('./developer.js')).Lab,
  'nimi.stage': async () => (await import('./performance.js')).Stage,
  'ai.nimi.desktop-avatar': async () => (await import('./performance.js')).Avatar,
  'langcore-live2d-studio': async () => (await import('./performance.js')).LangCore,
  'io.github.nimiplatform.mealie': async () => (await import('./personal.js')).Mealie,
  'io.github.nimiplatform.meetily': async () => (await import('./personal.js')).Meetily,
  'io.github.nimiplatform.readest': async () => (await import('./personal.js')).Readest,
  'io.github.nimiplatform.pdfmathtranslate': async () => (await import('./documents.js')).Paper,
  'io.github.nimiplatform.reactive-resume': async () => (await import('./documents.js')).ReactiveResume,
  'io.github.nimiplatform.resume-matcher': async () => (await import('./documents.js')).ResumeMatcher,
};

export async function loadWorkspacePreview(appId: keyof typeof views) {
  const View = await views[appId]();
  return function WorkspacePreview() {
    const { previewLocale } = useAppPreviewLocale();
    const zh = previewLocale === 'zh';
    return <div className="demo-workspace">
      <View zh={zh} />
      <footer>
        {zh ? '本地示例 · 不调用模型或读写文件' : 'Local example · No model calls or file access'}
        <a href="/demo/third-party-NOTICES.txt" target="_blank" rel="noreferrer">{zh ? '来源与许可' : 'Credits'}</a>
      </footer>
    </div>;
  };
}
