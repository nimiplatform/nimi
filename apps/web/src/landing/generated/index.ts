/**
 * @generated
 * Sources:
 *   config/runtime-provider-catalog.yaml
 *     sha256: 639e1efe3ad8e9f7ee28104301e256f15e712f6c0dae9658e34703868a98427b
 *   config/runtime-provider-capabilities.yaml
 *     sha256: 01c6375ef163d0ce8cd5772632e72f6928b581909ba83d7e563d64d522173ca4
 *   runtime/catalog/providers/local.yaml
 *     sha256: 87a476c2fe938ac9bedbb728af12de83b4f892f1c2626e88d8fb102a278c3abb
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
