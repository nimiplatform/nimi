/**
 * @generated
 * Sources:
 *   config/runtime-provider-catalog.yaml
 *     sha256: f796f9904631b760723790d7a280c7651932d51c6d8973e6d8980c422bc2b1de
 *   config/runtime-provider-capabilities.yaml
 *     sha256: 095fd7620360d5c5ba745d26c7eb0247fda9d17951f8ecbb5ce79c9b889b1b57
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
