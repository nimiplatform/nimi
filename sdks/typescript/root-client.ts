import { createNimiError } from './types';
import {
  createNimiLocalAppClient,
  type NimiLocalAppClient,
  type NimiLocalAppClientInput,
} from './core/app/local-app-runtime-platform';

export interface NimiClientLocalAppConfig {
  readonly localApp: NimiLocalAppClientInput;
}

export type NimiClientConfig = NimiClientLocalAppConfig;

// @nimi-authority: definition.nimi.sdks.client-core.public-surface-plane
// @nimi-authority: rule.nimi.sdks.client-core.r002
// @nimi-authority: rule.nimi.sdks.client-core.r003
// @nimi-authority: rule.nimi.sdks.client-core.r006
export function createNimiClient(config: NimiClientLocalAppConfig): NimiLocalAppClient {
  if (!config || typeof config !== 'object' || Array.isArray(config) || !('localApp' in config)) {
    throwClientConfigurationError(
      'SDK_CLIENT_CONFIG_INVALID',
      'createNimiClient requires { localApp } configuration; use Runtime or Realm directly for standalone clients',
      'provide_local_app_client_config',
    );
  }
  assertExactClientConfigKeys(config, ['localApp'], 'local-app NimiClient config');
  return createNimiLocalAppClient(config.localApp);
}

function assertExactClientConfigKeys(
  value: object,
  allowedKeys: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value).sort();
  const expected = [...allowedKeys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throwClientConfigurationError(
      'SDK_CLIENT_CONFIG_INVALID',
      `${label} must contain exactly: ${expected.join(', ')}`,
      'remove_unadmitted_client_config_fields',
    );
  }
}

function throwClientConfigurationError(code: string, message: string, actionHint: string): never {
  throw createNimiError({
    message,
    code,
    reasonCode: code,
    actionHint,
    source: 'sdk',
  });
}
