#!/usr/bin/env node

import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  assertNoRetiredCatalogSourceLayout,
  listProviderSourceDocs,
} from './lib/provider-source.mjs';
import {
  RETIRED_RUNTIME_FIELDS,
  assertNoRetiredFields,
  canonicalModelCapabilities,
} from './lib/runtime-catalog-normalizers.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const sourceDir = path.join(repoRoot, 'runtime', 'catalog', 'source');
const generatedPath = path.join(repoRoot, 'runtime', 'internal', 'providerregistry', 'generated.go');
const providerCatalogTablePath = path.join(repoRoot, 'config', 'runtime-provider-catalog.yaml');
const providerCapabilitiesTablePath = path.join(repoRoot, 'config', 'runtime-provider-capabilities.yaml');
const providerProbeTargetsTablePath = path.join(
  repoRoot,
  'config',
  'runtime-provider-probe-targets.yaml',
);

const configTableHeader = [
  '# Non-authoritative machine configuration.',
  '# Normative authority: .nimi/spec/runtime/model-catalog.authority.yaml',
  '',
].join('\n');

function normalizeProvider(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const v = String(item || '').trim();
    if (!v) {
      continue;
    }
    const key = v.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(v);
  }
  return out;
}

export function collectProviderCapabilities(sourceDoc) {
  const providerLabel = sourceDoc?.provider || '<unknown>';
  const runtime = sourceDoc?.runtime && typeof sourceDoc.runtime === 'object' ? sourceDoc.runtime : {};
  assertNoRetiredFields(runtime, RETIRED_RUNTIME_FIELDS, `${providerLabel} runtime`);
  const runtimePlane = String(runtime.runtime_plane || '').trim().toLowerCase();
  const defaults = normalizeStringArray(sourceDoc?.defaults?.capabilities);
  const models = Array.isArray(sourceDoc?.models) ? sourceDoc.models : [];
  const capabilitySet = new Set();

  if (runtimePlane !== 'local' && runtime.dialects && typeof runtime.dialects === 'object' && !Array.isArray(runtime.dialects)) {
    for (const capability of Object.keys(runtime.dialects)) {
      const normalized = String(capability || '').trim().toLowerCase();
      if (!canonicalModelCapabilities.has(normalized)) {
        throw new Error(`provider ${providerLabel} runtime.dialects uses non-canonical capability token: ${capability}`);
      }
      capabilitySet.add(normalized);
    }
  }

  for (const model of models) {
    const capabilities = normalizeStringArray(model?.capabilities);
    const effectiveCaps = capabilities.length > 0 ? capabilities : defaults;
    for (const capability of effectiveCaps) {
      const normalized = capability.toLowerCase();
      if (!canonicalModelCapabilities.has(normalized)) {
        throw new Error(`provider ${providerLabel} uses non-canonical capability token: ${capability}`);
      }
      capabilitySet.add(normalized);
    }
  }

  return [...capabilitySet].sort((left, right) => left.localeCompare(right));
}

