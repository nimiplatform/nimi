import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { build } from 'vite';

// The embedded renderer has no App stylesheet. Compile Kit utilities in the
// owning workspace, then scope the foundation variables to its shadow host.
export async function embeddedAgentCenterCss() {
  const result = await build({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    plugins: [tailwindcss()],
    build: {
      write: false,
      rollupOptions: { input: fileURLToPath(new URL('../features/agent-center/embedded.css', import.meta.url)) },
    },
  });
  const css = result.output.find((entry) => entry.type === 'asset' && entry.fileName.endsWith('.css'))?.source;
  if (typeof css !== 'string' || !css || /@(?:import|source)\b/.test(css)) throw new Error('Incomplete Agent Center stylesheet');
  return css.replace(/:root(\[data-nimi-[^\]]+\])/g, ':host($1)').replaceAll(':root', ':host');
}
