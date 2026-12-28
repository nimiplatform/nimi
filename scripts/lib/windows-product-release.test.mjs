import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { copyFile, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createWindowsProductIdentity, verifyWindowsUnsignedInstaller, windowsNsisScript } from './windows-product-release.mjs';
import { verifyWindowsProductIdentity, validateWindowsProductIdentity } from '../../config/windows-product-identity.mjs';
import { hashProductFile } from './product-update-manifest.mjs';

export function engineeringPe(x64 = false, certificate = false) {
  const bytes = Buffer.alloc(1024); bytes.writeUInt16LE(0x5a4d,0); bytes.writeUInt32LE(128,0x3c); bytes.writeUInt32LE(0x4550,128); bytes.writeUInt16LE(x64 ? 0x8664 : 0x14c,132); bytes.writeUInt16LE(x64 ? 0x20b : 0x10b,152); bytes.writeUInt32LE(16,152+(x64 ? 108 : 92)); if (certificate) bytes.writeUInt32LE(512,152+(x64 ? 112 : 96)+32); return bytes;
}
test('unsigned setup architecture is separate from x64 product; unknown or certificate-bearing bytes fail', async () => {
  const root=await mkdtemp(path.join(os.tmpdir(),'nimi-windows-pe-')); try {
    for(const [index,bytes,good] of [[0,engineeringPe(),true],[1,engineeringPe(true),true],[2,engineeringPe(true,true),false],[3,Buffer.from('download events are not installer bytes'),false]]) {
      const file=path.join(root,`candidate${index}.part`); await writeFile(file,bytes); if(good) await verifyWindowsUnsignedInstaller(file); else await assert.rejects(verifyWindowsUnsignedInstaller(file),/UPDATE_INSTALLER_TRUST_FAILED/);
    }
  } finally { await rm(root,{recursive:true,force:true}); }
});
test('signed full inventory binds native dependencies, cohort and role; policy key is mandatory', async () => {
  const root=await mkdtemp(path.join(os.tmpdir(),'nimi-windows-identity-')); try {
    for(const file of ['Nimi.exe','runtime/nimi.exe','NimiProductUpdater.exe','resources/app.asar', 'runtime/resources/nimi-apps/desktop/nimi.app.yaml','resources/app.asar.unpacked/native.node']) { const target=path.join(root,file); await mkdir(path.dirname(target),{recursive:true}); await writeFile(target,`engineering ${file}`); }
    const key=generateKeyPairSync('ed25519'), publicKey=key.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64');
    const components={desktop:{version:'0.4.0',sha256:await hashProductFile(path.join(root,'resources/app.asar'))},runtime:{version:'0.4.0',sha256:await hashProductFile(path.join(root,'runtime/nimi.exe'))}};
    const input={root,version:'0.4.0',sourceRevision:'a'.repeat(40),components,privateKey:key.privateKey.export({type:'pkcs8',format:'pem'}),publicKey};
    const result=await createWindowsProductIdentity(input); assert.deepEqual(await verifyWindowsProductIdentity(result.envelope,publicKey),result.identity);
    assert.ok(result.identity.files['resources/app.asar.unpacked/native.node']);
    const files = { ...result.identity.files };
    delete files['runtime/resources/nimi-apps/desktop/nimi.app.yaml'];
    assert.throws(() => validateWindowsProductIdentity({ ...result.identity, files }), /UPDATE_COHORT_INVALID/);
    assert.throws(() => validateWindowsProductIdentity({ ...result.identity, schema: 'nimi-windows-product-identity/v1' }), /UPDATE_COHORT_INVALID/);
    assert.throws(() => validateWindowsProductIdentity({ ...result.identity, version: 'x', releaseId: 'nimi/vx' }), /UPDATE_VERSION_INVALID/);
    await assert.rejects(createWindowsProductIdentity({...input,publicKey:null}),/UPDATE_TRUST_NOT_CONFIGURED/);
    for(const name of ['../escape','resources/CON.txt','Nimi.exe:evil','nimi.exe']) assert.throws(()=>validateWindowsProductIdentity({...result.identity,files:{...result.identity.files,[name]:'a'.repeat(64)}}),/UPDATE_COHORT_INVALID/);
    await assert.rejects(verifyWindowsProductIdentity({...result.envelope,signature:'A'.repeat(88)},publicKey),/UPDATE_(SIGNATURE|METADATA)_INVALID/);
  } finally { await rm(root,{recursive:true,force:true}); }
});
test('formal generated installer secures bootstrap before extraction and never launches Home elevated', () => {
  const script=windowsNsisScript({root:'C:\\candidate\\$source',output:'C:\\candidate\\Nimi.exe',version:'0.4.0',extraction:{logicalBytes:4096,entries:8}});
  assert.ok(script.indexOf('SetFileSecurityW(w r0')<script.indexOf('\n  File "C:'));
  assert.ok(script.includes('RequestExecutionLevel admin')); assert.ok(script.includes('RunningX64')); assert.ok(script.includes('--install 0.4.0')); assert.ok(!script.includes('ExecShell')); assert.ok(script.includes('$$source'));
  assert.throws(()=>windowsNsisScript({root:'C:\\x',output:'C:\\x',version:'../arbitrary'}));
});