export function capabilityFlags(sourceDoc) {
  const runtimePlane = String(sourceDoc?.runtime?.runtime_plane || '').trim().toLowerCase();
  const models = Array.isArray(sourceDoc?.models) ? sourceDoc.models : [];
  const defaults = normalizeStringArray(sourceDoc?.defaults?.capabilities).map((entry) => entry.toLowerCase());
  const declaredCapabilities = collectProviderCapabilities(sourceDoc);

  let text = false;
  let embed = false;
  let image = false;
  let video = false;
  let tts = false;
  let stt = false;
  let soundEffect = false;
  let music = false;
  let realtime = false;
  let decide = false;

  for (const capability of declaredCapabilities) {
    if (capability === 'text.generate') text = true;
    if (capability === 'text.embed') embed = true;
    if (capability === 'image.generate') image = true;
    if (capability === 'video.generate') video = true;
    if (capability === 'audio.synthesize') tts = true;
    if (capability === 'audio.transcribe') stt = true;
    if (capability === 'audio.sound_effect.generate') soundEffect = true;
    if (capability === 'music.generate') music = true;
    if (capability === 'realtime.interact') realtime = true;
    if (capability === 'text.decide') decide = true;
  }

  if (runtimePlane === 'local') {
    let voiceReferenceAudio = false;
    let voiceTextDescription = false;
    for (const model of models) {
      const caps = normalizeStringArray(model?.capabilities).map((value) => value.toLowerCase());
      if (!caps.includes('voice.create')) continue;
      const features = normalizeStringArray(model?.features).map((value) => value.toLowerCase());
      if (features.includes('input.audio')) voiceReferenceAudio = true;
      if (features.includes('input.text')) voiceTextDescription = true;
    }
    return {
      text,
      embed,
      image,
      video,
      tts,
      stt,
      music,
      soundEffect,
      realtime,
      decide,
      voiceReferenceAudio,
      voiceTextDescription,
    };
  }

  const workflows = Array.isArray(sourceDoc?.voice_workflow_models) ? sourceDoc.voice_workflow_models : [];
  const bindings = Array.isArray(sourceDoc?.model_workflow_bindings) ? sourceDoc.model_workflow_bindings : [];
  const workflowById = new Map(workflows.map((workflow) => [workflow.workflow_model_id, workflow]));
  const admittedModels = new Set(models.filter((model) => {
    const declared = normalizeStringArray(model.capabilities).map((value) => value.toLowerCase());
    return (declared.length > 0 ? declared : defaults).includes('voice.create');
  }).map((model) => model.model_id));
  const boundTypes = new Set();
  for (const binding of bindings) {
    if (!admittedModels.has(binding.model_id)) continue;
    for (const ref of normalizeStringArray(binding.workflow_model_refs)) {
      const workflow = workflowById.get(ref);
      if (!workflow || !normalizeStringArray(binding.workflow_types).includes(workflow.workflow_type)) {
        throw new Error(`provider ${sourceDoc.provider} has an invalid voice workflow binding`);
      }
      boundTypes.add(workflow.workflow_type);
    }
  }
  return {
    text,
    embed,
    image,
    video,
    tts,
    stt,
    music,
    soundEffect,
    realtime,
    decide,
    voiceReferenceAudio: boundTypes.has('reference_audio'),
    voiceTextDescription: boundTypes.has('text_description'),
  };
}

async function loadTokenProbeProviders(recordsByID) {
  const raw = await fs.readFile(providerProbeTargetsTablePath, 'utf8');
  const doc = YAML.parse(raw) || {};
  const providerIDs = Array.isArray(doc?.token_probe_provider_ids)
    ? doc.token_probe_provider_ids
    : [];
  const seen = new Set();
  for (const rawProviderID of providerIDs) {
    const providerID = normalizeProvider(rawProviderID);
    if (!providerID) {
      throw new Error('token probe provider id must be non-empty');
    }
    const provider = recordsByID.get(providerID);
    if (!provider || provider.runtimePlane !== 'remote') {
      throw new Error(`token probe references unknown remote provider: ${providerID}`);
    }
    if (seen.has(providerID)) {
      throw new Error(`token probe provider duplicated: ${providerID}`);
    }
    seen.add(providerID);
  }
  if (!seen.has('nimillm') || seen.size === 0) {
    throw new Error('token probes must admit the nimillm provider');
  }
  return [...seen].sort(compareProviderID);
}

