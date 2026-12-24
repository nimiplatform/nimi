#!/usr/bin/env node

import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import {
  buildApp,
  checkApp,
  createApp,
  initAppScaffold,
  packApp,
  resolveAppCreateInput,
  resolveAppCreatePlan,
  runAppDevelopment,
  syncApp,
  testApp,
} from '../lib/index.mjs';
import { LIFECYCLE_SKILL_PATH } from '../lib/app-lifecycle-guidance.mjs';

function parseArgs(argv) {
  const [command = '', ...rest] = argv;
  const values = {
    dir: '', profile: '', platform: '', carrier: '', appId: '', version: '', title: '', packageName: '', author: '',
    features: undefined, shell: '', cdpPort: undefined, noCdp: false, listRegistrations: false, resume: '', newRegistration: false, target: '', aggregate: false, production: false, json: false,
    adopt: false, dryRun: false, input: '', realm: '', port: undefined, storefront: false, rev: '',
  };
  const seen = new Set();
  const readValue = (index, flag, key, preserve = false) => {
    if (seen.has(key)) throw new Error(`Duplicate option: ${flag}`);
    const next = rest[index + 1];
    if (next === undefined || String(next).startsWith('--')) {
      throw new Error(`${flag} requires a value`);
    }
    const value = preserve ? String(next) : String(next).trim();
    if (!value) throw new Error(`${flag} requires a non-empty value`);
    seen.add(key);
    values[key] = value;
    return index + 1;
  };
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === '--realm') {
      if (command !== 'dev') throw new Error(`${rest[index]} is available only for dev.`);
      index = readValue(index, rest[index], rest[index].slice(2));
      continue;
    }
    if (rest[index] === '--port') {
      if (command !== 'dev') throw new Error('--port is available only for dev.');
      index = readValue(index, '--port', 'port');
      continue;
    }
    if (rest[index] === '--input') {
      index = readValue(index, '--input', 'input');
      continue;
    }
    if (rest[index] === '--adopt' || rest[index] === '--dry-run') {
      const key = rest[index] === '--adopt' ? 'adopt' : 'dryRun';
      if (seen.has(key)) throw new Error(`Duplicate option: ${rest[index]}`);
      seen.add(key);
      values[key] = true;
      continue;
    }
    if (rest[index] === '--') continue;
    if (rest[index] === '--dir') { index = readValue(index, '--dir', 'dir'); continue; }
    if (rest[index] === '--profile') { index = readValue(index, '--profile', 'profile'); continue; }
    if (rest[index] === '--app-id') { index = readValue(index, '--app-id', 'appId', true); continue; }
    if (rest[index] === '--version') { index = readValue(index, '--version', 'version'); continue; }
    if (rest[index] === '--title') { index = readValue(index, '--title', 'title', true); continue; }
    if (rest[index] === '--package-name') { index = readValue(index, '--package-name', 'packageName', true); continue; }
    if (rest[index] === '--author') { index = readValue(index, '--author', 'author', true); continue; }
    if (rest[index] === '--platform') { index = readValue(index, '--platform', 'platform'); continue; }
    if (rest[index] === '--carrier') { index = readValue(index, '--carrier', 'carrier'); continue; }
    if (rest[index] === '--features') { index = readValue(index, '--features', 'features'); continue; }
    if (rest[index] === '--shell') { index = readValue(index, '--shell', 'shell'); continue; }
    if (rest[index] === '--cdp-port') { index = readValue(index, '--cdp-port', 'cdpPort'); continue; }
    if (rest[index] === '--resume') { index = readValue(index, '--resume', 'resume', true); continue; }
    if (rest[index] === '--list-registrations') {
      if (seen.has('listRegistrations')) throw new Error('Duplicate option: --list-registrations');
      seen.add('listRegistrations');
      values.listRegistrations = true;
      continue;
    }
    if (rest[index] === '--new-registration') {
      if (seen.has('newRegistration')) throw new Error('Duplicate option: --new-registration');
      seen.add('newRegistration');
      values.newRegistration = true;
      continue;
    }
    if (rest[index] === '--no-cdp') {
      if (seen.has('noCdp')) throw new Error('Duplicate option: --no-cdp');
      seen.add('noCdp');
      values.noCdp = true;
      continue;
    }
    if (rest[index] === '--target') { index = readValue(index, '--target', 'target'); continue; }
    if (rest[index] === '--storefront') {
      if (seen.has('storefront')) throw new Error('Duplicate option: --storefront');
      seen.add('storefront');
      values.storefront = true;
      continue;
    }
    if (rest[index] === '--rev') { index = readValue(index, '--rev', 'rev'); continue; }
    if (rest[index] === '--aggregate') {
      if (seen.has('aggregate')) throw new Error('Duplicate option: --aggregate');
      seen.add('aggregate');
      values.aggregate = true;
      continue;
    }
    if (rest[index] === '--production') {
      if (seen.has('production')) throw new Error('Duplicate option: --production');
      seen.add('production');
      values.production = true;
      continue;
    }
    if (rest[index] === '--json') {
      if (seen.has('json')) throw new Error('Duplicate option: --json');
      seen.add('json');
      values.json = true;
      continue;
    }
    throw new Error(`Unknown option: ${rest[index]}`);
  }
  return Object.freeze({
    command: String(command || '').trim(),
    ...values,
    providedOptions: Object.freeze([...seen]),
  });
}