test('each generated attempt has its own bootstrap and every exit reaches bounded cleanup; current owner bypasses extract', () => {
  const script=windowsNsisScript({root:'C:\\candidate',output:'C:\\candidate\\Nimi.exe',version:'0.4.0',extraction:{logicalBytes:4096,entries:8}});
  assert.ok(!script.includes('ProductInstaller-0.4.0'));
  const create=script.indexOf('GetTempFileName $0'), owned=script.indexOf('StrCpy $7 1');
  assert.ok(create>0 && owned>create);
  const cleanup=script.slice(script.indexOf('\n  end:'));
  assert.ok(cleanup.includes('StrCmp $7 1 cleanup endmutex'));
  assert.ok(cleanup.includes('Delete "$0\\NimiProductUpdater.exe"'));
  assert.ok(cleanup.includes('Delete "$0\\nimi-product-identity.json"'));
  assert.ok(cleanup.includes('RMDir "$0"') && !cleanup.includes('RMDir /r'));
  assert.ok(script.indexOf('IntCmp $2 10 currentowner')<script.indexOf('\n  extract:'));
  assert.ok(script.indexOf('\n  currentowner:')>script.indexOf('File /r'));
  assert.ok(script.includes('Goto end\n  installfail:') && script.includes('SetErrorLevel $2\n  end:'));
  assert.ok(script.includes('--prepare 0.4.0 4096 8'));
  assert.ok(script.indexOf('--prepare 0.4.0 4096 8') < script.indexOf('File /r'));
  const extractBlock = script.slice(script.indexOf('\n  extract:'), script.indexOf('\n  currentowner:'));
  assert.ok(extractBlock.includes('CopyFiles /SILENT'));
  assert.ok(extractBlock.includes('IfErrors fail'));
  assert.ok(!extractBlock.includes('IfErrors installfail'));
});

test('installer exposes a confirmed, version-bound removal and keeps shortcuts in the installed product', () => {
  const script = windowsNsisScript({ root: 'C:\\payload', output: 'C:\\Nimi.exe', version: '0.4.0-rc.1', extraction: { logicalBytes: 4096, entries: 8 } });
  assert.match(script, /StrCmpS\s+\S+\s+"\/Uninstall"/u);
  assert.match(script, /MB_OKCANCEL.*MB_DEFBUTTON2.*IDOK/u);
  assert.ok(script.includes(`"$0\\NimiProductUpdater.exe" --uninstall 0.4.0-rc.1'`));
  assert.ok(script.slice(0, script.indexOf('--prepare')).includes('WriteUninstaller "$0\\Uninstall.exe"'));
  const create = script.indexOf('CreateShortcut "');
  assert.ok(create > script.indexOf('--install'));
  const beforeCreate = script.slice(script.indexOf('--install'), create);
  assert.ok(beforeCreate.includes('IShellLink::GetPath') && beforeCreate.includes('IShellLink::GetArguments'));
  assert.ok(beforeCreate.includes('SetOutPath "$PROGRAMFILES64\\Nimi\\Product\\0.4.0-rc.1"'));
  assert.ok(script.includes('CreateShortcut "$DESKTOP\\Nimi.lnk" "$PROGRAMFILES64\\Nimi\\Product\\0.4.0-rc.1\\Nimi.exe"'));
  assert.ok(script.includes('CreateShortcut "$SMPROGRAMS\\Nimi.lnk" "$PROGRAMFILES64\\Nimi\\Product\\0.4.0-rc.1\\Nimi.exe"'));
  assert.ok(script.includes('Delete "$DESKTOP\\Nimi.lnk"'));
  assert.ok(script.includes('Delete "$SMPROGRAMS\\Nimi.lnk"'));
  assert.doesNotMatch(script, /\$INSTDIR|\/REBOOTOK|RMDir \/r/iu);
});

