import { useAppPreviewLocale } from '../../i18n/app-preview-locale.js';
import { PreviewCredits } from '../demo-third-party-shared.js';

const views = {
  'io.github.nimiplatform.anything-llm': async () => (await import('./research.js')).AnythingLLM,
  'io.github.nimiplatform.chatbox': async () => (await import('./chats.js')).Chatbox,
  'io.github.nimiplatform.data-formulator': async () => (await import('./workspace.js')).DataFormulator,
  'ai.nimi.dsh': async () => (await import('./workspace.js')).Dsh,
  'io.github.nimiplatform.deer-flow': async () => (await import('./research.js')).DeerFlow,
  'io.github.nimiplatform.nextchat': async () => (await import('./chats.js')).NextChat,
  'io.github.nimiplatform.note-gen': async () => (await import('./writing.js')).NoteGen,
  'io.github.nimiplatform.paperless-ai': async () => (await import('./writing.js')).Paperless,
  'io.github.nimiplatform.prompt-optimizer': async () => (await import('./writing.js')).PromptOptimizer,
  'io.github.nimiplatform.weknora': async () => (await import('./research.js')).WeKnora,
};

export async function loadKnowledgePreview(appId: keyof typeof views) {
  const View = await views[appId]();
  return function KnowledgePreview() {
    const { previewLocale, previewLang } = useAppPreviewLocale();
    return (
      <div className="kp" lang={previewLang}>
        <View t={(en, zh) => previewLocale === 'zh' ? zh : en} />
        <div className="kp-notice">
          <span>{previewLocale === 'zh'
            ? '本地示例 · 不调用模型，不读写文件'
            : 'Local example · No model calls or file access'}</span>
          <PreviewCredits />
        </div>
      </div>
    );
  };
}