function assertCommandOptions(command, providedOptions) {
  const allowed = {
    create: new Set(['dir', 'profile', 'platform', 'carrier', 'appId', 'version', 'title', 'packageName', 'author', 'features', 'json']),
    init: new Set(['dir', 'json', 'adopt', 'input', 'dryRun']),
    sync: new Set(['dir', 'json', 'dryRun']),
    check: new Set(['dir', 'json', 'production', 'storefront']),
    dev: new Set(['dir', 'platform', 'shell', 'realm', 'port', 'cdpPort', 'noCdp', 'listRegistrations', 'resume', 'newRegistration']),
    test: new Set(['dir', 'json']),
    build: new Set(['dir', 'target', 'production', 'json']),
    pack: new Set(['dir', 'target', 'aggregate', 'production', 'json', 'storefront', 'rev']),
  }[command];
  if (!allowed) return;
  const invalid = providedOptions.find((key) => !allowed.has(key));
  if (invalid) throw new Error(`Option --${invalid.replace(/[A-Z]/g, (value) => `-${value.toLowerCase()}`)} is not available for nimi-app ${command}`);
}

function printUsage() {
  process.stdout.write(
    [
      'Nimi App developer tools (nimi.app.yaml schema_version 2)',
      '',
      'Usage:',
      '  nimi-app create [--dir path] [--profile standalone] [--carrier managed-web|native|web[,...]] [--app-id dotted.id] [--version semver] [--title title] [--package-name name] [--author person-or-team] [--json]',
      '  nimi-app init [--adopt [--input json-path]] [--dry-run] [--dir path] [--json]',
      '  nimi-app sync [--dry-run] [--dir path] [--json]',
      '  nimi-app check [--dir path] [--production] [--json] [--storefront]',
      '  nimi-app dev [--dir path] [--platform desktop|web|mobile] [--port 1024..65535 (web local dev)] [--realm official|local (web/mobile)] [--shell electron] [--list-registrations | --resume <selector> | --new-registration] [--cdp-port 1024..65535 | --no-cdp]',
      '  nimi-app test [--dir path] [--json]',
      '  nimi-app build [--dir path] [--target target-id] [--production] [--json]',
      '  nimi-app pack [--dir path] (--target target-id [--production] | --aggregate | --storefront --rev integer [--production]) [--json]',
      '',
      'Starter & Runtime Shell:',
      '  create generates nimi.app.yaml v2, NIMI_APP.md and an @nimiplatform/app-shell starter.',
      '  index.html mounts <nimi-shell>. Its edge handle shows connection status and opens Nimi Center.',
      '  Add <nimi-model-pill slot-id="main"> for an optional inline model shortcut.',
      '  src/main.ts uses waitForNimiShell() and vite.config.ts uses nimiAppVitePlugin().',
      '  Web and managed-web carriers consume host-injected shell runtime (never bundle @nimiplatform/app-shell/runtime).',
      '  Native Electron carriers (--carrier native) import @nimiplatform/app-shell/runtime and @nimiplatform/kit.',
      '',
      'Manifest & Dependency Contract:',
      '  nimi.app.yaml (schema_version: 2) is the single declarative intent file (carriers, locales.en, ai_slots,',
      '  remote_access, surface_tone, storage_policy, build). package.json is the sole version source.',
      '  NIMI_APP.md is always canonical English (en); NIMI_APP.en.md is strictly forbidden.',
      '  Single mainline contract: @nimiplatform/sdk + @nimiplatform/app-shell (+ @nimiplatform/kit for native).',
      '  Local .tgz overrides are allowed in dev and local pack --target <t> --production, and hard-blocked',
      '  in check --production, build --production, and storefront --production.',
      '',
      'Publishing on GitHub:',
      '  Before the first native/managed-web release, configure NIMI_REPOSITORY_ADMIN_TOKEN (Administration: Read-only).',
      '  Hosted Web: protect web-v* tags, enable immutable Releases, and submit the exact bundle to the Registry.',
      '  Storefront: protect storefront-*-v* tags and use nimi-app check/pack --storefront --production.',
      '',
      'Getting started:',
      `  Before init, read the packaged lifecycle skill: ${LIFECYCLE_SKILL_PATH}`,
      '  New App: create -> pnpm install -> init -> sync -> check',
      '  First adoption: prepare NIMI_APP.md and the App scripts, then preview init --adopt --dry-run.',
      '  Install project-local @nimiplatform/nimi-coding in the declared or previewed range before applying init --adopt.',
      '  Already initialized: preview sync --dry-run --json, then sync and check.',
      '  init and sync maintain .agents/skills/nimi-app-lifecycle/SKILL.md and the App Tools block in AGENTS.md.',
      '',
      'Development CDP:',
      '  Electron CDP defaults to an automatically selected loopback port.',
      '  --cdp-port overrides it; --no-cdp disables it.',
      '  NIMI_APP_DEV_CDP_PORT in the project .env provides a stable port below the CLI override.',
      '',
    ].join('\n'),
  );
}

