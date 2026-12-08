import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

const MAX_APP_ACCESS_ITEM_BYTES = 128;
const RETIRED_FIELDS = [
  'permissions',
  'platform',
  'storage',
  'version',
  'display_name',
  'summary',
  'required_standardized_feature_refs',
  'capability_contract_refs',
  'ai_config_ui',
];
const RETIRED_FILES = [
  '../.nimi/scaffold.lock.json',
  '../.nimi/app-scaffold/intent.json',
  '../.nimi/config/app-identity.yaml',
  '../.nimi/config/build-profile.yaml',
  '../.nimi/admission/submission.yaml',
  '../.nimi/contracts/scaffold-boundary.yaml',
];

function validateManifestV2(manifestText) {
  const parsed = parseYaml(manifestText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('nimi.app.yaml must contain a YAML mapping');
  }
  if (parsed.schema_version !== 2) {
    throw new Error(`nimi.app.yaml requires schema_version: 2 (found ${String(parsed.schema_version ?? 'missing')})`);
  }
  if (parsed.manifest_role !== 'submitted-input') {
    throw new Error('submitted manifest role marker missing');
  }
  for (const retired of RETIRED_FIELDS) {
    if (Object.hasOwn(parsed, retired)) {
      throw new Error(`retired nimi.app.yaml field remains: ${retired}`);
    }
  }
  if (!Array.isArray(parsed.carriers) || parsed.carriers.length === 0) {
    throw new Error('nimi.app.yaml requires a non-empty carriers list');
  }
  if (typeof parsed.locales?.en?.display_name !== 'string' || !parsed.locales.en.display_name.trim()) {
    throw new Error('nimi.app.yaml requires locales.en.display_name');
  }
  if (!parsed.storage_policy || typeof parsed.storage_policy.kind !== 'string') {
    throw new Error('nimi.app.yaml requires storage_policy.kind');
  }
  if (!Object.hasOwn(parsed, 'app_access') || !Array.isArray(parsed.app_access)) {
    throw new Error('app_access must be an array');
  }
  const seen = new Set();
  for (const [index, item] of parsed.app_access.entries()) {
    if (typeof item !== 'string' || item.length === 0 || item !== item.trim() || Buffer.byteLength(item, 'utf8') > MAX_APP_ACCESS_ITEM_BYTES) {
      throw new Error(`app_access item ${index} must be a canonical bounded domain string`);
    }
    if (seen.has(item)) throw new Error(`app_access item ${index} duplicates domain: ${item}`);
    seen.add(item);
  }
}

for (const retired of RETIRED_FILES) {
  if (existsSync(new URL(retired, import.meta.url))) {
    throw new Error(`retired legacy scaffold file remains: ${retired.slice(3)}`);
  }
}
const manifest = readFileSync(new URL('../nimi.app.yaml', import.meta.url), 'utf8');
validateManifestV2(manifest);
process.stdout.write('[nimi-app] validate local-development checks passed\n');
