import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

const EXPECTED_APP_ACCESS = ['realm.data', 'runtime.consume', 'agent.local', 'agent.configure', 'agent.utopia.read', 'app.activity', 'integration.consume'];
const RETIRED_FIELDS = [
  'permissions',
  'reason',
  'grant_id',
  'scope',
  'qualifier',
  'operation_id',
  'resource_ref',
  'platform',
  'storage',
  'version',
  'display_name',
  'summary',
  'required_standardized_feature_refs',
  'capability_contract_refs',
  'ai_config_ui',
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
  if (!Array.isArray(parsed.app_access)
    || JSON.stringify(parsed.app_access) !== JSON.stringify(EXPECTED_APP_ACCESS)) {
    throw new Error(`Lab must declare exactly ${EXPECTED_APP_ACCESS.join(', ')}`);
  }
}

const manifest = readFileSync(new URL('../nimi.app.yaml', import.meta.url), 'utf8');
validateManifestV2(manifest);
process.stdout.write('[nimi-app] validate local-development checks passed\n');
