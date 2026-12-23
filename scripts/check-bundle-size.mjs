#!/usr/bin/env node

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const baselinePath = path.join(scriptDir, 'bundle-size-baseline.json');
const TARGET_DIST_CANDIDATES = {
  desktop: ['apps/desktop/dist', 'desktop/dist'],
  web: ['apps/web/dist-account', 'apps/web/dist', 'web/dist'],
  lab: ['apps/lab/dist'],
};

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
}

function parseEntryScriptPath(indexHtml) {
  const scriptMatch = indexHtml.match(/<script[^>]+type="module"[^>]+src="([^"]+\.js)"[^>]*>/i);
  if (!scriptMatch || !scriptMatch[1]) {
    throw new Error('entry script not found in index.html');
  }
  return scriptMatch[1];
}

async function fileExists(targetPath) {
  try {
    return (await fs.stat(targetPath)).isFile();
  } catch {
    return false;
  }
}

async function dirExists(targetPath) {
  try {
    return (await fs.stat(targetPath)).isDirectory();
  } catch {
    return false;
  }
}

async function readEntryChunkSize(targetName) {
  const distDir = await resolveTargetDistDir(targetName);
  const indexPath = targetName === 'web' && await fileExists(path.join(distDir, 'account.html'))
    ? path.join(distDir, 'account.html')
    : path.join(distDir, 'index.html');
  const html = await fs.readFile(indexPath, 'utf8');
  const entryScript = parseEntryScriptPath(html);
  const scriptPath = entryScript.startsWith('/')
    ? path.join(distDir, entryScript.slice(1))
    : path.resolve(distDir, entryScript);
  const stats = await fs.stat(scriptPath);
  return {
    scriptPath,
    bytes: stats.size,
    html,
  };
}

async function checkStartup(target, budgets, failures) {
  const distDir = await resolveTargetDistDir(target);
  const manifest = JSON.parse(await fs.readFile(path.join(distDir, '.vite', 'manifest.json'), 'utf8'));
  const common = ['index.html', 'main.tsx', 'App.tsx'];
  const routes = target === 'web' ? {
    entry: ['account.html'],
    login: ['account.html', 'src/auth/i18n.ts', 'src/auth/web-account-page.tsx'],
    account: ['account.html', 'src/auth/i18n.ts', 'src/auth/account-management-page.tsx'],
  } : {
    common, recovery: common,
    setup: [...common, 'features/nimi-home/first-run-gate-panel.tsx'],
    login: [...common, 'features/auth/login-page.tsx'],
    home: [...common, 'app-shell/layouts/main-layout.tsx', 'features/home/nimi-overview.tsx'],
  };
  const sizes = new Map();
  for (const [route, roots] of Object.entries(routes)) {
    const files = new Set();
    const visit = key => {
      const chunk = manifest[key];
      if (!chunk) throw new Error(`${target} ${route}: missing manifest entry ${key}`);
      if (files.has(chunk.file)) return;
      files.add(chunk.file);
      for (const dep of chunk.imports ?? []) visit(dep);
    };
    roots.forEach(visit);
    let bytes = 0;
    for (const file of files) {
      if (!sizes.has(file)) sizes.set(file, (await fs.stat(path.join(distDir, file))).size);
      bytes += sizes.get(file);
    }
    const budget = budgets[route];
    process.stdout.write(`[bundle-size] ${target} ${route}: ${files.size} chunks, ${bytes} bytes, budget ${budget}\n`);
    if (!(bytes <= budget)) failures.push(`${target} ${route} exceeds startup budget`);
  }
}

// Vite copies the standalone URL asset byte-for-byte. Lab also emits its own
// agent-center-*.js chunk, which must stay under the ordinary App limit.
async function checkLabAgentCenter(html, budget, failures) {
  const assets = path.join(await resolveTargetDistDir('lab'), 'assets');
  const standalone = await fs.readFile(path.join(repoRoot, 'packages/app-shell/dist/browser/agent-center.js'));
  let asset;
  for (const name of await fs.readdir(assets)) {
    if (!/^agent-center-[\w-]+\.js$/u.test(name)) continue;
    if (!standalone.equals(await fs.readFile(path.join(assets, name)))) continue;
    if (asset) throw new Error('lab: duplicate standalone Agent Center asset');
    asset = name;
  }
  if (!asset) throw new Error('lab: missing standalone Agent Center asset from App Shell');
  if (html.includes(asset)) failures.push('lab: Agent Center must not load at startup');
  if (!(standalone.length <= budget)) failures.push(`lab: Agent Center asset ${standalone.length} exceeds max ${budget}`);
  process.stdout.write(`[bundle-size] lab ${asset}=${standalone.length} bytes, budget ${budget}\n`);
  return asset;
}

