import type { TestConnectorCommandContext } from './runtime-config-command-context';
import {
  markSelectedConnectorTestFailedCommand,
  runSelectedConnectorTestCommand,
} from './runtime-config-connector-test-command';

export async function testSelectedConnectorCommand(input: TestConnectorCommandContext) {
  if (!input.state || !input.selectedConnector || input.testingConnector) return;
  try {
    await runSelectedConnectorTestCommand({
      t: input.t,
      state: input.state,
      selectedConnector: input.selectedConnector,
      connectorSdk: input.connectorSdk,
      now: input.now,
      updateState: input.updateState,
      setControlFeedback: input.setControlFeedback,
    });
  } catch (error) {
    await markSelectedConnectorTestFailedCommand({
      t: input.t,
      state: input.state,
      selectedConnector: input.selectedConnector,
      now: input.now,
      updateState: input.updateState,
      setControlFeedback: input.setControlFeedback,
      error,
      connectorSdk: input.connectorSdk,
    });
  }
}
