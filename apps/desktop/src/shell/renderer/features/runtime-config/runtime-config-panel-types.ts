import {
  type NimiRuntimeConfigProviderStatus,
  type NimiRuntimeLocalInstallPlanDescriptor,
  type NimiRuntimeModelAssetMarketCandidate,
} from '@nimiplatform/sdk/runtime';
import type { ConnectorCheckIdentity } from './runtime-config-connector-test-command.js';
import type { RuntimeConfigState } from './runtime-config-state-types';
import type { RuntimeBridgeDaemonStatus } from '../../bridge';
import type { InlineFeedbackState } from '../../ui/feedback/inline-feedback';
import type { RuntimeConfigInstallConfirmationRequest, RuntimeConfigInstallResult } from './runtime-config-panel-controller-install-actions';

// @nimi-authority: rule.nimi.runtime.model-catalog.r037
export type RuntimeConfigLoadoutNavigationContext = {
  readonly capabilityContract?: string;
  readonly recipeId?: string;
  readonly recipeRevision?: string;
  readonly slotId?: string;
  readonly preselectedAssetId?: string;
  readonly draft?: RuntimeConfigLoadoutCreateDraft;
  /** Offer the user installed during a Model Market detour; auto-selected for slotId on return. */
  readonly autoSelectOfferRef?: string;
};

export type RuntimeConfigLoadoutCreateDraft = {
  readonly customDisplayName?: string;
  readonly modelAssetIds: Readonly<Record<string, string>>;
  readonly pendingSlotAssetId?: string;
  readonly contextSize?: string;
  readonly contextSizeEdited?: boolean;
};

export type RuntimeConfigModelMarketSlotContext = {
  readonly kind: 'slot';
  readonly capabilityContract: string;
  readonly recipeId: string;
  readonly recipeRevision: string;
  readonly slotId: string;
  readonly candidate: NimiRuntimeModelAssetMarketCandidate;
  readonly draft: RuntimeConfigLoadoutCreateDraft;
};

/** A market detour either discovers models for a capability or inspects one exact slot offer. */
export type RuntimeConfigModelMarketContext =
  | { readonly kind: 'browse'; readonly capabilityContract: string }
  | RuntimeConfigModelMarketSlotContext;

/** Owner context when the profile library runs "use profile" for a consumer. */
export type RuntimeConfigProfileUseOwner =
  | { readonly kind: 'app'; readonly ownerAppId: string; readonly configRef?: string; readonly returnFocus?: string }
  | { readonly kind: 'local-agent'; readonly returnFocus?: string };

export type RuntimeConfigPanelControllerModel = {
  state: RuntimeConfigState | null;
  hydrated: boolean;
  runtimeStatus: NimiRuntimeConfigProviderStatus | null;
  activePage: import('./runtime-config-state-types.js').RuntimePageId;
  actionFocus: import('./runtime-config-state-types.js').RuntimeConfigActionFocus | null;
  clearActionFocus: () => void;
  showCloudApiKey: boolean;
  connectorModelQuery: string;
  vaultEntryCount: number;
  checkingConnector: ConnectorCheckIdentity | null;
  checkingHealth: boolean;
  runtimeWritesDisabled: boolean;
  selectedConnector: RuntimeConfigState['connectors'][number] | null;
  orderedConnectors: RuntimeConfigState['connectors'];
  filteredConnectorModels: string[];
  registeredRuntimePackageIds: string[];
  runtimeDaemonStatus: RuntimeBridgeDaemonStatus | null;
  runtimeDaemonBusyAction: 'refresh' | 'start' | 'restart' | 'stop' | null;
  runtimeDaemonError: string;
  runtimeDaemonUpdatedAt: string | null;
  loadoutNavigationContext: RuntimeConfigLoadoutNavigationContext | null;
  modelMarketContext: RuntimeConfigModelMarketContext | null;
  setupTaskFocus: { readonly taskId: string } | null;
  profileUseOwner: RuntimeConfigProfileUseOwner | null;
  setShowCloudApiKey: (value: boolean | ((prev: boolean) => boolean)) => void;
  setConnectorModelQuery: (value: string) => void;
  setPageFeedback: (value: InlineFeedbackState | null) => void;
  onChangePage: (pageId: import('./runtime-config-state-types.js').RuntimePageId) => void;
  onOpenSavedConfigs: (context?: RuntimeConfigLoadoutNavigationContext) => void;
  onOpenModelMarket: (context: RuntimeConfigModelMarketContext) => void;
  /** Opens the Model Library on the downloaded files with the import menu open. */
  onOpenModelImport: () => void;
  /** Opens the Model Library on the downloaded files. */
  onOpenModelFiles: () => void;
  onOpenSetupTask: (taskId: string) => void;
  onCloseSetupTask: () => void;
  onReturnToContextualLoadout: () => void;
  onOpenProfileUseForOwner: (owner: RuntimeConfigProfileUseOwner) => void;
  onCloseProfileUseOwner: () => void;
  onCloseSavedConfigs: () => void;
  updateState: (updater: (prev: RuntimeConfigState) => RuntimeConfigState) => void;
  runLocalHealthCheck: () => Promise<void>;
  testSelectedConnector: (setFeedback: (feedback: InlineFeedbackState | null) => void) => Promise<void>;
  installResolvedModelPlan: (plan: NimiRuntimeLocalInstallPlanDescriptor) => Promise<RuntimeConfigInstallResult>;
  installConfirmation: RuntimeConfigInstallConfirmationRequest | null;
  resolveInstallConfirmation: (confirmed: boolean) => void;
  refreshRuntimeDaemonStatus: (options?: { silent?: boolean }) => Promise<void>;
  startRuntimeDaemon: () => Promise<void>;
  restartRuntimeDaemon: () => Promise<void>;
  onVaultChanged: () => void;
};
