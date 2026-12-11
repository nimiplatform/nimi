import type { NimiLocalAppClient } from '@nimiplatform/sdk/app';
import { createContext, useContext, type ReactNode } from 'react';
import type { NimiPortableAppAIConfig, NimiAIConfigSnapshot } from '@nimiplatform/sdk/ai';
import type { StudioCapabilityRunInput, StudioCapabilityRunResult } from './runtime-types.js';
import type { StudioCapabilityDescriptor } from './module-registration.js';
import type { StudioRunTargetSummary } from './history.js';
import type { StudioPromptDraftKey } from './prompt-drafts.js';

type NimiLocalAppArtifactUploadMime = Parameters<NimiLocalAppClient['ai']['artifacts']['upload']>[0]['mimeType'];

export type StudioHostCommandResult<TValue extends object = Record<string, never>> =
  | { readonly ok: true; readonly value?: TValue }
  | { readonly ok: false; readonly error?: unknown };

export type StudioTextExportResult =
  | { readonly ok: true; readonly value: {
      readonly destination: 'runtime-asset';
      readonly filename: string;
      readonly artifactPath: string;
      readonly byteSize: number;
      readonly revealed: boolean;
    } | { readonly destination: 'browser-download'; readonly filename: string; readonly byteSize: number } }
  | { readonly ok: false; readonly error?: unknown };

export type AIStudioHostPort = {
  readonly appTitle: string;
  readonly translate: (key: string, values?: Readonly<Record<string, unknown>>) => string;
  readonly locale: string;
  readonly sessionScopeKey?: string;
  readonly webViewKey?: string;
  readonly transportConnected?: boolean;
  readonly clock: {
    readonly now: () => number;
  };
  readonly app: {
    readonly projection: {
      readonly assetExportAction: () => 'reveal' | 'download';
      readonly promptDraft: (key: StudioPromptDraftKey, enabled: boolean) => Promise<{ readonly prompt: string | null }>;
      readonly projectRunTarget: (input: {
        readonly capability: StudioCapabilityDescriptor;
        readonly runtime: import('./runtime-types.js').StudioRuntimeInspection | null;
        readonly config: NimiPortableAppAIConfig | null;
        readonly configState: 'loading' | 'loaded' | 'failed';
        readonly configError: string | null;
      }) => StudioRunTargetSummary;
      readonly runStatusLabel: (status: string) => string;
    };
    readonly events: {
      readonly subscribeAIConfigRefresh: (listener: () => void) => () => void;
    };
    readonly commands: {
      readonly savePromptDraft: (key: StudioPromptDraftKey, prompt: string, enabled: boolean) => Promise<unknown>;
      readonly copyText: (text: string) => Promise<StudioHostCommandResult<{ readonly copied: boolean }>>;
      readonly exportText: (input: { readonly filename: string; readonly body: string }) => Promise<StudioTextExportResult>;
      readonly exportAsset: (relativePath: string) => Promise<void>;
      readonly openAssetMediaUrl: (relativePath: string, signal?: AbortSignal) => Promise<{
        readonly url: string; readonly revoke: () => Promise<void>;
      }>;
    };
  };
  readonly sdk: {
    readonly runCapability: (input: StudioCapabilityRunInput) => Promise<StudioCapabilityRunResult>;
    readonly deleteLocalAppVoiceAsset: (voiceAssetId: string) => Promise<{ readonly deleted: true }>;
    readonly listLocalAppVoiceAssets: () => Promise<readonly {
      readonly voiceAssetId: string;
      readonly creationSource: string;
      readonly status: string;
    }[]>;
    readonly uploadLocalAppArtifactStream: NimiLocalAppClient['ai']['artifacts']['uploadStream'];
    readonly uploadLocalAppArtifact: (input: Parameters<NimiLocalAppClient['ai']['artifacts']['upload']>[0]) => Promise<{
      readonly artifactId: string;
      readonly sizeBytes: number;
      readonly mimeType: NimiLocalAppArtifactUploadMime;
    }>;
    readonly assets: Omit<NimiLocalAppClient['storage']['assets'], 'reveal'>;
    readonly storage: Pick<NimiLocalAppClient['storage'], 'readJson' | 'writeJson'>;
    readonly aiConfig: {
      readonly getSnapshot: () => Promise<NimiAIConfigSnapshot>;
      readonly get: () => Promise<NimiPortableAppAIConfig | null>;
    };
  };
};

const AIStudioHostContext = createContext<AIStudioHostPort | null>(null);

export function AIStudioHostProvider({
  value,
  children,
}: {
  readonly value: AIStudioHostPort;
  readonly children: ReactNode;
}) {
  return <AIStudioHostContext.Provider value={value}>{children}</AIStudioHostContext.Provider>;
}

export function useAIStudioHost(): AIStudioHostPort {
  const host = useContext(AIStudioHostContext);
  if (!host) throw new Error('AI_STUDIO_HOST_UNAVAILABLE');
  return host;
}
