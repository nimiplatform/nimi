import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const installers = JSON.parse(read('config/published-installers.json'));
const { capabilities } = parse(read('config/platform-canonical-capability-catalog.yaml'));
const { providers } = parse(read('config/runtime-provider-capabilities.yaml'));
const cloud = providers.filter(p => p.runtime_plane === 'remote' && p.managed_connector_supported);
const { engines, packageManager } = JSON.parse(read('package.json'));
const versions = new Set(installers.map(target => target.version));
const releaseUrl = version => 'https://github.com/nimiplatform/nimi/releases/tag/nimi/v' + version;

test('published installers have dated changelog entries outside Unreleased', () => {
  const sections = read('CHANGELOG.md').split(/^## /mu);
  for (const version of versions) {
    const published = sections.find(section => section.startsWith('[' + version + '] - '));
    assert.ok(published && / - \d{4}-\d{2}-\d{2}$/mu.test(published.split('\n')[0])
      && published.replaceAll(/%2f/giu, '/').includes(releaseUrl(version)), 'Missing publication date or release link for ' + version);
    const pending = sections.find(section => section.startsWith('[Unreleased]'));
    assert.ok(!pending?.split('\n').some(line => /^#+ Preparing\b/iu.test(line) && line.includes(version)));
  }
});

for (const [lang, file] of [['en', 'README.md'], ['zh', 'README.zh-CN.md']]) {
  test(file + ' points to the published product, local sources and contributor toolchain', () => {
    const text = read(file);
    const links = [...text.matchAll(/(?:\]\(|(?:src|href)=")([^)"\s]+)/gu)].map(m => m[1]);
    // Releases can be withdrawn independently. Keep historical notes linkable.
    for (const url of links.filter(link => link.startsWith('https://github.com/nimiplatform/nimi/releases/download/'))) {
      assert.ok(installers.some(target => decodeURI(target.url.replaceAll(/%2f/giu, '/')) === decodeURI(url.replaceAll(/%2f/giu, '/'))), url);
    }
    const normalized = text.replaceAll(/%2f/giu, '/');
    for (const version of versions) {
      assert.ok(normalized.split('\n').some(line => line.includes('Nimi ' + version) && line.includes(releaseUrl(version) + ')')),
        'Missing matching product label and release link for ' + version);
    }
    for (const target of installers) {
      assert.ok(text.includes(target.minimumOsVersion), target.target);
    }
    for (const link of links) {
      if (/^(?:https?:|mailto:|#)/u.test(link)) continue;
      assert.ok(existsSync(new URL('../' + link.split('#')[0], import.meta.url)), link);
    }
    assert.ok(text.includes(engines.node));
    const [manager, version] = packageManager.split('@');
    assert.ok(text.includes(`${manager} \`${version}\``));
  });

  test(file + ' and its diagrams match capability and managed cloud catalogs', () => {
    const diagram = read('assets/readme/readme-capabilities-' + lang + '.svg');
    for (const { capabilityId } of capabilities) assert.ok(diagram.includes(capabilityId), capabilityId);
    for (const text of [read(file), diagram, read('assets/readme/readme-architecture-' + lang + '.svg')]) {
      assert.equal(Number(text.match(/(\d+) (?:AI [Cc]apabilities|项(?:统一)? AI 能力)/u)?.[1]), capabilities.length);
      assert.equal(Number(text.match(/(\d+) (?:managed cloud|built-in|种(?:托管)?云|种服务配置)/u)?.[1]), cloud.length);
    }
  });
}
