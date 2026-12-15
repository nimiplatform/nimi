import type { ComponentType } from 'react';
import type { HeroDemoAppPreview } from '../content/landing-content.js';
import type { RemainingAppPreviewContent, RemainingPreviewMeta } from '../content/landing-content.remaining-apps.js';
import type { PreviewScreen } from '../content/demo-navigation.js';
import type { previewApps } from '../content/preview-apps.js';
import { createPreviewTranslate, type PreviewTranslate } from '../i18n/preview-messages.js';
import { loadCreativePreview } from './creative-previews/index.js';
import { loadKnowledgePreview } from './knowledge-previews/index.js';
import { loadWorkspacePreview } from './workspace-previews/index.js';

export type DeferredApp = Exclude<(typeof previewApps)[number], { id: 'nimi.zhiyu' | 'nimi.utopia' }>;
type ViewProps = { screen: PreviewScreen; guiding: boolean };
type Messages = HeroDemoAppPreview['messages'];
export type LoadedPreview = { View: ComponentType<ViewProps>; messages: Messages };

type PreviewModules<T> = {
  component: () => Promise<ComponentType<{ content: T } & ViewProps>>;
  en: () => Promise<Messages>;
  zh: () => Promise<Messages>;
};

function individualPreview<T>(modules: PreviewModules<T> & {
  select: (preview: HeroDemoAppPreview) => T | undefined;
  factory: () => Promise<(t: PreviewTranslate) => T>;
  styles: () => Promise<unknown>;
}) {
  async function loadContent(preview: HeroDemoAppPreview) {
    // Full landing content already owns its localized examples and dictionary.
    const supplied = modules.select(preview);
    if (supplied !== undefined) return { content: supplied, messages: preview.messages };
    const [create, copy] = await Promise.all([modules.factory(), modules[preview.locale]()]);
    const messages = { ...preview.messages, ...copy };
    return { content: create(createPreviewTranslate(messages)), messages };
  }

  return async (preview: HeroDemoAppPreview): Promise<LoadedPreview> => {
    const [App, { content, messages }] = await Promise.all([
      modules.component(),
      loadContent(preview),
      typeof document !== 'undefined' && modules.styles(),
    ]);
    return { messages, View: props => <App content={content} {...props} /> };
  };
}

const thirdPartyStyles = () => import('../demo-third-party.css');

function remainingPreview(key: keyof RemainingAppPreviewContent, modules: PreviewModules<RemainingPreviewMeta>) {
  return individualPreview({
    ...modules,
    select: preview => preview.remainingApps?.[key],
    styles: () => Promise.all([thirdPartyStyles(), import('../demo-remaining-apps.css')]),
    factory: async () => (await import('../content/landing-content.remaining-apps.js')).remainingPreviewFactories[key],
  });
}