function readRuntimeMetadata(sourceDoc, providerID) {
  const runtime = sourceDoc?.runtime && typeof sourceDoc.runtime === 'object' ? sourceDoc.runtime : {};
  assertNoRetiredFields(runtime, RETIRED_RUNTIME_FIELDS, `${providerID} runtime`);
  const runtimePlane = String(runtime?.runtime_plane || '').trim();
  const managedConnectorSupported = Boolean(runtime?.managed_connector_supported);
  const inlineSupported = Boolean(runtime?.inline_supported);
  const defaultEndpoint = String(runtime?.default_endpoint || '').trim();
  const defaultTextModel = String(sourceDoc?.defaults?.default_text_model || '').trim();
  const requiresExplicitEndpoint = Boolean(runtime?.requires_explicit_endpoint);
  const discoveryCacheTTLSeconds = Number.isSafeInteger(Number(runtime?.discovery?.cache_ttl_sec))
    && Number(runtime?.discovery?.cache_ttl_sec) > 0
    ? Number(runtime.discovery.cache_ttl_sec)
    : 0;

  if (runtimePlane !== 'local' && runtimePlane !== 'remote') {
    throw new Error(`provider ${providerID} runtime.runtime_plane must be local or remote`);
  }
  if (runtimePlane === 'local') {
    if (inlineSupported) {
      throw new Error(`provider ${providerID} local runtime must not enable inline_supported`);
    }
    if (defaultEndpoint) {
      throw new Error(`provider ${providerID} local runtime must not set default_endpoint`);
    }
    if (requiresExplicitEndpoint) {
      throw new Error(`provider ${providerID} local runtime must not require explicit endpoint`);
    }
  }
  if (runtimePlane === 'remote' && !managedConnectorSupported) {
    throw new Error(`provider ${providerID} remote runtime must set managed_connector_supported=true`);
  }
  if (defaultEndpoint && requiresExplicitEndpoint) {
    throw new Error(`provider ${providerID} must not set both default_endpoint and requires_explicit_endpoint=true`);
  }
  return {
    runtimePlane,
    managedConnectorSupported,
    inlineSupported,
    defaultEndpoint,
    defaultTextModel,
    requiresExplicitEndpoint,
    discoveryCacheTTLSeconds,
  };
}

function compareProviderID(a, b) {
  return String(a || '').localeCompare(String(b || ''));
}

function boolLiteral(value) {
  return value ? 'true' : 'false';
}

function goString(value) {
  const text = String(value || '');
  return JSON.stringify(text);
}

function renderProviderRecord(record) {
  return `\t${goString(record.id)}: {\n` +
    `\t\tID: ${goString(record.id)},\n` +
    `\t\tRuntimePlane: ${goString(record.runtimePlane)},\n` +
    `\t\tManagedConnectorSupported: ${boolLiteral(record.managedConnectorSupported)},\n` +
    `\t\tInlineSupported: ${boolLiteral(record.inlineSupported)},\n` +
    `\t\tDefaultEndpoint: ${goString(record.defaultEndpoint)},\n` +
    `\t\tDefaultTextModel: ${goString(record.defaultTextModel)},\n` +
    `\t\tRequiresExplicitEndpoint: ${boolLiteral(record.requiresExplicitEndpoint)},\n` +
    `\t\tDiscoveryCacheTTLSeconds: ${String(record.discoveryCacheTTLSeconds || 0)},\n` +
    `\t\tSupportsText: ${boolLiteral(record.supports.text)},\n` +
    `\t\tSupportsEmbed: ${boolLiteral(record.supports.embed)},\n` +
    `\t\tSupportsImage: ${boolLiteral(record.supports.image)},\n` +
    `\t\tSupportsVideo: ${boolLiteral(record.supports.video)},\n` +
    `\t\tSupportsTTS: ${boolLiteral(record.supports.tts)},\n` +
    `\t\tSupportsSTT: ${boolLiteral(record.supports.stt)},\n` +
    `\t\tSupportsSoundEffect: ${boolLiteral(record.supports.soundEffect)},\n` +
    `\t\tSupportsMusic: ${boolLiteral(record.supports.music)},\n` +
    `\t\tSupportsRealtime: ${boolLiteral(record.supports.realtime)},\n` +
    `\t\tSupportsDecide: ${boolLiteral(record.supports.decide)},\n` +
    `\t\tSupportsVoiceReferenceAudio: ${boolLiteral(record.supports.voiceReferenceAudio)},\n` +
    `\t\tSupportsVoiceTextDescription: ${boolLiteral(record.supports.voiceTextDescription)},\n` +
    `\t},`;
}

