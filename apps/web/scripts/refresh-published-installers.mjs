import { execFileSync } from 'node:child_process';
import { mkdtemp, open, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { PRODUCT_UPDATE_POLICY as policy } from '../../../config/product-update-policy.mjs';
import { PRODUCT_TARGETS, readBoundedResponse, verifyProductEnvelope } from '../../../config/product-update-contract.mjs';
import { hashProductFile } from '../../../scripts/lib/product-update-manifest.mjs';

const [directory, sevenZip = '7z', bsdtar = 'tar'] = process.argv.slice(2);
if (!directory) throw new Error('Usage: refresh-published-installers <installer-directory> [7-Zip executable] [bsdtar executable]');

async function readBundledApps(file, target, temp) {
  const mac = target === 'macos-arm64';
  const payload = path.join(temp, 'Payload');
  if (mac) {
    const output = await open(payload, 'wx');
    try {
      execFileSync(bsdtar, ['-xOf', file, 'Nimi.component.pkg/Payload'], { stdio: ['ignore', output.fd, 'inherit'] });
    } finally {
      await output.close();
    }
  }
  const listing = mac
    ? execFileSync(bsdtar, ['-tf', payload], { encoding: 'utf8' }).split(/\r?\n/u)
    : execFileSync(sevenZip, ['l', '-slt', '-ba', '-sccUTF-8', file], { encoding: 'utf8' })
      .split(/\r?\n/u).filter((line) => line.startsWith('Path = ')).map((line) => line.slice(7));
  const apps = [];
  for (const entry of listing) {
    const name = entry.replaceAll('\\', '/');
    if (!/\/resources\/nimi-apps\/[^/]+\/nimi\.app\.yaml$/iu.test(name)) continue;
    const yaml = mac
      ? execFileSync(bsdtar, ['-xOf', payload, entry], { encoding: 'utf8' })
      : execFileSync(sevenZip, ['e', '-so', file, entry], { encoding: 'utf8' });
    const manifest = parse(yaml);
    if (typeof manifest?.app_id !== 'string' || !manifest.app_id) throw new Error(`Missing App ID in ${entry}`);
    if (manifest.disposition !== 'first_party_host_with_formal_app_self') apps.push(manifest.app_id);
  }
  return apps.sort();
}

const temp = await mkdtemp(path.join(tmpdir(), 'nimi-installer-inventory-'));
try {
  const installers = [];
  for (const target of PRODUCT_TARGETS) {
    const response = await fetch(`${policy.endpoint}/${policy.channel}/${target}/latest.json`, {
      redirect: 'error', signal: AbortSignal.timeout(policy.requestTimeoutMs),
    });
    if (response.status === 404 && (await response.json()).error === 'UPDATE_RELEASE_NOT_FOUND') continue;
    if (!response.ok) throw new Error(`Cannot read ${target} feed (HTTP ${response.status})`);
    const bytes = await readBoundedResponse(response, policy.maximumMetadataBytes);
    const release = await verifyProductEnvelope(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    if (release.target !== target || release.channel !== policy.channel) throw new Error(`Unexpected ${target} release`);
    const file = path.resolve(directory, release.asset.name);
    if ((await stat(file)).size !== release.asset.size || await hashProductFile(file) !== release.asset.sha256) {
      throw new Error(`Installer differs from signed metadata: ${release.asset.name}`);
    }
    installers.push({
      target, version: release.version, url: release.asset.url,
      minimumOsVersion: release.compatibility.minimumOsVersion, sha256: release.asset.sha256,
      bundledApps: await readBundledApps(file, target, temp),
    });
  }
  const destination = fileURLToPath(new URL('../../../config/published-installers.json', import.meta.url));
  const staged = destination + `.${process.pid}.tmp`;
  await writeFile(staged, JSON.stringify(installers, null, 2) + '\n', { flag: 'wx' });
  await rename(staged, destination);
} finally {
  await rm(path.join(temp, 'Payload'), { force: true });
  await rmdir(temp);
}
