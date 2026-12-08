import { installNimiShellPreload } from './preload-bridge.js';

if (typeof window !== 'undefined') {
  installNimiShellPreload(window as unknown as Parameters<typeof installNimiShellPreload>[0]);
}