async function loadSourceProviders() {
  assertNoRetiredCatalogSourceLayout(sourceDir);
  const sourceDocs = listProviderSourceDocs(sourceDir);

  const out = [];
  for (const sourceEntry of sourceDocs) {
    const doc = sourceEntry.doc || {};
    const providerID = normalizeProvider(doc?.provider || sourceEntry.provider);
    if (!providerID) {
      throw new Error(`provider is required: ${sourceEntry.absPath}`);
    }
    const runtimeMetadata = readRuntimeMetadata(doc, providerID);

    out.push({
      id: providerID,
      runtimePlane: runtimeMetadata.runtimePlane,
      managedConnectorSupported: runtimeMetadata.managedConnectorSupported,
      inlineSupported: runtimeMetadata.inlineSupported,
      defaultEndpoint: runtimeMetadata.defaultEndpoint,
      defaultTextModel: runtimeMetadata.defaultTextModel,
      requiresExplicitEndpoint: runtimeMetadata.requiresExplicitEndpoint,
      discoveryCacheTTLSeconds: runtimeMetadata.discoveryCacheTTLSeconds,
      supports: capabilityFlags(doc),
      capabilities: collectProviderCapabilities(doc),
    });
  }

  return out;
}

function endpointRequirementFor(record) {
  if (record.runtimePlane === 'local') {
    return 'empty_string_only';
  }
  return record.requiresExplicitEndpoint ? 'explicit_required' : 'default_or_explicit';
}

function numberedTableEntries(prefix, count) {
  return Array.from({ length: count }, (_, index) => `${prefix}_${index + 1}`);
}

function providerCatalogTableDoc(records) {
  const providers = records
    .filter((record) => record.runtimePlane === 'remote')
    .sort((a, b) => compareProviderID(a.id, b.id))
    .map((record) => ({
      provider: record.id,
      default_endpoint: record.defaultEndpoint || null,
      default_text_model: record.defaultTextModel || null,
      requires_explicit_endpoint: Boolean(record.requiresExplicitEndpoint),
      source_rule: 'K-MCAT-027',
    }));
  return {
    version: 1,
    table_family: 'product_catalog',
    owner: 'runtime',
    catalog_id: 'runtime_provider_catalog',
    entries: numberedTableEntries('providers', providers.length),
    providers,
  };
}

function providerCapabilitiesTableDoc(records) {
  const providers = records
    .slice()
    .sort((a, b) => compareProviderID(a.id, b.id))
    .map((record) => ({
      provider: record.id,
      runtime_plane: record.runtimePlane,
      execution_module: record.runtimePlane === 'local' ? 'local-model' : 'nimillm',
      managed_connector_supported: Boolean(record.managedConnectorSupported),
      inline_supported: Boolean(record.inlineSupported),
      endpoint_requirement: endpointRequirementFor(record),
      capabilities: Array.isArray(record.capabilities) ? record.capabilities : [],
      sources: record.runtimePlane === 'local'
        ? ['K-MCAT-027', 'K-LOCAL-001', 'K-LOCAL-002']
        : ['K-MCAT-027', 'K-CONN-008', 'K-KEYSRC-001'],
    }));
  return {
    version: 1,
    table_family: 'product_catalog',
    owner: 'runtime',
    catalog_id: 'runtime_provider_capabilities',
    entries: numberedTableEntries('providers', providers.length),
    providers,
  };
}

