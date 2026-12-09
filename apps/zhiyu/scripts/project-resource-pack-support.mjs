import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ZHIYU_RESOURCE_PACK_LIMITS as limits,
  ZHIYU_RESOURCE_PACK_MANIFEST_PATH as manifestPath,
  ZHIYU_RESOURCE_PACK_SCHEMA_VERSION as schemaVersion,
  ZHIYU_RESOURCE_PACK_TARGET_ID as targetId,
  ZHIYU_RESOURCE_PACK_TARGET_VERSION as targetVersion,
  ZHIYU_RESOURCE_PACK_ZONES as zones,
  alignmentValues, forbiddenValueFragments, layoutProperties, visualProperties,
} from '../src/resource-pack/target-support.ts';

const root = new URL('../../../', import.meta.url);
const header = '// Generated from the Zhiyu resource pack target support table.\n';
const quote = JSON.stringify;
function goSet(name, values) {
  const entries = values.map((value) => '    ' + quote(value) + ': {},');
  return ['var ' + name + ' = map[string]struct{}{', ...entries, '}'].join('\n');
}

// Each boundary validates untrusted input independently, including offline native installs.
// Only the supported target, bounds and CSS vocabulary come from the App.
const goSource = [
  header, 'package runtimeagent', '', 'const (',
  'resourcePackTargetID = ' + quote(targetId),
  'resourcePackTargetVersion = uint32(' + targetVersion + ')',
  'resourcePackSchemaVersion = ' + schemaVersion,
  'resourcePackManifestPath = ' + quote(manifestPath),
  'maxResourcePackArchiveBytes = ' + limits.archiveBytes,
  'maxResourcePackExpandedBytes = ' + limits.expandedBytes,
  'maxResourcePackEntries = ' + limits.entryCount,
  'maxResourcePackManifestBytes = ' + limits.manifestBytes,
  'maxResourcePackStyleBytes = ' + limits.styleBytes,
  'maxResourcePackResources = ' + limits.resourceCount,
  'maxResourcePackResourceBytes = ' + limits.resourceBytes,
  ')', '', goSet('resourcePackLayoutProperties', layoutProperties), '',
  goSet('resourcePackVisualProperties', visualProperties), '',
  goSet('resourcePackAlignmentValues', alignmentValues), '',
  goSet('resourcePackSelectors', zones.flatMap((zone) =>
    ['"', "'"].map((q) => '[data-nimi-pack-zone=' + q + zone + q + ']'))), '',
  'var resourcePackForbiddenValueFragments = []string{' + forbiddenValueFragments.map((value) => quote(value)).join(', ') + '}', '',
].join('\n');
const projections = new Map([
  ['runtime/internal/services/runtimeagent/resource_pack_support_generated.go', execFileSync('gofmt', { input: goSource, encoding: 'utf8' }).replaceAll('\r\n', '\n')],
  ['kit/shell/protected-local/src/windows_local_app/resource_pack_support_generated.rs', header
    + 'const RESOURCE_PACK_TARGET_ID: &str = ' + quote(targetId) + ';\n'
    + 'const RESOURCE_PACK_TARGET_VERSION: u32 = ' + targetVersion + ';\n'],
  ['sdks/typescript/core/app/resource-pack-support.generated.ts', header
    + 'export const RESOURCE_PACK_TARGET_ID = ' + quote(targetId) + ' as const;\n'
    + 'export const RESOURCE_PACK_TARGET_VERSION = ' + targetVersion + ' as const;\n'],
]);
for (const [relative, source] of projections) {
  const path = fileURLToPath(new URL(relative, root));
  if (process.argv.includes('--write')) writeFileSync(path, source);
  else if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== source) throw Error('Stale resource pack projection: ' + relative);
}