const individualPreviews = {
  'nimi.shijing': individualPreview({
    select: preview => preview.shijing,
    styles: () => import('../demo-shijing.css'),
    factory: async () => (await import('../content/landing-content.shijing.js')).createShijingPreviewContent,
    component: async () => (await import('./demo-shijing-preview.js')).DemoShijingPreview,
    en: async () => (await import('../content/app-preview-copy/shijing.en.js')).shijingMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/shijing.zh.js')).shijingMessagesZh,
  }),
  'nimi.parentos': individualPreview({
    select: preview => preview.parentos,
    styles: () => import('../demo-parentos.css'),
    factory: async () => (await import('../content/landing-content.parentos.js')).createParentosPreviewContent,
    component: async () => {
      const { DemoParentosPreview } = await import('./demo-parentos-preview.js');
      return ({ content, screen, guiding }) => (
        <DemoParentosPreview content={content} guiding={guiding}
          journalView={screen === 'journal' || screen === 'keepsakes' ? screen : undefined} />
      );
    },
    en: async () => (await import('../content/app-preview-copy/parentos.en.js')).parentosMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/parentos.zh.js')).parentosMessagesZh,
  }),
  'nimi.storybook': individualPreview({
    select: preview => preview.storybook,
    styles: () => import('../demo-storybook.css'),
    factory: async () => (await import('../content/landing-content.storybook.js')).createStorybookPreviewContent,
    component: async () => (await import('./demo-storybook-preview.js')).DemoStorybookPreview,
    en: async () => (await import('../content/app-preview-copy/storybook.en.js')).storybookMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/storybook.zh.js')).storybookMessagesZh,
  }),
  'nimi.odd-bureau': individualPreview({
    select: preview => preview.oddBureau,
    styles: () => import('../demo-odd-bureau.css'),
    factory: async () => (await import('../content/landing-content.odd-bureau.js')).createOddBureauPreviewContent,
    component: async () => (await import('./demo-odd-bureau-preview.js')).DemoOddBureauPreview,
    en: async () => (await import('../content/app-preview-copy/oddBureau.en.js')).oddBureauMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/oddBureau.zh.js')).oddBureauMessagesZh,
  }),
  'io.github.nimiplatform.jev-search': individualPreview({
    select: preview => preview.jevSearch,
    styles: thirdPartyStyles,
    factory: async () => (await import('../content/landing-content.third-party.js')).createJevSearchPreviewContent,
    component: async () => (await import('./demo-jev-search-preview.js')).DemoJevSearchPreview,
    en: async () => (await import('../content/app-preview-copy/jevSearch.en.js')).jevSearchMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/jevSearch.zh.js')).jevSearchMessagesZh,
  }),
  'io.github.nimiplatform.jev-ultrafast': individualPreview({
    select: preview => preview.jevUltrafast,
    styles: thirdPartyStyles,
    factory: async () => (await import('../content/landing-content.third-party.js')).createJevUltrafastPreviewContent,
    component: async () => (await import('./demo-jev-ultrafast-preview.js')).DemoJevUltrafastPreview,
    en: async () => (await import('../content/app-preview-copy/jevUltrafast.en.js')).jevUltrafastMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/jevUltrafast.zh.js')).jevUltrafastMessagesZh,
  }),
  'moneyprinterturbo.studio': individualPreview({
    select: preview => preview.moneyPrinter,
    styles: thirdPartyStyles,
    factory: async () => (await import('../content/landing-content.third-party.js')).createMoneyPrinterPreviewContent,
    component: async () => (await import('./demo-moneyprinter-preview.js')).DemoMoneyPrinterPreview,
    en: async () => (await import('../content/app-preview-copy/moneyPrinter.en.js')).moneyPrinterMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/moneyPrinter.zh.js')).moneyPrinterMessagesZh,
  }),
  'ai.nimi.openwhispr': individualPreview({
    select: preview => preview.openwhispr,
    styles: thirdPartyStyles,
    factory: async () => (await import('../content/landing-content.third-party.js')).createOpenwhisprPreviewContent,
    component: async () => (await import('./demo-openwhispr-preview.js')).DemoOpenwhisprPreview,
    en: async () => (await import('../content/app-preview-copy/openwhispr.en.js')).openwhisprMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/openwhispr.zh.js')).openwhisprMessagesZh,
  }),
  'ai.nimi.videolingo': individualPreview({
    select: preview => preview.videoLingo,
    styles: thirdPartyStyles,
    factory: async () => (await import('../content/landing-content.third-party.js')).createVideoLingoPreviewContent,
    component: async () => (await import('./demo-videolingo-preview.js')).DemoVideoLingoPreview,
    en: async () => (await import('../content/app-preview-copy/videoLingo.en.js')).videoLingoMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/videoLingo.zh.js')).videoLingoMessagesZh,
  }),
  'nimiplatform.voicestudio': individualPreview({
    select: preview => preview.voiceStudio,
    styles: thirdPartyStyles,
    factory: async () => (await import('../content/landing-content.third-party.js')).createVoiceStudioPreviewContent,
    component: async () => (await import('./demo-voicestudio-preview.js')).DemoVoiceStudioPreview,
    en: async () => (await import('../content/app-preview-copy/voiceStudio.en.js')).voiceStudioMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/voiceStudio.zh.js')).voiceStudioMessagesZh,
  }),
  'nimi.inscape': remainingPreview('inscape', {
    component: async () => (await import('./demo-inscape-preview.js')).DemoInscapePreview,
    en: async () => (await import('../content/app-preview-copy/inscape.en.js')).inscapeMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/inscape.zh.js')).inscapeMessagesZh,
  }),
  'nimi.overtone': remainingPreview('overtone', {
    component: async () => (await import('./demo-overtone-preview.js')).DemoOvertonePreview,
    en: async () => (await import('../content/app-preview-copy/overtone.en.js')).overtoneMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/overtone.zh.js')).overtoneMessagesZh,
  }),
  'nimi.polyagent': remainingPreview('polyagent', {
    component: async () => (await import('./demo-polyagent-preview.js')).DemoPolyagentPreview,
    en: async () => (await import('../content/app-preview-copy/polyagent.en.js')).polyagentMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/polyagent.zh.js')).polyagentMessagesZh,
  }),
  'nimi.realm-persona-studio': remainingPreview('persona', {
    component: async () => (await import('./demo-realm-persona-preview.js')).DemoRealmPersonaPreview,
    en: async () => (await import('../content/app-preview-copy/realmPersona.en.js')).realmPersonaMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/realmPersona.zh.js')).realmPersonaMessagesZh,
  }),
  'nimi.realm-world-studio': remainingPreview('world', {
    component: async () => (await import('./demo-realm-world-preview.js')).DemoRealmWorldPreview,
    en: async () => (await import('../content/app-preview-copy/realmWorld.en.js')).realmWorldMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/realmWorld.zh.js')).realmWorldMessagesZh,
  }),
  'org.nimiplatform.deeptutor': remainingPreview('deeptutor', {
    component: async () => (await import('./demo-deeptutor-preview.js')).DemoDeepTutorPreview,
    en: async () => (await import('../content/app-preview-copy/deeptutor.en.js')).deeptutorMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/deeptutor.zh.js')).deeptutorMessagesZh,
  }),
  'openmontage.studio': remainingPreview('openmontage', {
    component: async () => (await import('./demo-openmontage-preview.js')).DemoOpenMontagePreview,
    en: async () => (await import('../content/app-preview-copy/openmontage.en.js')).openmontageMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/openmontage.zh.js')).openmontageMessagesZh,
  }),
  'org.nimiplatform.sillytavern': remainingPreview('sillytavern', {
    component: async () => (await import('./demo-sillytavern-preview.js')).DemoSillyTavernPreview,
    en: async () => (await import('../content/app-preview-copy/sillytavern.en.js')).sillytavernMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/sillytavern.zh.js')).sillytavernMessagesZh,
  }),
  'nimiplatform.vane': remainingPreview('vane', {
    component: async () => (await import('./demo-vane-preview.js')).DemoVanePreview,
    en: async () => (await import('../content/app-preview-copy/vane.en.js')).vaneMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/vane.zh.js')).vaneMessagesZh,
  }),
  'io.github.nimiplatform.next-ai-draw-io': remainingPreview('drawio', {
    component: async () => (await import('./demo-drawio-preview.js')).DemoDrawioPreview,
    en: async () => (await import('../content/app-preview-copy/drawio.en.js')).drawioMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/drawio.zh.js')).drawioMessagesZh,
  }),
  'io.github.nimiplatform.open-notebook': remainingPreview('notebook', {
    component: async () => (await import('./demo-open-notebook-preview.js')).DemoOpenNotebookPreview,
    en: async () => (await import('../content/app-preview-copy/openNotebook.en.js')).openNotebookMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/openNotebook.zh.js')).openNotebookMessagesZh,
  }),
  'io.github.nimiplatform.presenton': remainingPreview('presenton', {
    component: async () => (await import('./demo-presenton-preview.js')).DemoPresentonPreview,
    en: async () => (await import('../content/app-preview-copy/presenton.en.js')).presentonMessagesEn,
    zh: async () => (await import('../content/app-preview-copy/presenton.zh.js')).presentonMessagesZh,
  }),
};

const groupStyles = {
  creative: () => import('../demo-creative.css'),
  knowledge: () => import('../demo-knowledge.css'),
  workspace: () => import('../demo-workspace.css'),
};

export async function loadAppPreview(app: DeferredApp, preview: HeroDemoAppPreview): Promise<LoadedPreview> {
  if (app.preview === 'individual') return individualPreviews[app.id](preview);
  const [View] = await Promise.all([
    app.preview === 'creative' ? loadCreativePreview(app.id)
      : app.preview === 'knowledge' ? loadKnowledgePreview(app.id)
      : loadWorkspacePreview(app.id),
    typeof document !== 'undefined' && groupStyles[app.preview](),
  ]);
  return { View, messages: preview.messages };
}
