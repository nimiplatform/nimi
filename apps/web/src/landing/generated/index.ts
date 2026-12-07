/**
 * @generated
 * Sources:
 *   config/runtime-provider-catalog.yaml
 *     sha256: 5526578495a5f573f5b8bb0c35bfc18c56fafee03104702c2087c53e7a1dddc1
 *   config/runtime-provider-capabilities.yaml
 *     sha256: 6da53aacd462285ffe17e17fba7395c0e169039e5a9c6a0fc085baa9b0c6001b
 *   runtime/catalog/local/offers.yaml
 *     sha256: 0bc650139357d00cc53d6244d928949ae90b04a989178d68171ee3e272a05bea
 * Generator: apps/web/scripts/generate-landing-data.mjs
 * DO NOT EDIT MANUALLY. Re-run generator (`pnpm prebuild` or
 * `node scripts/generate-landing-data.mjs` from apps/web/) to refresh.
 */

export type {
  AdmittedInventoryMode,
  AdmittedProvider,
} from './admitted-providers.js';
export { ADMITTED_PROVIDERS } from './admitted-providers.js';

export type {
  AdmittedRuntimePlane,
  AdmittedEndpointRequirement,
  AdmittedCapability,
  ProviderCapability,
} from './provider-capabilities.js';
export {
  ADMITTED_CAPABILITIES,
  PROVIDER_CAPABILITIES,
} from './provider-capabilities.js';

export type { LocalCapabilityModel } from './local-model-catalog.js';
export { LOCAL_MODEL_CATALOG } from './local-model-catalog.js';
