import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { macosInstaller, windowsInstaller } from '../src/shared/download-assets.js';
import { DOWNLOAD_COPY, DownloadPageContent } from '../src/shared/download-content.js';

test('shared download content identifies actual platform assets and OS floors in both locales', () => {
  for (const locale of ['en', 'zh'] as const) {
    const download = DOWNLOAD_COPY[locale];
    assert.equal(download.meta.canonical, 'https://nimi.ai/download');
    assert.ok(macosInstaller && download.requirements.macos.includes(macosInstaller.minimumOsVersion));
    assert.ok(windowsInstaller && download.requirements.windows.includes(windowsInstaller.minimumOsVersion));
    assert.match(download.requirements.linux, /No installer|暂无安装包/u);
    assert.match(download.warning, /SHA-256/u);
    assert.match(download.warning, /no Authenticode signature|尚无 Authenticode 签名/u);
  }
});

test('rendered shared download content presents Beta scope, signing and sign-in requirements before direct installer CTAs', () => {
  for (const locale of ['en', 'zh'] as const) {
    const html = renderToStaticMarkup(
      createElement(MemoryRouter, {}, createElement(DownloadPageContent, { locale })),
    );
    const firstPrimaryAction = html.indexOf('class="release-primary-action"');
    const secondaryAction = html.indexOf('class="release-secondary-action" href="https://github.com/nimiplatform/nimi/releases"');
    const scope = html.indexOf('id="preview-scope"');
    const warning = html.indexOf('id="preview-warning"');
    assert.ok(firstPrimaryAction > 0 && secondaryAction > 0 && scope > 0 && warning > 0);
    assert.ok(scope < firstPrimaryAction && warning < firstPrimaryAction);
    assert.match(html.slice(scope, firstPrimaryAction), /0\.3\.0.*(?:full installer|完整安装包)/u);
    assert.match(html.slice(warning, firstPrimaryAction), /SHA-256/u);
    assert.match(html, /aria-describedby="preview-scope preview-warning"/);
    assert.match(html.slice(scope, firstPrimaryAction), /Nimi account|Nimi 账号/u);
    assert.match(html.slice(scope, firstPrimaryAction), /in your browser|在浏览器登录/u);
    assert.match(html.slice(warning, firstPrimaryAction), /SmartScreen/u);
    assert.match(html.slice(warning, firstPrimaryAction), /no Authenticode signature|尚无 Authenticode 签名/u);
    assert.match(html.slice(warning, firstPrimaryAction), /Do not install a development root certificate|请勿为此安装开发根证书/u);

    const installers = [...html.matchAll(/<a\b[^>]*href="([^"]*\/releases\/download\/[^"]+)"[^>]*>/g)];
    assert.deepEqual(installers.map((match) => match[1]), [
      windowsInstaller?.url,
      macosInstaller?.url,
      windowsInstaller?.url,
      macosInstaller?.url,
    ]);
    assert.ok(warning < installers[0]!.index);
    assert.match(installers[2]![0], /aria-describedby="requirements-windows preview-warning"/);
    const desktopHeading = html.indexOf('id="download-desktop"');
    assert.ok(desktopHeading > 0 && desktopHeading < installers[2]!.index);

    const macHtml = renderToStaticMarkup(
      createElement(MemoryRouter, {}, createElement(DownloadPageContent, { locale, initialPlatform: 'macos' })),
    );
    const macHeroActions = macHtml.slice(0, macHtml.indexOf('id="download-desktop"'));
    assert.ok(macosInstaller && macHeroActions.includes(macosInstaller.url));
    assert.ok(windowsInstaller && !macHeroActions.includes(windowsInstaller.url));
  }
});