const CANCEL_TOKEN = ':cancel';

function defaultPackageName(appId) {
  return String(appId || 'my-nimi-app').replaceAll('.', '-');
}

async function collectCreateInput(cwd, initial) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const raw = { ...initial };
  const ask = async ({ key, label, fallback = '', optional = false }) => {
    for (;;) {
      const suffix = fallback ? ` [${fallback}]` : optional ? ' (optional)' : '';
      const answer = await prompt.question(`${label}${suffix} (or ${CANCEL_TOKEN}): `);
      if (answer.trim().toLowerCase() === CANCEL_TOKEN) throw new Error('Create cancelled by user');
      const value = answer === '' ? fallback : answer;
      const candidate = { ...raw, [key]: value };
      try {
        resolveAppCreateInput(cwd, candidate);
        raw[key] = value;
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stdout.write(`Validation error: ${message}\n`);
      }
    }
  };
  try {
    if (!raw.appId) await ask({ key: 'appId', label: 'App ID', fallback: 'my.nimi-app' });
    if (!raw.version) await ask({ key: 'version', label: 'Initial version', fallback: '0.1.0' });
    if (!raw.title) await ask({ key: 'title', label: 'Display Name', fallback: 'My Nimi App' });
    if (!raw.packageName) await ask({ key: 'packageName', label: 'Package name', fallback: defaultPackageName(raw.appId) });
    if (!initial.providedOptions.includes('carrier')) {
      await ask({ key: 'carrier', label: 'Carriers (managed-web, native, web, or comma-separated)', fallback: 'managed-web' });
    }
    if (!initial.providedOptions.includes('author')) await ask({ key: 'author', label: 'Author (person or team)', optional: true });
    return raw;
  } finally {
    prompt.close();
  }
}

function printCreatePreview(preview, json = false) {
  if (!json) process.stdout.write('[nimi-app] resolved create preview:\n');
  process.stdout.write(`${JSON.stringify(preview, null, 2)}\n`);
}

async function confirmCreate(preview) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    printCreatePreview(preview);
    for (;;) {
      const answer = (await prompt.question('Create this App? [y/N]: ')).trim().toLowerCase();
      if (answer === CANCEL_TOKEN || answer === 'n' || answer === 'no' || answer === '') {
        throw new Error('Create cancelled by user');
      }
      if (answer === 'y' || answer === 'yes') return;
      process.stdout.write('Please answer yes or no.\n');
    }
  } finally {
    prompt.close();
  }
}

