#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listProviderSourceDocs } from './lib/provider-source.mjs';
import { capabilityFlags } from './generate-runtime-provider-registry.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

const sourceDir = path.join(repoRoot, 'runtime', 'catalog', 'source');
const registryPath = path.join(repoRoot, 'runtime', 'internal', 'providerregistry', 'generated.go');
const providerDialectsPath = path.join(repoRoot, 'runtime', 'internal', 'services', 'connector', 'provider_dialects.go');
const dialectRegisterPath = path.join(repoRoot, 'runtime', 'internal', 'nimillm', 'dialect_register.go');
const runtimeNativeVoiceWorkflowProviders = new Set(['local']);

let failed = false;

function fail(message) {
  failed = true;
  console.error(`ERROR: ${message}`);
}

function readText(absPath) {
  return fs.readFileSync(absPath, 'utf8');
}

function normalizeProviderId(value) {
  return String(value || '').trim().toLowerCase();
}

function inferSourceCapabilities(doc) {
  const flags = capabilityFlags(doc);
  const workflows = Array.isArray(doc?.voice_workflow_models) ? doc.voice_workflow_models : [];
  return {
    supportsTTS: flags.tts,
    supportsSTT: flags.stt,
    workflowCount: workflows.length,
  };
}

function parseRegistryRecords(absPath) {
  const source = readText(absPath);
  const records = new Map();
  const recordRegex = /"([^"]+)":\s*\{([\s\S]*?)\n\t\},/g;
  let match;
  while ((match = recordRegex.exec(source)) !== null) {
    const provider = String(match[1] || '').trim();
    const body = match[2];
    const parseBool = (field) => {
      const fieldMatch = body.match(new RegExp(`${field}:\\s*(true|false),`));
      return fieldMatch?.[1] === 'true';
    };
    records.set(provider, {
      supportsTTS: parseBool('SupportsTTS'),
      supportsSTT: parseBool('SupportsSTT'),
    });
  }
  return records;
}

function parseVoiceWorkflowProviders(dialectsPath, registerPath, sourceFiles) {
  const dialectsSource = readText(dialectsPath);
  const registerSource = readText(registerPath);
  const providers = new Set();

  // Verify canonical Cloud dialect registration registers Voice dialects (New*VoiceDialect())
  if (!/func\s+RegisterCloudDialects\b/u.test(registerSource)) {
    fail(`${path.relative(repoRoot, registerPath)} missing RegisterCloudDialects`);
    return providers;
  }
  if (!/New\w+VoiceDialect\(\)/u.test(registerSource)) {
    fail(`${path.relative(repoRoot, registerPath)} does not register Cloud Voice dialects`);
    return providers;
  }

  // Verify ProviderDialectPolicies is backed by the embedded YAML catalog SSOT.
  if (!/ProviderDialectPolicies\s*=\s*buildProviderDialectPolicies\(\)/u.test(dialectsSource) ||
      !/aicatalog\.BuiltInCloudProviderRuntimeMetadata\(\)/u.test(dialectsSource)) {
    fail(`${path.relative(repoRoot, dialectsPath)} must derive ProviderDialectPolicies from aicatalog.BuiltInCloudProviderRuntimeMetadata()`);
    return providers;
  }

  // Extract each provider whose YAML runtime.dialects binds voice.create.
  for (const sourceEntry of sourceFiles) {
    const doc = sourceEntry.doc || {};
    const provider = normalizeProviderId(doc?.provider || sourceEntry.provider);
    const voiceDialectSpec = doc?.runtime?.dialects?.['voice.create'];
    const defaultDialect = String(voiceDialectSpec?.default || '').trim();
    const selectable = Array.isArray(voiceDialectSpec?.selectable)
      ? voiceDialectSpec.selectable.map((item) => String(item || '').trim()).filter(Boolean)
      : [];
    if (provider && (defaultDialect || selectable.length > 0)) {
      providers.add(provider);
    }
  }
  return providers;
}

function supportsVoiceWorkflowExecution(provider, dialectProviders) {
  const normalized = normalizeProviderId(provider);
  return runtimeNativeVoiceWorkflowProviders.has(normalized) || dialectProviders.has(normalized);
}

function main() {
  const registryRecords = parseRegistryRecords(registryPath);
  const sourceFiles = listProviderSourceDocs(sourceDir);
  const voiceWorkflowProviders = parseVoiceWorkflowProviders(providerDialectsPath, dialectRegisterPath, sourceFiles);

  for (const sourceEntry of sourceFiles) {
    const relPath = path.relative(repoRoot, sourceEntry.absPath);
    const doc = sourceEntry.doc || {};
    const provider = String(doc?.provider || sourceEntry.provider).trim();
    const registry = registryRecords.get(provider);
    if (!registry) {
      fail(`${relPath} provider ${provider} is missing from runtime/internal/providerregistry/generated.go`);
      continue;
    }
    const inferred = inferSourceCapabilities(doc);
    if (inferred.supportsTTS !== registry.supportsTTS) {
      fail(`${relPath} provider ${provider} audio.synthesize mismatch with provider registry (source=${inferred.supportsTTS}, registry=${registry.supportsTTS})`);
    }
    if (inferred.supportsSTT !== registry.supportsSTT) {
      fail(`${relPath} provider ${provider} audio.transcribe mismatch with provider registry (source=${inferred.supportsSTT}, registry=${registry.supportsSTT})`);
    }
    if (inferred.workflowCount > 0 && !supportsVoiceWorkflowExecution(provider, voiceWorkflowProviders)) {
      fail(`${relPath} provider ${provider} declares voice workflows but has no admitted Cloud VoiceDialect execution path`);
    }
  }

  if (failed) {
    process.exit(1);
  }

  console.log('runtime-provider-activation-alignment: OK');
}

function isDirectExecution() {
  const entry = String(process.argv[1] || '').trim();
  if (!entry) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectExecution()) {
  main();
}