test('standalone install shows progress and bilingual outcomes while updates and /S stay silent', async () => {
  const script = windowsNsisScript({ root: 'C:\\payload', output: 'C:\\Nimi.exe', version: '0.4.0', extraction: { logicalBytes: 4096, entries: 8 } });
  assert.ok(script.includes('SilentInstall normal'));
  assert.ok(!script.includes('SilentInstall silent'));
  const ui = await readFile(new URL('./windows-installer-ui.nsh', import.meta.url), 'utf8');
  assert.ok(ui.includes('MUI_PAGE_INSTFILES') && ui.includes('MUI_PAGE_FINISH'));
  assert.ok(ui.includes('IfSilent done'));
  assert.ok(script.slice(script.indexOf('aftermutex:')).includes('Call CheckInstallResult'));
  for (const key of [
    'CheckingSystem', 'CheckingFiles', 'ExtractingFiles', 'ConfiguringService', 'FinishingSetup',
    'SetupComplete', 'DiskFull', 'InstallInUse', 'CannotStop', 'CannotStart', 'ExpiredUpdate',
    'RequiresX64', 'InstallerBusy', 'PriorServiceConflict', 'VersionConflict', 'RepairActiveVersion', 'SetupFailed',
  ]) {
    assert.ok(ui.includes(`LangString ${key} \${LANG_ENGLISH}`), `missing English LangString ${key}`);
    assert.ok(ui.includes(`LangString ${key} \${LANG_SIMPCHINESE}`), `missing Chinese LangString ${key}`);
    assert.ok(ui.includes(`$(${key})`) || script.includes(`InstallStep ${key}`), `unreferenced LangString ${key}`);
  }
  for (const code of ['30', '31', '32', '33', '34', '36', '37', '38', '39', '42', '43']) {
    assert.ok(ui.includes(`$2 = ${code}`), `missing interactive handler for exit code ${code}`);
  }
  assert.ok(script.includes('IntCmp $2 258 busy fail fail'));
  assert.ok(script.includes('SetErrorLevel 36') && script.includes('SetErrorLevel 37'));
});

