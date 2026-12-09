import { readFileSync, writeFileSync } from 'node:fs';
import {
  NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
  NIMI_STANDARD_SHELL_CAPABILITY_SETS,
} from '../../../kit/shell/capabilities/src/catalog.ts';

// Keep the standalone browser package free of Kit's runtime dependencies.
const surface = NIMI_STANDARD_SHELL_CAPABILITY_SETS.find(
  (entry) => entry.setId === NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
);
const commands = Object.fromEntries(surface.allowedOperations.map(
  (operation, index) => [operation, surface.allowedCommands[index]],
));
const output = new URL('../src/core/shell-commands.generated.ts', import.meta.url);
const text = '// Generated from the Kit local App capability set.\n'
  + 'export const localAppShellCommands = ' + JSON.stringify(commands, null, 2) + ' as const;\n';
if (process.argv.includes('--check')) {
  if (readFileSync(output, 'utf8') !== text) throw new Error('Local App shell command projection is stale.');
} else {
  writeFileSync(output, text);
}
