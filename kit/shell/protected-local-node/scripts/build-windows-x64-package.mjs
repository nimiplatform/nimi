import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Format, NtExecutable } from 'resedit';
import { PRODUCT_UPDATE_POLICY } from '../../../../config/product-update-policy.mjs';

const crateRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error(`protected-local Node binding is not admitted for ${process.platform}/${process.arch}`);
}

const { values } = parseArgs({ options: {
  'local-development-layout': { type: 'boolean' },
  'output-dir': { type: 'string' },
} });
const nonProductLayout = values['local-development-layout'];

for (const name of ['NIMI_WINDOWS_PRODUCTION_SIGNER_CERT_SHA256', 'NIMI_WINDOWS_PRODUCTION_SIGNER_SPKI_SHA256']) {
  if (Object.hasOwn(process.env, name)) {
    throw new Error(`retired Windows signer input is not accepted: ${name}; use the Platform product public key`);
  }
}

const productionPublicKey = nonProductLayout ? '' : PRODUCT_UPDATE_POLICY.publicKey;
if (!nonProductLayout && (!productionPublicKey || Buffer.from(productionPublicKey, 'base64').length !== 32)) {
  throw new Error(
    'UPDATE_TRUST_NOT_CONFIGURED: Platform Windows product public key is required',
  );
}

const childEnv = { ...process.env };
const cargoTargetRoot = path.join(
  crateRoot,
  'target',
  'windows-production',
);
childEnv.CARGO_TARGET_DIR = cargoTargetRoot;
childEnv.NIMI_WINDOWS_PRODUCT_PUBLIC_KEY = productionPublicKey;
const cargoArgs = [
  'rustc',
  '--lib',
  '--locked',
  '--release',
  '--manifest-path',
  path.join(crateRoot, 'Cargo.toml'),
  // Link the shipping DLL statically without changing Cargo's host proc macros.
  '--', '-C', 'target-feature=+crt-static',
];

const cargo = spawnSync('cargo', cargoArgs, {
  cwd: crateRoot,
  env: childEnv,
  encoding: 'utf8',
  stdio: 'inherit',
});
if (cargo.status !== 0) {
  process.exit(cargo.status ?? 1);
}

const source = path.join(cargoTargetRoot, 'release', 'nimi_shell_protected_local_node.dll');
const template = path.join(crateRoot, 'npm', 'win32-x64');
const output = values['output-dir'] ?? template;
const target = path.join(output, 'nimi_shell_protected_local.node');
if (!existsSync(source)) {
  throw new Error(`native binding output is missing: ${source}`);
}
// Build machines already have the VC++ Redistributable, so loading the addon
// here alone cannot detect a dependency that breaks a clean Windows install.
const pe = NtExecutable.from(readFileSync(source));
const imports = Format.ImageDirectoryEntry.Import;
const directory = pe.newHeader.optionalHeaderDataDirectory.get(imports);
const section = pe.getSectionByEntry(imports);
const data = Buffer.from(section.data);
const start = directory.virtualAddress - section.info.virtualAddress;
// IMAGE_IMPORT_DESCRIPTOR is 20 bytes; its Name RVA is at offset 12.
for (let offset = start; offset < start + directory.size; offset += 20) {
  const nameRva = data.readUInt32LE(offset + 12);
  if (!nameRva) break;
  const nameStart = nameRva - section.info.virtualAddress;
  const dll = data.toString('ascii', nameStart, data.indexOf(0, nameStart));
  if (/^(?:vcruntime|msvcp|concrt)\d+.*\.dll$/iu.test(dll)) {
    throw new Error(`Windows protected-local binding requires the VC++ Redistributable: ${dll}`);
  }
}
if (output !== template) {
  mkdirSync(output);
  for (const name of ['package.json', 'index.cjs', 'LICENSE', 'README.md']) {
    copyFileSync(path.join(template, name), path.join(output, name));
  }
}
copyFileSync(source, target);
process.stdout.write(`${target}\n`);
