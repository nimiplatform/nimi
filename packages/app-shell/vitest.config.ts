import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      { find: '@nimiplatform/sdk/features/conversation', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/features/conversation/index.ts') },
      { find: '@nimiplatform/sdk/features/generation', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/features/generation/index.ts') },
      { find: '@nimiplatform/sdk/runtime/generated', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/runtime/generated.ts') },
      { find: '@nimiplatform/sdk/runtime/host', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/runtime/host.ts') },
      { find: '@nimiplatform/sdk/runtime/wire-types', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/runtime/wire-types/index.ts') },
      { find: '@nimiplatform/sdk/realm/runtime-client', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/realm/runtime-client.ts') },
      { find: '@nimiplatform/sdk/realm/generated', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/realm/generated.ts') },
      { find: '@nimiplatform/sdk/contracts', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/core/contracts/index.ts') },
      { find: '@nimiplatform/sdk/runtime/remote', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/runtime/remote.ts') },
      { find: '@nimiplatform/sdk/runtime', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/runtime/index.ts') },
      { find: '@nimiplatform/sdk/realm', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/realm/index.ts') },
      { find: '@nimiplatform/sdk/types', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/types/index.ts') },
      { find: '@nimiplatform/sdk/app', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/core/app/index.ts') },
      { find: '@nimiplatform/sdk/ai', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/core/ai/index.ts') },
      { find: '@nimiplatform/sdk', replacement: path.resolve(import.meta.dirname, '../../sdks/typescript/index.ts') },
    ],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/dialog-dom.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: process.platform === 'win32' ? 15_000 : 5_000,
  },
});