function renderGoFile(records, tokenProbeProviders) {
  const providerRecords = records
    .slice()
    .sort((a, b) => compareProviderID(a.id, b.id))
    .map((record) => renderProviderRecord(record))
    .join('\n');

  const sourceProviders = records
    .map((record) => record.id)
    .sort(compareProviderID);

  const remoteProviders = records
    .filter((record) => record.runtimePlane === 'remote')
    .map((record) => record.id)
    .sort(compareProviderID);

  const allProviders = records.map((record) => record.id).sort(compareProviderID);

  const sourceProvidersLiteral = sourceProviders.map((id) => `\t${goString(id)},`).join('\n');
  const remoteProvidersLiteral = remoteProviders.map((id) => `\t${goString(id)},`).join('\n');
  const allProvidersLiteral = allProviders.map((id) => `\t${goString(id)},`).join('\n');
  const tokenProbeProvidersLiteral = tokenProbeProviders.map((id) => `\t${goString(id)},`).join('\n');

  return `// Code generated by scripts/generate-runtime-provider-registry.mjs. DO NOT EDIT.\n\npackage providerregistry\n\n// ProviderRecord captures runtime routing and capability metadata for one provider.\ntype ProviderRecord struct {\n\tID string\n\tRuntimePlane string\n\tManagedConnectorSupported bool\n\tInlineSupported bool\n\tDefaultEndpoint string\n\tDefaultTextModel string\n\tRequiresExplicitEndpoint bool\n\tDiscoveryCacheTTLSeconds int\n\tSupportsText bool\n\tSupportsEmbed bool\n\tSupportsImage bool\n\tSupportsVideo bool\n\tSupportsTTS bool\n\tSupportsSTT bool\n\tSupportsSoundEffect bool\n\tSupportsMusic bool\n\tSupportsRealtime bool\n\tSupportsDecide bool\n\tSupportsVoiceReferenceAudio bool\n\tSupportsVoiceTextDescription bool\n}\n\nvar AllProviders = []string{\n${allProvidersLiteral}\n}\n\nvar SourceProviders = []string{\n${sourceProvidersLiteral}\n}\n\nvar RemoteProviders = []string{\n${remoteProvidersLiteral}\n}\n\nvar TokenProbeProviders = []string{\n${tokenProbeProvidersLiteral}\n}\n\nvar Records = map[string]ProviderRecord{\n${providerRecords}\n}\n`;
}

export function composeProviderRecords(sourceProviders) {
  const recordsByID = new Map();
  for (const record of sourceProviders) {
    if (recordsByID.has(record.id)) {
      throw new Error(`duplicate source provider record: ${record.id}`);
    }
    recordsByID.set(record.id, record);
  }
  const records = [...recordsByID.values()]
    .sort((a, b) => compareProviderID(a.id, b.id));
  return { records, recordsByID };
}

async function main() {
  const { records, recordsByID } = composeProviderRecords(await loadSourceProviders());
  const tokenProbeProviders = await loadTokenProbeProviders(recordsByID);
  const rendered = renderGoFile(records, tokenProbeProviders);
  await fs.mkdir(path.dirname(generatedPath), { recursive: true });
  await fs.writeFile(generatedPath, rendered, 'utf8');
  const formatted = spawnSync('gofmt', ['-w', generatedPath], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (formatted.status !== 0) {
    throw new Error(
      `gofmt generated provider registry failed: ${formatted.stderr || formatted.error || `exit ${formatted.status}`}`,
    );
  }
  await fs.writeFile(
    providerCatalogTablePath,
    configTableHeader + YAML.stringify(providerCatalogTableDoc(records), { lineWidth: 0 }),
    'utf8',
  );
  await fs.writeFile(
    providerCapabilitiesTablePath,
    configTableHeader + YAML.stringify(providerCapabilitiesTableDoc(records), { lineWidth: 0 }),
    'utf8',
  );
  process.stdout.write(`generated provider registry: ${path.relative(repoRoot, generatedPath)} (${records.length} providers)\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`generate-runtime-provider-registry failed: ${String(error)}\n`);
    process.exit(1);
  });
}
