import type {
  InlineFeedbackState,
} from '../../ui/feedback/inline-feedback';
import type {
  RuntimeConfigState,
} from './runtime-config-state-types';
import type { RuntimeConfigStateUpdater } from './runtime-config-types';
import type { RuntimeConfigConnectorSdkService } from './runtime-config-connector-sdk-service.js';
import type { TFunction } from 'i18next';

import type { ConnectorCheckIdentity } from './runtime-config-connector-test-command.js';

export type RuntimeConfigPanelAsyncGuardContext = {
  testingConnector: boolean;
  setCheckingConnector: (next: ConnectorCheckIdentity | null) => void;
};

export type TestConnectorCommandContext = {
  t: TFunction;
  state: RuntimeConfigState | null;
  connectorSdk: RuntimeConfigConnectorSdkService;
  now: () => number;
  selectedConnector: RuntimeConfigState['connectors'][number] | null;
  testingConnector: boolean;
  updateState: RuntimeConfigStateUpdater;
  setStatusBanner: (next: InlineFeedbackState | null) => void;
  setControlFeedback: (next: InlineFeedbackState | null) => void;
};

export type RuntimeConfigPanelProviderCommandFactories = {
  testSelectedConnector: Omit<TestConnectorCommandContext, 'setControlFeedback'>;
};

export type RuntimeConfigPanelCommandsInput = {
  guard: RuntimeConfigPanelAsyncGuardContext;
  provider: RuntimeConfigPanelProviderCommandFactories;
};
