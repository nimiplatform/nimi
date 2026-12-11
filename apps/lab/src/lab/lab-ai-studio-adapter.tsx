import { useMemo, type ReactNode } from 'react';
import { hasElectronRuntime, openNimiLocalAppAssetMediaUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import { isLabRemoteRuntime } from '../shell/local-app-runtime-platform.js';
import { openNimiAppAssetMediaUrl as openLabWebAssetMediaUrl } from '@nimiplatform/kit/core/app-asset-media';
import {
  AIStudioHostProvider,
  type AIStudioHostPort,
  type StudioCapabilityRunInput,
  type StudioCapabilityRunResult,
} from '../ai-studio-core/index.js';
import { useLabRendererHost, useLabWebView } from '../renderer/context.js';
import { appTitle } from '../shell/auth/app-identity.js';
import { useTranslation } from '../shell/i18n/index.js';
import {
  loadLabAIConfig,
  subscribeLabAIConfigOwnerRefresh,
} from './lab-ai-config-store.js';
import { createLabRunTargetSummary } from './lab-run-target.js';

let nextLabScopeId = 1;
const labScopeIds = new WeakMap<object, string>();

function labSessionScopeKey(aiConfig: object): string {
  const existing = labScopeIds.get(aiConfig);
  if (existing) return existing;
  const assigned = `lab-ai-config-${nextLabScopeId++}`;
  labScopeIds.set(aiConfig, assigned);
  return assigned;
}

export function LabAIStudioAdapter({ children }: { readonly children: ReactNode }) {
  const rendererHost = useLabRendererHost();
  const webView = useLabWebView();
  const { t, i18n } = useTranslation();
  const sessionScopeKey = labSessionScopeKey(rendererHost.sdk.aiConfig);
  const value = useMemo<AIStudioHostPort>(() => ({
    appTitle,
    translate: (key, values) => t(key, values),
    locale: i18n.language,
    sessionScopeKey,
    webViewKey: webView.viewKey,
    transportConnected: webView.connected,
    clock: { now: () => rendererHost.clock.now() },
    app: {
      projection: {
        assetExportAction: () => isLabRemoteRuntime() ? 'download' : 'reveal',
        promptDraft: (key, enabled) => rendererHost.app.projection.promptDraft(key, enabled),
        projectRunTarget: (input) => createLabRunTargetSummary({
            capability: input.capability,
            runtime: input.runtime,
            config: input.config,
            configState: input.configState,
            configError: input.configError,
            standaloneViewerAvailable: hasElectronRuntime(),
          }),
        runStatusLabel: (status) => t({
          ready: 'StudioShell.runStatusReady',
          unavailable: 'StudioShell.runStatusUnavailable',
          failed: 'StudioShell.runStatusFailed',
          canceled: 'StudioShell.runStatusCanceled',
          'timed-out': 'StudioShell.runStatusTimedOut',
          'local-fixture': 'StudioShell.runStatusLocalFixture',
        }[status] ?? status),
      },
      events: {
        subscribeAIConfigRefresh: (listener) => subscribeLabAIConfigOwnerRefresh(listener, window, document),
      },
      commands: {
        savePromptDraft: (key, prompt, enabled) => rendererHost.app.commands.savePromptDraft(key, prompt, enabled),
        copyText: (text) => rendererHost.app.commands.copyText(text),
        exportText: (input) => rendererHost.app.commands.exportText(input),
        exportAsset: (relativePath) => rendererHost.app.commands.exportAsset(relativePath),
        openAssetMediaUrl: (relativePath, signal) => isLabRemoteRuntime()
          ? openLabWebAssetMediaUrl(rendererHost.sdk.storage.assets, relativePath, signal)
          : openNimiLocalAppAssetMediaUrl(relativePath),
      },
    },
    sdk: {
      runCapability: (input: StudioCapabilityRunInput): Promise<StudioCapabilityRunResult> => rendererHost.sdk.runCapability(input),
      deleteLocalAppVoiceAsset: (voiceAssetId) => rendererHost.sdk.deleteLocalAppVoiceAsset(voiceAssetId),
      listLocalAppVoiceAssets: () => rendererHost.sdk.listLocalAppVoiceAssets(),
      uploadLocalAppArtifactStream: (input) => rendererHost.sdk.uploadLocalAppArtifactStream(input),
      uploadLocalAppArtifact: (input) => rendererHost.sdk.uploadLocalAppArtifact(input),
      assets: rendererHost.sdk.storage.assets,
      storage: rendererHost.sdk.localAppClient.storage,
      aiConfig: {
        getSnapshot: () => loadLabAIConfig(rendererHost.sdk.aiConfig),
        get: async () => (await loadLabAIConfig(rendererHost.sdk.aiConfig)).config,
      },
    },
  }), [i18n.language, rendererHost, sessionScopeKey, t, webView.connected, webView.viewKey]);
  return <AIStudioHostProvider value={value}>{children}</AIStudioHostProvider>;
}
