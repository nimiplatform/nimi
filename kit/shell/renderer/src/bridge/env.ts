import { hasNimiShellRuntime } from './shell-api.js';

export { hasElectronInvoke } from './shell-api.js';

export function hasShellHostInvoke() {
  return hasNimiShellRuntime();
}