async function readLargestAppChunk(targetName, standaloneAsset) {
  return readLargestChunk(targetName, ({ fileName }) => !fileName.startsWith('vendor-')
    && fileName !== standaloneAsset, 'non-vendor app chunk');
}

async function readLargestVendorChunk(targetName, separatelyBudgetedPrefixes) {
  return readLargestChunk(targetName, ({ fileName }) => fileName.startsWith('vendor-')
    && !separatelyBudgetedPrefixes.some((prefix) => fileName.startsWith(prefix)), 'vendor chunk');
}

async function readLargestChunk(targetName, include, label) {
  const distDir = await resolveTargetDistDir(targetName);
  const accountAssetsDir = path.join(distDir, 'account-assets');
  const distAssetsDir = targetName === 'web' && await dirExists(accountAssetsDir)
    ? accountAssetsDir
    : path.join(distDir, 'assets');
  const entries = await fs.readdir(distAssetsDir, { withFileTypes: true });
  const jsFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);

  let largest = null;
  for (const fileName of jsFiles) {
    if (!include({ fileName })) {
      continue;
    }
    const filePath = path.join(distAssetsDir, fileName);
    const stats = await fs.stat(filePath);
    if (!largest || stats.size > largest.bytes) {
      largest = {
        filePath,
        bytes: stats.size,
      };
    }
  }

  if (!largest) {
    throw new Error(`no ${label} found under ${path.relative(repoRoot, distAssetsDir)}`);
  }

  return largest;
}

async function resolveTargetDistDir(targetName) {
  const candidates = TARGET_DIST_CANDIDATES[targetName] || [`${targetName}/dist`];
  for (const relativeDist of candidates) {
    const distDir = path.join(repoRoot, relativeDist);
    if (await dirExists(distDir)) {
      return distDir;
    }
  }
  throw new Error(`dist directory not found for target "${targetName}"`);
}

