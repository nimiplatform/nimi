import path from 'node:path';
import fs from 'node:fs';
import { defineConfig } from 'vitest/config';

function resolvePackage(packageName: string): string {
  const local = path.resolve(import.meta.dirname, 'node_modules', packageName);
  if (fs.existsSync(local)) return fs.realpathSync(local);
  return fs.realpathSync(path.resolve(import.meta.dirname, '../../kit/node_modules', packageName));
}

function resolveReactEntry(packageName: string, subpath: string): string {
  const local = path.resolve(import.meta.dirname, 'node_modules', packageName, subpath);
  if (fs.existsSync(local)) return fs.realpathSync(local);
  return fs.realpathSync(path.resolve(import.meta.dirname, '../../apps/desktop/node_modules', packageName, subpath));
}

export default defineConfig({
  resolve: {
    dedupe: [
      'react',
      'react-dom',
      'scheduler',
      'lucide-react',
      'zod',
      '@radix-ui/react-avatar',
      '@radix-ui/react-dialog',
      '@radix-ui/react-popover',
      '@radix-ui/react-scroll-area',
      '@radix-ui/react-select',
      '@radix-ui/react-slot',
      '@radix-ui/react-tooltip',
      'class-variance-authority',
      'clsx',
      'tailwind-merge',
    ],
    alias: [
      { find: 'react/jsx-dev-runtime', replacement: resolveReactEntry('react', 'jsx-dev-runtime.js') },
      { find: 'react/jsx-runtime', replacement: resolveReactEntry('react', 'jsx-runtime.js') },
      { find: 'react-dom/client', replacement: resolveReactEntry('react-dom', 'client.js') },
      { find: 'react-dom', replacement: resolveReactEntry('react-dom', 'index.js') },
      { find: 'react', replacement: resolveReactEntry('react', 'index.js') },
      { find: 'zod', replacement: resolvePackage('zod') },
      { find: 'lucide-react', replacement: resolvePackage('lucide-react') },
      { find: '@radix-ui/react-avatar', replacement: resolvePackage('@radix-ui/react-avatar') },
      { find: '@radix-ui/react-dialog', replacement: resolvePackage('@radix-ui/react-dialog') },
      { find: '@radix-ui/react-popover', replacement: resolvePackage('@radix-ui/react-popover') },
      { find: '@radix-ui/react-scroll-area', replacement: resolvePackage('@radix-ui/react-scroll-area') },
      { find: '@radix-ui/react-select', replacement: resolvePackage('@radix-ui/react-select') },
      { find: '@radix-ui/react-slot', replacement: resolvePackage('@radix-ui/react-slot') },
      { find: '@radix-ui/react-tooltip', replacement: resolvePackage('@radix-ui/react-tooltip') },
      { find: 'class-variance-authority', replacement: resolvePackage('class-variance-authority') },
      { find: 'clsx', replacement: resolvePackage('clsx') },
      { find: 'tailwind-merge', replacement: resolvePackage('tailwind-merge') },
      { find: '@nimiplatform/kit/ui/icon-frame', replacement: path.resolve(import.meta.dirname, '../../kit/ui/src/icon-frame.ts') },
      { find: '@nimiplatform/kit/ui', replacement: path.resolve(import.meta.dirname, '../../kit/ui/src/index.ts') },
      { find: '@nimiplatform/storefront-ui/core', replacement: path.resolve(import.meta.dirname, './src/core.ts') },
      { find: '@nimiplatform/storefront-ui/query', replacement: path.resolve(import.meta.dirname, './src/query.ts') },
      { find: '@nimiplatform/storefront-ui', replacement: path.resolve(import.meta.dirname, './src/index.ts') },
    ],
  },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    testTimeout: process.platform === 'win32' ? 15_000 : 5_000,
  },
});