test('NSIS opens the wizard only for interactive setup and preserves silent failure codes', { skip: process.platform !== 'win32' }, async t => {
  if (spawnSync('makensis', ['/VERSION'], { windowsHide: true }).error?.code === 'ENOENT') return t.skip('makensis unavailable');
  const local = path.resolve('.nimi/local');
  await mkdir(local, { recursive: true });
  const dir = await mkdtemp(path.join(local, 'nsis-mode-'));
  try {
    const output = path.join(dir, 'mode.exe'), script = path.join(dir, 'mode.nsi');
    await mkdir(path.join(dir, 'resources'));
    await copyFile(path.resolve('apps/desktop/assets/nimi-home-symbol.ico'), path.join(dir, 'resources/nimi-home-symbol.ico'));
    const setup = windowsNsisScript({ root: dir, output, version: '0.4.0', extraction: { logicalBytes: 4096, entries: 8 } });
    // Compile the production pages and routing without any installer sections.
    // Stop at GUI initialization or return a known result from the silent path.
    const startup = setup.match(/^[\s\S]*?^Function \.onInit\n[\s\S]*?^FunctionEnd$/mu)[0];
    assert.doesNotMatch(startup, /^Section\b/mu);
    const probe = startup.replace('RequestExecutionLevel admin', 'RequestExecutionLevel user');
    assert.ok(probe.includes('RequestExecutionLevel user'));
    await writeFile(script, `!define MUI_CUSTOMFUNCTION_GUIINIT WizardEntered
${probe}
Function WizardEntered
  SetErrorLevel 40
  Quit
FunctionEnd
Section
  StrCmp $uninstall 1 removal
  SetErrorLevel 33
  Call CheckInstallResult
  Goto done
  removal:
  SetErrorLevel 41
  done:
SectionEnd
`);
    const options = { cwd: dir, windowsHide: true, env: { ...process.env, TEMP: dir, TMP: dir } };
    execFileSync('makensis', ['/NOCONFIG', '/INPUTCHARSET', 'UTF8', '/WX', '/V2', script], options);
    for (const [args, expected] of [
      [[], 40],
      [['/S'], 33],
      [['/UpdateJob=C:\\jobs\\update.json', `/UpdateHash=${'a'.repeat(64)}`], 33],
      [['/S', '/UpdateJob=C:\\jobs\\Nimi update.json', `/UpdateHash=${'a'.repeat(64)}`], 33],
      [['/Uninstall'], 41],
      [['/S', '/Uninstall'], 5],
      [['/Uninstall', '/D=C:\\other'], 5],
    ]) {
      const result = spawnSync(output, args, { ...options, timeout: 5_000 });
      assert.ifError(result.error);
      assert.equal(result.status, expected, args.join(' '));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('NSIS embeds a standalone uninstaller with only the protected bootstrap payload', { skip: process.platform !== 'win32' }, async t => {
  for (const [tool, arg] of [['makensis', '/VERSION'], ['7z', 'i']]) {
    if (spawnSync(tool, [arg], { windowsHide: true }).error?.code === 'ENOENT') return t.skip(`${tool} unavailable`);
  }
  const local = path.resolve('.nimi/local');
  await mkdir(local, { recursive: true });
  const dir = await mkdtemp(path.join(local, 'nsis-test-'));
  try {
    const root = path.join(dir, 'payload'), version = '0.4.0-rc.1';
    const output = path.join(dir, `Nimi-${version}-windows-amd64.exe`), script = path.join(dir, 'product.nsi');
    await mkdir(path.join(root, 'resources'), { recursive: true });
    await copyFile(path.resolve('apps/desktop/assets/nimi-home-symbol.ico'), path.join(root, 'resources/nimi-home-symbol.ico'));
    for (const name of ['Nimi.exe', 'NimiAppHost.exe', 'NimiProductUpdater.exe', 'nimi-product-identity.json']) {
      await writeFile(path.join(root, name), `fixture ${name}`);
    }
    // 7-Zip cannot list the nested WriteUninstaller image in every NSIS version.
    // Inspect it during compilation without ever executing either installer.
    const inspect = `!uninstfinalize '7z l -slt -ba "%1" > uninstaller.txt' = 0\n`;
    await writeFile(script, inspect + windowsNsisScript({ root, output, version, extraction: { logicalBytes: 4096, entries: 8 } }));
    const options = { cwd: dir, windowsHide: true, env: { ...process.env, TEMP: dir, TMP: dir } };
    execFileSync('makensis', ['/NOCONFIG', '/INPUTCHARSET', 'UTF8', '/WX', '/V2', script], options);
    await verifyWindowsUnsignedInstaller(output);
    const entries = text => [...text.matchAll(/^Path = (.+)$/gmu)].map(match => match[1]).sort();
    assert.deepEqual(entries(await readFile(path.join(dir, 'uninstaller.txt'), 'utf8')), [
      '$0\\NimiProductUpdater.exe', '$0\\nimi-product-identity.json', '$PLUGINSDIR\\System.dll',
    ]);
    const setup = entries(execFileSync('7z', ['l', '-slt', '-ba', output], options).toString());
    const product = setup.filter(name => name.includes('\\Product\\'));
    assert.deepEqual(product.map(name => path.basename(name)), ['Nimi.exe', 'NimiProductUpdater.exe', 'nimi-product-identity.json', 'nimi-home-symbol.ico']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
