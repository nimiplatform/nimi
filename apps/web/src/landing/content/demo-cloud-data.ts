import { listNimiRuntimeConnectorAuthOptionsForProvider, nimiRuntimeConfigConnectorVendorLabel, providerToNimiRuntimeConnectorVendor } from '@nimiplatform/sdk/runtime';
import type { ProviderCatalogEntry } from '@nimiplatform/sdk/runtime/wire-types';
import { ADMITTED_PROVIDERS, PROVIDER_CAPABILITIES, type AdmittedCapability, type AdmittedInventoryMode } from '../generated/index.js';
import { cloudModelCatalog, type DemoCloudModel } from '../generated/cloud-model-catalog.js';
import type { LandingLocale } from '../i18n/locale.js';
import { isLocalOnly, previewApps } from './preview-apps.js';
import { CAPABILITY_LABELS } from '../../pages/informational-content.js';
import type { HeroDemo } from './landing-content.js';

export type CloudText = (zh: string, en: string) => string;
export type CloudProvider = Pick<ProviderCatalogEntry,
  'provider' | 'defaultEndpoint' | 'requiresExplicitEndpoint' | 'runtimePlane'
  | 'executionModule' | 'managedSupported' | 'inlineSupported'
> & { name: string; inventoryMode: AdmittedInventoryMode };
export type DemoConnection = {
  id: string; provider: string; name: string; endpoint: string; auth: string;
  status: 'checked' | 'unchecked' | 'credential';
};
export type CloudUse = { owner: string; capability: string; connectionId: string; model: string };
export type CloudExample = { connections: DemoConnection[]; uses: CloudUse[]; drafts: Record<string, CloudUse> };
export type { DemoCloudModel };

const capabilities = new Map(PROVIDER_CAPABILITIES.map(row => [row.provider, row]));
export const cloudProviders: CloudProvider[] = ADMITTED_PROVIDERS.flatMap(row => {
  const cap = capabilities.get(row.provider);
  if (!cap?.managedConnectorSupported || cap.runtimePlane !== 'remote') return [];
  return [{
    provider: row.provider, name: nimiRuntimeConfigConnectorVendorLabel(providerToNimiRuntimeConnectorVendor(row.provider)),
    defaultEndpoint: row.defaultEndpoint ?? '', requiresExplicitEndpoint: row.requiresExplicitEndpoint,
    runtimePlane: cap.runtimePlane, executionModule: cap.executionModule, managedSupported: cap.managedConnectorSupported,
    inventoryMode: row.inventoryMode, inlineSupported: cap.inlineSupported,
  }];
}).sort((a, b) => a.name.localeCompare(b.name));

export function providerFor(id: string) {
  return cloudProviders.find(provider => provider.provider === id)!;
}
export function authOptions(id: string) {
  return listNimiRuntimeConnectorAuthOptionsForProvider(id, cloudProviders);
}
export function modelsFor(id: string): readonly DemoCloudModel[] {
  return cloudModelCatalog[id] ?? [];
}
export const capabilityLabels: Readonly<Record<LandingLocale, Readonly<Record<AdmittedCapability, string>>>> = {
  en: {
    'audio.separate': 'Audio stem separation',
    'audio.sound_effect.generate': 'Sound effects',
    'audio.synthesize': 'Speech synthesis',
    'audio.transcribe': 'Speech transcription',
    'audio.voice.convert': 'Singing & voice conversion',
    'image.generate': 'Image generation',
    'image.normal_map': 'Material normal map',
    'image.upscale': 'Image super-resolution',
    'music.generate': 'Music generation',
    'music.transcribe': 'Music transcription',
    'realtime.interact': 'Realtime multimodal',
    'text.decide': 'Structured decisions',
    'text.embed': 'Text embeddings',
    'text.generate': 'Text generation',
    'text.rerank': 'Document reranking',
    'video.generate': 'Video generation',
    'video.portrait.animate': 'Portrait animation',
    'video.transform': 'Video transformation',
    'video.upscale': 'Temporal video upscale',
    'vision.hand_landmarks': 'Hand landmarks',
    'vision.locate': 'Visual grounding',
    'voice.create': 'Voice creation',
    'world.generate': 'World generation',
  },
  zh: {
    'audio.separate': '音轨分离',
    'audio.sound_effect.generate': '音效生成',
    'audio.synthesize': '语音合成',
    'audio.transcribe': '语音转写',
    'audio.voice.convert': '歌声与音色转换',
    'image.generate': '图像生成',
    'image.normal_map': '材质法线图',
    'image.upscale': '图像超分修复',
    'music.generate': '音乐生成',
    'music.transcribe': '音乐扒谱与制谱',
    'realtime.interact': '实时多模态交互',
    'text.decide': '结构化决策',
    'text.embed': '文本嵌入',
    'text.generate': '文本生成',
    'text.rerank': '文档重排序',
    'video.generate': '视频生成',
    'video.portrait.animate': '人像驱动',
    'video.transform': '视频变换',
    'video.upscale': '视频时序超分',
    'vision.hand_landmarks': '手部关键点',
    'vision.locate': '视觉定位',
    'voice.create': '音色创建',
    'world.generate': '世界生成',
  },
};

export function capabilityLabel(capability: string, demo: HeroDemo) {
  const locale = demo.appPreview.locale;
  return demo.home.capabilities.find(item => item.id === capability)?.label
    ?? (capabilityLabels[locale] as Readonly<Record<string, string>>)[capability]
    ?? CAPABILITY_LABELS[locale][capability]
    ?? capability;
}
export function endpointHost(value: string) {
  try { return new URL(value).host; } catch { return value; }
}
export function ownerOptions(capability: string, t: CloudText) {
  return [
    ...(capability === 'text.generate' ? [{ id: 'nimi.desktop', name: 'Nimi Chat' }] : []),
    ...previewApps
      .filter(app => app.capabilities.some(key => key === capability) && !isLocalOnly(app.id, capability))
      .map(app => ({ id: app.id, name: t(app.zh[0], app.en[0]) })),
    { id: 'local-agent', name: t('智能体共享配置', 'Shared agent configuration') },
  ];
}

export function cloudSetupTarget(use: CloudUse) {
  return `cloud-setup/${encodeURIComponent(use.owner)}/${encodeURIComponent(use.capability)}`;
}

export function newCloudExample(): CloudExample {
  const connections = ['deepseek', 'dashscope'].flatMap((id): DemoConnection[] => {
    const p = cloudProviders.find(item => item.provider === id);
    return p ? [{ id, provider: id, name: p.name, endpoint: p.defaultEndpoint, auth: 'api_key', status: id === 'deepseek' ? 'checked' : 'unchecked' }] : [];
  });
  const model = modelsFor('deepseek').find(row => row.capabilities.includes('text.generate'));
  const uses = model && connections.some(c => c.id === 'deepseek')
    ? [{ owner: 'nimi.desktop', capability: 'text.generate', connectionId: 'deepseek', model: model.id }] : [];
  return { connections, uses, drafts: {} };
}

/** Illustrative call records, independent of current connection checks and configuration. */
export const cloudCalls = [
  { id: 'a', source: 'Nimi Chat', connectionId: 'deepseek', model: 'deepseek-flash', ageHours: 2, failed: false, input: 320, output: 168 },
  { id: 'b', source: 'ParentOS', connectionId: 'deepseek', model: 'deepseek-v4-pro', ageHours: 5, failed: true, input: null, output: null },
  { id: 'c', source: 'Nimi Chat', connectionId: 'deepseek', model: 'deepseek-flash', ageHours: 49, failed: false, input: 218, output: 124 },
] as const;
