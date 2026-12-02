#!/usr/bin/env node

import process from 'node:process';
import {
  APP_SCAFFOLD_FEATURE_IDS,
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
import { APP_SCAFFOLD_MANAGED_WEB_FEATURE_IDS, APP_SCAFFOLD_MODULE_REGISTRY } from '../lib/app-scaffold-capabilities.mjs';
import { LIFECYCLE_SKILL_PATH } from '../lib/app-lifecycle-guidance.mjs';
import { createInterface } from 'node:readline/promises';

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
    if (rest[index] === '--') {
      continue;
    }
    if (rest[index] === '--dir') {
      index = readValue(index, '--dir', 'dir');
      continue;
    }
    if (rest[index] === '--profile') {
      index = readValue(index, '--profile', 'profile');
      continue;
    }
    if (rest[index] === '--app-id') {
      index = readValue(index, '--app-id', 'appId', true);
      continue;
    }
    if (rest[index] === '--version') {
      index = readValue(index, '--version', 'version');
      continue;
    }
    if (rest[index] === '--title') {
      index = readValue(index, '--title', 'title', true);
      continue;
    }
    if (rest[index] === '--package-name') {
      index = readValue(index, '--package-name', 'packageName', true);
      continue;
    }
    if (rest[index] === '--author') {
      index = readValue(index, '--author', 'author', true);
      continue;
    }
    if (rest[index] === '--platform') {
      index = readValue(index, '--platform', 'platform');
      continue;
    }
    if (rest[index] === '--carrier') {
      index = readValue(index, '--carrier', 'carrier');
      continue;
    }
    if (rest[index] === '--features') {
      index = readValue(index, '--features', 'features');
      continue;
    }
    if (rest[index] === '--shell') {
      index = readValue(index, '--shell', 'shell');
      continue;
    }
    if (rest[index] === '--cdp-port') {
      index = readValue(index, '--cdp-port', 'cdpPort');
      continue;
    }
    if (rest[index] === '--resume') {
      index = readValue(index, '--resume', 'resume', true);
      continue;
    }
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
    if (rest[index] === '--target') {
      index = readValue(index, '--target', 'target');
      continue;
    }
    if (rest[index] === '--storefront') {
      if (seen.has('storefront')) throw new Error('Duplicate option: --storefront');
      seen.add('storefront');
      values.storefront = true;
      continue;
    }
    if (rest[index] === '--rev') {
      index = readValue(index, '--rev', 'rev');
      continue;
    }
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
  const modules = Object.values(APP_SCAFFOLD_MODULE_REGISTRY)
    .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  const admitted = modules.filter((module) => module.kind === 'feature' && module.lifecycle === 'admitted');
  const candidates = modules.filter((module) => module.kind === 'feature' && module.lifecycle === 'candidate');
  const internal = modules.filter((module) => module.kind === 'internal');
  const featureList = (entries) => entries.length > 0
    ? entries.map((entry) => `${entry.id} (${entry.label})`).join(', ')
    : '(none)';
  const internalList = internal.length > 0
    ? internal.map((entry) => entry.id).join(', ')
    : '(none)';
  process.stdout.write(
    [
      'Nimi App developer tools',
      '',
      'Usage:',
      '  nimi-app create [--dir path] [--profile standalone] [--platform desktop|web] [--carrier managed-web|native] [--features admitted-ids|all] [--app-id dotted.id] [--version semver] [--title title] [--package-name name] [--author person-or-team] [--json]',
      '  nimi-app init [--adopt [--input json-path]] [--dry-run] [--dir path] [--json]',
      '  nimi-app sync [--dry-run] [--dir path] [--json]',
      '  nimi-app check [--dir path] [--production] [--json] [--storefront]',
      '  nimi-app dev [--dir path] [--platform desktop|web|mobile] [--port 1024..65535 (web local dev)] [--realm official|local (web/mobile)] [--shell electron] [--list-registrations | --resume <selector> | --new-registration] [--cdp-port 1024..65535 | --no-cdp]',
      '  nimi-app test [--dir path] [--json]',
      '  nimi-app build [--dir path] [--target target-id] [--production] [--json]',
      '  nimi-app pack [--dir path] (--target target-id [--production] | --aggregate | --storefront --rev integer [--production]) [--json]',
      '',
      'Publishing a native package on GitHub:',
      '  Before the first release, configure NIMI_REPOSITORY_ADMIN_TOKEN with Administration: Read-only.',
      '  It checks tag protection and Release immutability; uploads use the built-in GitHub token.',
      '  The built-in token lacks the Administration permission needed for this settings check.',
      '  Local development does not need this credential. Setup:',
      '  https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md#publishing-on-github',
      'Hosted Web: protect web-v* tags, enable immutable Releases, and submit the exact bundle to the Registry.',
      '',
      'Current module registry:',
      `  Admitted features: ${featureList(admitted)}`,
      `  Managed desktop features (--carrier managed-web, default): ${APP_SCAFFOLD_MANAGED_WEB_FEATURE_IDS.join(', ') || '(none)'}`,
      `  Web features: ${featureList(admitted.filter(entry => entry.carriers.includes('web')))}`,
      `  Candidate features (not public-selectable): ${featureList(candidates)}`,
      `  Internal modules (dependency-only): ${internalList}`,
      admitted.length > 0
        ? `  --features all expands in order to: ${admitted.map((entry) => entry.id).join(', ')}`
        : '  --features all is unavailable because no features are currently admitted.',
      '  Candidate and internal IDs fail closed when passed to the public CLI.',
      '',
      'Composition:',
      '  Base = identity-neutral Lab-derived workbench-core + empty module registry + target adapter.',
      '  Coarse inventory = studio-create (Create), studio-media (Media), studio-voice (Voice), kit-recipes (UI Recipes).',
      '  AI features resolve the internal ai-studio-core once; it cannot be selected directly.',
      '  Generated Apps exclude Lab-only Settings/account, App Access diagnostics, Realm/Agent probes, World Tour, and native/diagnostic surfaces.',
      '',
      'Native desktop support: Electron on Windows x64 and macOS arm64. Standard builds use Node and pnpm with prebuilt Kit bindings.',
      'Third-party topology:',
      '  standalone: any empty target directory using public dependency version declarations.',
      '  Development may resolve complete local npm tarballs through documented overrides; no additional create mode is needed.',
      '  Source-workspace paths, parent-source aliases and private validation topology are not public create modes.',
      '',
      'Ownership:',
      '  App-owned: workbench-core and selected module product code under src/capabilities/**.',
      '  Scaffold-managed: carrier, identity, manifest/native wiring, and generated composition glue.',
      '  sync refreshes only scaffold-managed files; check is non-mutating.',
      '',
      'Required order:',
      '  create -> dependency install -> init -> sync -> check -> dev/test/build -> pack',
      '  Run init and later commands only after dependency installation.',
      `  Before init, read the packaged lifecycle skill: ${LIFECYCLE_SKILL_PATH}`,
      '  Existing adoption requires pnpm and real App-owned dev/build/test inputs: use a supervised Electron Host for Desktop, or the Web carrier and an admitted HTTPS source.',
      '  Use electron-pnpm for an existing renderer framework; no fresh scaffold lock is created.',
      '',
      'Development CDP:',
      '  Electron CDP defaults to an automatically selected loopback port.',
      '  --cdp-port overrides it; --no-cdp disables it.',
      '  NIMI_APP_DEV_CDP_PORT in the project .env provides a stable port below the CLI override.',
      '',
      'Acceptance status:',
      '  Generated build and Desktop-supervised launch remain NOT-VERIFIED until those real journeys run.',
      '  CLI/help or focused tests do not constitute implementation or release acceptance.',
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
    if (!initial.providedOptions.includes('author')) await ask({ key: 'author', label: 'Author (person or team)', optional: true });
    if (raw.features === undefined) {
      process.stdout.write(`Available features: ${APP_SCAFFOLD_FEATURE_IDS.join(', ') || '(none)'}\n`);
      await ask({ key: 'features', label: 'Features (comma-separated, blank for base only)', optional: true });
    }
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
    case 'create':
      {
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
      }
      break;
    case 'init':
      initAppScaffold(process.cwd(), {
        dir,
        json,
        adopt,
        input,
        dryRun,
      });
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
        process.stdout.write(json ? JSON.stringify(result, null, 2) + '\n' : '[nimi-app] ' + result.images + ' storefront images checked\n');
        if (!json) for (const warning of result.warnings) process.stdout.write('[nimi-app] ' + (warning.field || warning.sha256) + ': ' + warning.reason + '\n');
        break;
      }
      if (production && !json && result.platform === 'web') {
        process.stdout.write('[nimi-app] Protect web-v* tags and enable immutable Releases in the App repository. Submit the exact Web bundle and hosted source for Registry review.\n');
      } else if (production && !json) {
        process.stdout.write('[nimi-app] Local checks do not verify GitHub repository settings or secrets. Before a native release, configure NIMI_REPOSITORY_ADMIN_TOKEN (Administration: Read-only) to check tag protection and Release immutability:\n');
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
        else if (storefront) process.stdout.write('[nimi-app] ' + result.manifest.path + '\n' + result.media_archive.path + '\n');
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
