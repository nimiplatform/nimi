import { useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import type {
  NimiRuntimeLocalTransferProgressEvent,
  NimiRuntimeModelAssetRecord,
  NimiRuntimeLocalVerifiedAssetDescriptor,
} from '@nimiplatform/sdk/runtime';
import { SearchField } from '@nimiplatform/kit/ui';

import { useDesktopI18nResource } from '../../i18n/i18n-context';
import { LocalModelCenterImportControls } from './runtime-config-local-model-center-import-controls';
import { LocalModelCenterInstalledAssetsSection } from './runtime-config-local-model-center-installed-section';
import { LocalModelCenterInProgressSection } from './runtime-config-local-model-center-progress-sections';
import type { LocalModelAssetRemovalImpact } from './runtime-config-local-model-center-remove-dialog';

/** Model Library sub-pages: discovery catalog, downloaded inventory, transfers. */
export type LocalModelCenterSection = 'discover' | 'downloaded' | 'transfers';

const importErrorKey: Readonly<Record<string, string | undefined>> = {
  'AI_LOCAL_MANIFEST_INVALID': 'runtimeConfig.localModelCenter.importSourceInvalid',
  'AI_LOCAL_MODEL_STORAGE_PERMISSION_DENIED': 'runtimeConfig.setupTask.modelStoragePermissionDenied',
  'AI_LOCAL_MODEL_STORAGE_LINK_UNSUPPORTED': 'runtimeConfig.setupTask.modelStorageLinkUnsupported',
  'model-import-source-unreadable': 'runtimeConfig.localModelCenter.importSelectedFileUnreadable',
  'model-import-source-changed': 'runtimeConfig.localModelCenter.importSelectedFileChanged',
  'model-import-storage-full': 'runtimeConfig.localModelCenter.importStorageFull',
};

type LocalAssetsRuntimeViewProps = {
  readonly activeSection: LocalModelCenterSection;
  readonly discoveryContent: ReactNode;
  readonly assetBusy: boolean;
  readonly assetImportError: string;
  readonly loadingInstalledAssets: boolean;
  readonly modelAssets: readonly NimiRuntimeModelAssetRecord[];
  readonly catalog?: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
  readonly runtimeInventoryError: string;
  readonly importMenuRef: RefObject<HTMLDivElement | null>;
  readonly showImportMenu: boolean;
  readonly runtimeWritesDisabled: boolean;
  readonly observedAtBySessionId?: Readonly<Record<string, number>>;
  readonly downloads: readonly NimiRuntimeLocalTransferProgressEvent[];
  readonly imports: readonly NimiRuntimeLocalTransferProgressEvent[];
  readonly terminalDownloads: readonly NimiRuntimeLocalTransferProgressEvent[];
  readonly terminalImports: readonly NimiRuntimeLocalTransferProgressEvent[];
  readonly onCancelDownload: (installSessionId: string) => void;
  readonly onDismissImportError: () => void;
  readonly onDismissSession: (installSessionId: string) => void;
  readonly onImportFile: () => Promise<unknown>;
  readonly onImportDirectory: () => Promise<unknown>;
  readonly onInspectRemoval: (modelAssetId: string) => Promise<LocalModelAssetRemovalImpact>;
  readonly onOpenModelsFolder: () => void;
  readonly onPauseDownload: (installSessionId: string) => void;
  readonly onRefreshAssets: () => void;
  readonly onRemoveAsset: (modelAssetId: string) => Promise<void>;
  readonly onResumeDownload: (installSessionId: string) => void;
  readonly onToggleImportMenu: () => void;
  readonly onOpenDiscover?: () => void;
  readonly onUseAssetForNewConfig?: (modelAssetId: string) => void;
};

export function LocalModelCenterRuntimeView(props: LocalAssetsRuntimeViewProps) {
  const i18n = useDesktopI18nResource().instance;
  const [query, setQuery] = useState('');
  const importMessageKey = importErrorKey[props.assetImportError];

  if (props.activeSection === 'discover') {
    return <>{props.discoveryContent}</>;
  }

  if (props.activeSection === 'transfers') {
    return (
      <LocalModelCenterInProgressSection
        downloads={[...props.downloads]}
        observedAtBySessionId={props.observedAtBySessionId}
        imports={[...props.imports]}
        terminalDownloads={[...props.terminalDownloads]}
        terminalImports={[...props.terminalImports]}
        runtimeWritesDisabled={props.runtimeWritesDisabled}
        onPause={props.onPauseDownload}
        onResume={props.onResumeDownload}
        onCancel={props.onCancelDownload}
        onDismiss={props.onDismissSession}
        onReimport={props.onToggleImportMenu}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchField value={query} onChange={(event) => setQuery(event.currentTarget.value)}
          onClear={() => setQuery('')} clearLabel={i18n.t('Common.clear')}
          aria-label={i18n.t('runtimeConfig.localModelCenter.searchInstalled')}
          placeholder={i18n.t('runtimeConfig.localModelCenter.searchInstalled')}
          className="min-h-9 w-full max-w-xs" />
        <LocalModelCenterImportControls
          refreshing={props.loadingInstalledAssets}
          importMenuRef={props.importMenuRef}
          showImportMenu={props.showImportMenu}
          runtimeWritesDisabled={props.runtimeWritesDisabled}
          onRefresh={props.onRefreshAssets}
          onOpenModelsFolder={props.onOpenModelsFolder}
          onToggleImportMenu={props.onToggleImportMenu}
          onImportFile={props.onImportFile}
          onImportDirectory={props.onImportDirectory}
        />
      </div>
      {props.runtimeInventoryError ? (
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--nimi-status-danger)_28%,transparent)] bg-[color-mix(in_srgb,var(--nimi-status-danger)_8%,transparent)] px-4 py-3 text-sm text-[var(--nimi-status-danger)]">
          {props.runtimeInventoryError}
        </div>
      ) : null}
      {props.assetImportError ? (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-[color-mix(in_srgb,var(--nimi-status-danger)_28%,transparent)] bg-[color-mix(in_srgb,var(--nimi-status-danger)_8%,transparent)] px-4 py-3 text-sm text-[var(--nimi-status-danger)]">
          <span>
            {importMessageKey
              ? i18n.t(importMessageKey, { reason: props.assetImportError })
              : props.assetImportError}
          </span>
          <button
            type="button"
            aria-label={i18n.t('runtimeConfig.localModelCenter.dismissImportError', { defaultValue: 'Dismiss import error' })}
            className="rounded-md px-1.5 py-0.5 text-xs text-[var(--nimi-status-danger)] hover:bg-[color-mix(in_srgb,var(--nimi-status-danger)_12%,transparent)]"
            onClick={props.onDismissImportError}
          >
            {'\u00d7'}
          </button>
        </div>
      ) : null}
      <LocalModelCenterInstalledAssetsSection
        catalog={props.catalog}
        modelAssets={[...props.modelAssets]}
        query={query}
        loadingInstalledAssets={props.loadingInstalledAssets}
        assetBusy={props.assetBusy}
        runtimeWritesDisabled={props.runtimeWritesDisabled}
        onRefreshAssets={props.onRefreshAssets}
        onInspectRemoval={props.onInspectRemoval}
        onRemoveAsset={props.onRemoveAsset}
        onUseAssetForNewConfig={props.onUseAssetForNewConfig}
        onOpenDiscover={props.onOpenDiscover}
        onImportFile={props.runtimeWritesDisabled ? undefined : () => { void props.onImportFile().catch(() => undefined); }}
      />
    </div>
  );
}