async function main() {
  const baselineRaw = await fs.readFile(baselinePath, 'utf8');
  const baseline = JSON.parse(baselineRaw);
  const minReductionPercent = Number(baseline.minimumReductionPercent || 20);
  const targets = baseline.targets || {};
  const failures = [];
  const requested = process.argv.slice(2);
  const targetNames = requested.length > 0 ? [...new Set(requested)] : ['desktop', 'web', 'lab'];
  for (const name of targetNames) {
    if (!Object.hasOwn(TARGET_DIST_CANDIDATES, name) || !Object.hasOwn(targets, name)) {
      throw new Error(`unknown bundle budget target: ${name}`);
    }
  }

  for (const targetName of targetNames) {
    const targetBaseline = targets[targetName];
    const baselineBytes = Number(targetBaseline?.entryChunkBytes || 0);
    const explicitBudgetBytes = Number(targetBaseline?.entryBudgetBytes || 0);
    if (!targetBaseline || (!Number.isFinite(baselineBytes) || baselineBytes <= 0) && (!Number.isFinite(explicitBudgetBytes) || explicitBudgetBytes <= 0)) {
      failures.push(`${targetName}: missing entryChunkBytes or entryBudgetBytes`);
      continue;
    }

    const budgetBytes = Number.isFinite(explicitBudgetBytes) && explicitBudgetBytes > 0
      ? explicitBudgetBytes
      : Math.floor(baselineBytes * (1 - minReductionPercent / 100));
    if (targetName === 'desktop' || targetName === 'web') await checkStartup(targetName, targetBaseline.startupBudgetBytes, failures);
    const current = await readEntryChunkSize(targetName);
    const standaloneAsset = targetName === 'lab'
      ? await checkLabAgentCenter(current.html, targetBaseline.agentCenterAssetBudgetBytes, failures)
      : undefined;
    const largestAppChunk = await readLargestAppChunk(targetName, standaloneAsset);
    const maxLargestAppChunkBytes = Number(targetBaseline.maxLargestAppChunkBytes || 0);
    const maxLargestVendorChunkBytes = Number(targetBaseline.maxLargestVendorChunkBytes || 0);
    const vendorChunkBudgets = targetBaseline.vendorChunkBudgets || {};
    const largestVendorChunk =
      Number.isFinite(maxLargestVendorChunkBytes) && maxLargestVendorChunkBytes > 0
        ? await readLargestVendorChunk(targetName, Object.keys(vendorChunkBudgets))
        : null;
    const hasBaseline = Number.isFinite(baselineBytes) && baselineBytes > 0;
    const reductionPercent = hasBaseline ? ((baselineBytes - current.bytes) / baselineBytes) * 100 : null;
    const pass = current.bytes <= budgetBytes;
    const appChunkWithinLimit =
      Number.isFinite(maxLargestAppChunkBytes) && maxLargestAppChunkBytes > 0
        ? largestAppChunk.bytes <= maxLargestAppChunkBytes
        : true;
    const vendorChunkWithinLimit =
      Number.isFinite(maxLargestVendorChunkBytes) && maxLargestVendorChunkBytes > 0
        ? Boolean(largestVendorChunk && largestVendorChunk.bytes <= maxLargestVendorChunkBytes)
        : true;

    process.stdout.write(
      [
        `[bundle-size] ${targetName}`,
        `entry=${formatBytes(current.bytes)}`,
        hasBaseline ? `baseline=${formatBytes(baselineBytes)}` : 'baseline=n/a',
        `budget=${formatBytes(budgetBytes)}`,
        reductionPercent === null ? 'reduction=n/a' : `reduction=${reductionPercent.toFixed(2)}%`,
        `file=${path.relative(repoRoot, current.scriptPath).replace(/\\/g, '/')}`,
      ].join(' '),
    );
    process.stdout.write('\n');
    if (Number.isFinite(maxLargestAppChunkBytes) && maxLargestAppChunkBytes > 0) {
      process.stdout.write(
        [
          `[bundle-size] ${targetName}`,
          `largest-app=${formatBytes(largestAppChunk.bytes)}`,
          `max=${formatBytes(maxLargestAppChunkBytes)}`,
          `file=${path.relative(repoRoot, largestAppChunk.filePath).replace(/\\/g, '/')}`,
        ].join(' '),
      );
      process.stdout.write('\n');
    }
    if (largestVendorChunk && Number.isFinite(maxLargestVendorChunkBytes) && maxLargestVendorChunkBytes > 0) {
      process.stdout.write(
        [
          `[bundle-size] ${targetName}`,
          `largest-vendor=${formatBytes(largestVendorChunk.bytes)}`,
          `max=${formatBytes(maxLargestVendorChunkBytes)}`,
          `file=${path.relative(repoRoot, largestVendorChunk.filePath).replace(/\\/g, '/')}`,
        ].join(' '),
      );
      process.stdout.write('\n');
    }

    if (!pass) {
      failures.push(
        `${targetName}: entry chunk ${current.bytes} exceeds budget ${budgetBytes}`,
      );
    }
    if (!appChunkWithinLimit) {
      failures.push(
        `${targetName}: largest app chunk ${largestAppChunk.bytes} exceeds max ${maxLargestAppChunkBytes}`,
      );
    }
    if (!vendorChunkWithinLimit) {
      failures.push(
        `${targetName}: largest vendor chunk ${largestVendorChunk.bytes} exceeds max ${maxLargestVendorChunkBytes}`,
      );
    }
    for (const [prefix, budget] of Object.entries(vendorChunkBudgets)) {
      const bytes = Number(budget);
      if (!prefix.startsWith('vendor-') || !Number.isFinite(bytes) || bytes <= 0) {
        throw new Error(`${targetName}: invalid vendor chunk budget ${prefix}`);
      }
      const chunk = await readLargestChunk(targetName, ({ fileName }) => fileName.startsWith(prefix), `${prefix} vendor chunk`);
      process.stdout.write(`[bundle-size] ${targetName} ${prefix}=${formatBytes(chunk.bytes)} max=${formatBytes(bytes)}\n`);
      if (chunk.bytes > bytes) failures.push(`${targetName}: ${prefix} chunk ${chunk.bytes} exceeds max ${bytes}`);
    }
  }

  if (failures.length > 0) {
    process.stderr.write('bundle-size check failed:\n');
    for (const failure of failures) {
      process.stderr.write(`  - ${failure}\n`);
    }
    process.exitCode = 1;
    return;
  }

  process.stdout.write('bundle-size check passed\n');
}

main().catch((error) => {
  process.stderr.write(`check-bundle-size failed: ${String(error)}\n`);
  process.exitCode = 1;
});
