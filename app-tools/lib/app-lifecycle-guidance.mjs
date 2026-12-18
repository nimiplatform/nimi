import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { assertProjectOutputPath, changedFiles, matchesProjectContent, plannedFile } from './app-project-files.mjs';

export const LIFECYCLE_SKILL_PATH = fileURLToPath(new URL('../skills/nimi-app-lifecycle/SKILL.md', import.meta.url));
export const PROJECT_SKILL_DIR = '.agents/skills/nimi-app-lifecycle';
const SKILL_FILES = [
  'SKILL.md',
  'references/audit.md',
  'references/create.md',
  'references/adapt.md',
  'references/platform-gaps.md',
  'references/upgrade-platform.md',
  'references/sync-upstream.md',
  'references/safety-declaration.md',
  'references/storefront.md',
  'references/release.md',
  'references/acceptance.md',
  'references/introduction.md',
  'references/acceptance-desktop.md',
  'references/acceptance-web.md',
  'references/acceptance-installed.md',
];
const START = '<!-- nimi-app:managed:start -->';
const END = '<!-- nimi-app:managed:end -->';
const AGENTS_BLOCK = `${START}
## Nimi App development

- For Nimi feasibility, integration, upgrades, Home introductions, verification or release, use the [App lifecycle guide](${PROJECT_SKILL_DIR}/SKILL.md) and the relevant scenario. Follow this App's own guides for business tasks.
- Keep the user's scope and decisions. Audits and plans deliver evidence and recommendations. Implement only when authorized. Recheck earlier assumptions if inputs change.
- \`nimi.app.yaml\` v2 declares intent. \`package.json\` supplies the version. Preserve the App's Host, product logic, accounts, registry ranges and licenses. Use the public SDK and App Shell for Nimi access.
- **Keep integration non-intrusive and ownership clear**: Nimi Center (\`<nimi-shell>\`) owns sign-in, PC connection status, transient reconnect notices and model selection. Mount \`<nimi-shell>\` as an empty sibling (never wrap the App root) and gate Nimi actions on demand with \`requireNimiRuntime()\`. Do not add persistent Nimi status bars, connection badges or optional-slot nags to App headers, sidebars or onboarding. Unauthenticated usage, draft lifecycle and local/managed storage strategy belong strictly to the App, not Nimi.
- Keep the English Home introduction in \`NIMI_APP.md\` and translations in \`NIMI_APP.<lang>.md\` for other languages. Keep App-specific instructions outside this managed block and the lifecycle skill directory.
- Verify the actual user outcome. Report command checks separately and mark relevant unrun paths \`NOT-VERIFIED\` with their impact.
${END}`;

function readAgentsBlock(source) {
  const starts = source.split(START).length - 1;
  const ends = source.split(END).length - 1;
  if (!starts && !ends) return null;
  if (starts !== 1 || ends !== 1 || source.indexOf(END) < source.indexOf(START)) {
    throw new Error('AGENTS.md contains duplicate or unbalanced nimi-app managed markers');
  }
  return { start: source.indexOf(START), end: source.indexOf(END) + END.length };
}

export function lifecycleSkillFiles() {
  const sourceRoot = path.dirname(LIFECYCLE_SKILL_PATH);
  return SKILL_FILES.map((name) => ({
    path: `${PROJECT_SKILL_DIR}/${name}`,
    content: readFileSync(path.join(sourceRoot, name), 'utf8'),
    mutationClass: 'scaffold-managed glue',
    ownerKind: 'lifecycle-guidance',
    ownerId: 'nimi-app-lifecycle',
  }));
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018d
export function planLifecycleGuidance(targetDir) {
  const agentsPath = path.join(targetDir, 'AGENTS.md');
  assertProjectOutputPath(targetDir, agentsPath);
  assertProjectOutputPath(targetDir, path.join(targetDir, PROJECT_SKILL_DIR, 'SKILL.md'));
  if (existsSync(agentsPath) && !lstatSync(agentsPath).isFile()) throw new Error('AGENTS.md must be a regular file');
  const previous = existsSync(agentsPath) ? readFileSync(agentsPath, 'utf8') : '';
  const block = readAgentsBlock(previous);
  const content = block
    ? previous.slice(0, block.start) + AGENTS_BLOCK + previous.slice(block.end)
    : `${previous}${previous && !previous.endsWith('\n') ? '\n' : ''}${previous ? '\n' : ''}${AGENTS_BLOCK}\n`;
  const planned = [plannedFile(targetDir, 'AGENTS.md', content)];
  const expected = new Map(lifecycleSkillFiles().map((file) => [file.path, file]));
  const root = path.join(targetDir, PROJECT_SKILL_DIR);
  const visit = (directory) => {
    if (!lstatSync(directory).isDirectory()) throw new Error(`Lifecycle skill directory collision: ${directory}`);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(filePath);
      else if (!entry.isFile()) throw new Error(`Lifecycle skill file collision: ${filePath}`);
      else {
        const relativePath = path.relative(targetDir, filePath).split(path.sep).join('/');
        const file = expected.get(relativePath);
        if (!block && (!file || !matchesProjectContent(file.content, readFileSync(filePath)))) {
          throw new Error(`Unknown lifecycle skill content: ${relativePath}. Preserve or relocate it before adoption.`);
        }
        if (!file) planned.push(plannedFile(targetDir, relativePath, null));
      }
    }
  };
  if (existsSync(root)) visit(root);
  for (const file of expected.values()) planned.push(plannedFile(targetDir, file.path, file.content));
  return planned;
}

export function assertLifecycleGuidanceCurrent(targetDir) {
  const drift = changedFiles(planLifecycleGuidance(targetDir));
  if (drift.length) throw new Error(`Lifecycle guidance drift: ${drift.map((file) => path.relative(targetDir, file.path)).join(', ')}. Run nimi-app sync.`);
}

export function lifecycleOwnerSteps(nimicodingRange) {
  return [{ owner: '@nimiplatform/nimi-coding', version: nimicodingRange, command: 'nimicoding sync --apply --json', executor: 'project-local package bin.nimicoding via the current Node.js executable', previewed: false }];
}