let parsedArgs = null;
try {
  parsedArgs = parseArgs(process.argv.slice(2));
  const {
    command,
    dir,
    profile,
    platform,
    carrier,
    appId,
    version,
    title,
    packageName,
    author,
    features: parsedFeatures,
    storefront,
    rev,
    realm,
    port,
    shell,
    cdpPort,
    noCdp,
    listRegistrations,
    resume,
    newRegistration,
    target,
    aggregate,
    production,
    json,
    adopt,
    dryRun,
    input,
    providedOptions,
  } = parsedArgs;
  if (!command || command === '--help' || command === '-h') {
    printUsage();
    process.exit(0);
  }
  assertCommandOptions(command, providedOptions);
  if (input && !adopt) throw new Error('--input requires nimi-app init --adopt');
  if (command !== 'dev' && (cdpPort !== undefined || noCdp)) {
    throw new Error('--cdp-port and --no-cdp are available only for nimi-app dev');
  }
  if (command === 'dev' && cdpPort !== undefined && noCdp) {
    throw new Error('--cdp-port and --no-cdp cannot be combined');
  }
  switch (command) {
    case 'create': {
      const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
      const rawInput = {
        dir,
        profile,
        platform,
        carrier,
        appId,
        version,
        title,
        packageName,
        author,
        features: parsedFeatures,
        providedOptions,
      };
      const collected = interactive
        ? await collectCreateInput(process.cwd(), rawInput)
        : rawInput;
      const plan = resolveAppCreatePlan(process.cwd(), collected);
      if (interactive) {
        await confirmCreate(plan.preview);
      } else if (!json) {
        printCreatePreview(plan.preview);
      }
      const result = createApp(process.cwd(), {
        ...collected,
        plan,
        silent: json,
      });
      if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      break;
    }
    case 'init':
      initAppScaffold(process.cwd(), {
        dir,
        json,
        adopt,
        input,
        dryRun,
      });
      if (adopt && !json) {
        process.stdout.write('[nimi-app] For an independent fork, link to the upstream project at the top of the README. Say the fork is unofficial, who maintains it and where to report issues.\n');
        process.stdout.write('[nimi-app] Skip this notice if you maintain the original project. App Tools leaves the README unchanged.\n');
      }
      break;
    case 'sync':
      syncApp(process.cwd(), {
        dir,
        json,
        dryRun,
      });
      break;
    case 'check': {
      const result = await checkApp(process.cwd(), {
        dir,
        production,
        json,
        storefront,
      });
      if (storefront) {
        process.stdout.write(json ? `${JSON.stringify(result, null, 2)}\n` : `[nimi-app] ${result.images} storefront images checked\n`);
        if (!json) for (const warning of result.warnings) process.stdout.write(`[nimi-app] ${warning.field || warning.sha256}: ${warning.reason}\n`);
        break;
      }
      const webOnly = Array.isArray(result.carriers)
        && result.carriers.includes('web')
        && !result.carriers.includes('managed-web')
        && !result.carriers.includes('native');
      if (production && !json && webOnly) {
        process.stdout.write('[nimi-app] Protect web-v* tags and enable immutable Releases in the App repository. Submit the exact Web bundle and hosted source for Registry review.\n');
      } else if (production && !json) {
        process.stdout.write('[nimi-app] Local checks do not verify GitHub repository settings or secrets. Before a release, configure NIMI_REPOSITORY_ADMIN_TOKEN (Administration: Read-only) to check tag protection and Release immutability:\n');
        process.stdout.write('[nimi-app] Release uploads use the built-in GitHub token; it lacks the Administration permission needed for this settings check.\n');
        process.stdout.write('https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md#publishing-on-github\n');
      }
      break;
    }
    case 'test':
      await testApp(process.cwd(), { dir, json });
      break;
    case 'build':
      await buildApp(process.cwd(), { dir, target, production, json });
      break;
    case 'pack':
      if (aggregate && (target || production)) throw new Error('--aggregate cannot be combined with --target or --production');
      {
        const result = await packApp(process.cwd(), { dir, target, aggregate, production, storefront, rev });
        if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else if (storefront) process.stdout.write(`[nimi-app] ${result.manifest.path}\n${result.media_archive.path}\n`);
        else process.stdout.write(`[nimi-app] pack ${aggregate ? 'aggregate' : target} completed\n`);
      }
      break;
    case 'dev':
      await runAppDevelopment(process.cwd(), {
        realm,
        port,
        dir,
        shell,
        platform,
        cdpPort,
        noCdp,
        listRegistrations,
        resume,
        newRegistration,
      });
      break;
    default:
      throw new Error(`Unknown command: ${command}`);
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error || 'unknown error');
  if (parsedArgs?.json) {
    process.stdout.write(`${JSON.stringify({
      ok: false,
      command: parsedArgs.command || null,
      error: { message },
    }, null, 2)}\n`);
  } else {
    process.stderr.write(`[nimi-app] failed: ${message}\n`);
  }
  process.exit(1);
}
