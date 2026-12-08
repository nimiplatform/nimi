import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig({
  base: './',
  plugins: [nimiAppVitePlugin(), tailwindcss(), react()],
  build: { outDir: 'dist', emptyOutDir: true },
});
