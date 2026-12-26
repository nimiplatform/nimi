import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { hashProductFile } from './product-update-manifest.mjs';
import { PRODUCT_UPDATE_POLICY } from '../../config/product-update-policy.mjs';
import { validateWindowsProductIdentity } from '../../config/windows-product-identity.mjs';
import { ProductUpdateError } from '../../config/product-update-contract.mjs';

export { verifyWindowsUnsignedInstaller } from '../../config/windows-product-installer.mjs';

export async function createWindowsProductIdentity({ root, version, sourceRevision, components, privateKey, publicKey = PRODUCT_UPDATE_POLICY.publicKey }) {
  if (!publicKey) throw new ProductUpdateError('UPDATE_TRUST_NOT_CONFIGURED');
  const files = {};
  let logicalBytes = 0, entries = 1;
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name), info = await lstat(file);
      entries++;
      if (info.isSymbolicLink()) throw new ProductUpdateError('UPDATE_COHORT_INVALID');
      if (info.isDirectory()) { await visit(file); continue; }
      if (!info.isFile()) throw new ProductUpdateError('UPDATE_COHORT_INVALID');
      files[path.relative(root, file).split(path.sep).join('/')] = await hashProductFile(file);
      logicalBytes += info.size;
    }
  }
  await visit(root);
  const identity = validateWindowsProductIdentity({ schema: 'nimi-windows-product-identity/v2', releaseId: `nimi/v${version}`, version, channel: 'beta', target: 'windows-amd64', sourceRevision, components, files });
  const payload = Buffer.from(JSON.stringify(identity));
  if (payload.length > PRODUCT_UPDATE_POLICY.maximumMetadataBytes) throw new ProductUpdateError('UPDATE_COHORT_INVALID');
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519' || createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64') !== publicKey) throw new ProductUpdateError('UPDATE_SIGNATURE_INVALID');
  const envelope = { payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64') };
  // Build input embedded in the admitted NSIS bytes; no new installed identity
  // field or persistent size ledger is needed for the extraction preflight.
  return { identity, envelope, extraction: { logicalBytes: logicalBytes + Buffer.byteLength(JSON.stringify(envelope)) + 1, entries: entries + 1 } };
}

export function windowsNsisScript({ root, output, version, extraction }) {
  // NSIS is code, not a shell. All interpolation is constrained and dollars
  // and quotes are escaped as NSIS literals. The installer has no URL entry.
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:beta|rc)\.[1-9]\d*)?$/u.test(version)) throw new Error('Invalid version');
  if (!Number.isSafeInteger(extraction?.logicalBytes) || extraction.logicalBytes <= 0
    || !Number.isSafeInteger(extraction?.entries) || extraction.entries <= 0) throw new Error('Invalid extraction budget');
  const literal = (v) => {
    if (/[\r\n\0]/u.test(String(v))) throw new Error('Invalid installer path');
    return String(v).replaceAll('$', () => '$$').replaceAll('"', () => '$\\"');
  };
  const syncShortcut = (linkPath, id) => `  ; Read the raw link target without resolving or launching it. Leave a
  ; replaced or customized shortcut alone, even if it has the same name.
  IfFileExists "${linkPath}" sc_inspect_${id}
  StrCmp $uninstall 1 sc_done_${id} sc_change_${id}
  sc_inspect_${id}:
  !insertmacro ComHlpr_CreateInProcInstance \${CLSID_ShellLink} \${IID_IShellLink} r4 ""
  StrCmp $4 0 sc_done_${id}
  \${IUnknown::QueryInterface} $4 '("\${IID_IPersistFile}",.r5)'
  StrCmp $5 0 sc_release_${id}
  \${IPersistFile::Load} $5 '("${linkPath}",\${STGM_READ}).r1'
  \${IUnknown::Release} $5 ""
  StrCmp $1 0 0 sc_release_${id}
  \${IShellLink::GetPath} $4 '(.r5,\${NSIS_MAX_STRLEN},0,4).r1'
  StrCmp $1 0 0 sc_release_${id}
  \${IShellLink::GetArguments} $4 '(.r6,\${NSIS_MAX_STRLEN}).r1'
  \${IUnknown::Release} $4 ""
  StrCmp $1 0 0 sc_done_${id}
  StrCmp $6 "" 0 sc_done_${id}
  StrCmp $5 "$PROGRAMFILES64\\Nimi\\Product\\${version}\\Nimi.exe" sc_change_${id}
  !if \${setup}
  ; Installation may refresh an older version directly under Product.
  StrCmp $uninstall 1 sc_done_${id}
  \${GetParent} $5 $1
  StrCmp $5 "$1\\Nimi.exe" 0 sc_done_${id}
  \${GetParent} $1 $6
  StrCmp $6 "$PROGRAMFILES64\\Nimi\\Product" 0 sc_done_${id}
  \${GetFileName} $1 $6
  StrCmp $6 "" sc_done_${id}
  StrCmp $6 "." sc_done_${id}
  StrCmp $6 ".." sc_done_${id} sc_change_${id}
  !else
  Goto sc_done_${id}
  !endif
  sc_release_${id}:
  \${IUnknown::Release} $4 ""
  Goto sc_done_${id}
  sc_change_${id}:
  !if \${setup}
  StrCmp $uninstall 1 sc_delete_${id}
  ; CreateShortcut stores $OUTDIR, including when --prepare skipped extraction.
  SetOutPath "$PROGRAMFILES64\\Nimi\\Product\\${version}"
  IfErrors fail
  ; A locked optional shortcut must not turn a successful update into recovery.
  CreateShortcut "${linkPath}" "$PROGRAMFILES64\\Nimi\\Product\\${version}\\Nimi.exe"
  ClearErrors
  Goto sc_done_${id}
  sc_delete_${id}:
  !endif
  Delete "${linkPath}"
  IfErrors fail
  sc_done_${id}:`;
  return `Unicode true
!include "x64.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "Win\\COM.nsh"
!define UninstallKey "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Nimi"
!define NimiHomeExe "$PROGRAMFILES64\\Nimi\\Product\\${version}\\Nimi.exe"
!define NimiIcon "${literal(path.join(root, 'resources', 'nimi-home-symbol.ico'))}"
Name "Nimi ${version} Beta"
OutFile "${literal(output)}"
RequestExecutionLevel admin
SilentInstall normal
SilentUninstall silent
!include "${literal(path.join(import.meta.dirname, 'windows-installer-ui.nsh'))}"
!include "${literal(path.join(import.meta.dirname, 'windows-installer-launch.nsh'))}"
LangString RemovePrompt \${LANG_ENGLISH} "Uninstall Nimi and its local service from this computer?$\\r$\\n$\\r$\\nYour accounts, models and App data will be kept. Quit Home and all Nimi Apps before choosing OK."
LangString RemovePrompt \${LANG_SIMPCHINESE} "要从这台电脑卸载 Nimi 和本地服务吗？$\\r$\\n$\\r$\\n账号、模型和应用数据都会保留。请先退出 Home 和所有 Nimi 应用，再点“确定”。"
LangString Removed \${LANG_ENGLISH} "Nimi and its local service have been uninstalled. Your accounts, models and App data are still on this computer."
LangString Removed \${LANG_SIMPCHINESE} "已卸载 Nimi 和本地服务。账号、模型和应用数据仍保留在这台电脑上。"
LangString InUse \${LANG_ENGLISH} "Quit Home and all Nimi Apps, then try uninstalling again."
LangString InUse \${LANG_SIMPCHINESE} "请先退出 Home 和所有 Nimi 应用，再重新卸载。"
LangString RemovalPending \${LANG_ENGLISH} "Windows is still removing the Nimi service. Close any open Services window, then try uninstalling again."
LangString RemovalPending \${LANG_SIMPCHINESE} "Windows 仍在移除 Nimi 服务。如果打开了“服务”窗口，请先关闭它，稍后再试。"
LangString StopFailed \${LANG_ENGLISH} "Nimi could not stop its local service. Try uninstalling again."
LangString StopFailed \${LANG_SIMPCHINESE} "未能停止 Nimi 本地服务。请重新卸载。"
LangString RemoveFailed \${LANG_ENGLISH} "Uninstall did not finish. Try again from Installed apps or run the matching full installer with /Uninstall."
LangString RemoveFailed \${LANG_SIMPCHINESE} "卸载未完成。请从“已安装的应用”重试，或用同版本完整安装包加 /Uninstall 参数重试。"
Var uninstall

Function .onInit
  ; Route removal before showing any setup pages. NSIS itself handles /S
  ; for the updater, which owns consent, diagnostics and reopening Home.
  \${GetParameters} $4
  System::Call 'shlwapi::StrStrIW(w r4, w "/Uninstall")p.r2'
  IntCmp $2 0 checkUpdate
  StrCmpS $4 "/Uninstall" 0 invalid
  ; NSIS strips a trailing /D= override from $CMDLINE.
  System::Call 'kernel32::GetCommandLineW()w.r1'
  StrCmpS $1 $CMDLINE 0 invalid
  SetSilent silent
  StrCpy $uninstall 1
  Return
  checkUpdate:
  System::Call 'shlwapi::StrStrIW(w r4, w "/UpdateJob=")p.r2'
  IntCmp $2 0 done
  SetSilent silent
  done:
  Return
  invalid:
  SetErrorLevel 5
  Quit
FunctionEnd

Var registered
!macro RegisterUninstaller
  WriteRegStr HKLM "\${UninstallKey}" "DisplayVersion" "${version}"
  WriteRegStr HKLM "\${UninstallKey}" "DisplayIcon" "\${NimiHomeExe}"
  WriteRegStr HKLM "\${UninstallKey}" "UninstallString" '"$PROGRAMFILES64\\Nimi\\Uninstall.exe"'
  WriteRegStr HKLM "\${UninstallKey}" "DisplayName" "Nimi"
!macroend

!macro RunProduct setup
  \${GetParameters} $4
  !if \${setup}
  StrCmp $uninstall 1 confirm
  \${GetOptions} $4 "/UpdateJob=" $5
  \${GetOptions} $4 "/UpdateHash=" $6
  !insertmacro InstallStep CheckingSystem
  Goto begin
  !else
  StrCmp $4 "" confirm
  SetErrorLevel 5
  Quit
  !endif
  confirm:
  StrCpy $uninstall 1
  MessageBox MB_OKCANCEL|MB_ICONQUESTION|MB_DEFBUTTON2|MB_SETFOREGROUND "$(RemovePrompt)" IDOK begin
  SetErrorLevel 2
  Quit
  begin:
  StrCpy $7 0
  ; Serialize machine-wide installer/SCM mutation. A cache receipt never
  ; supplies exclusivity or permission to overlap a still active installer.
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\\NimiProductInstaller")p.r3'
  IntCmp $3 0 fail
  System::Call 'kernel32::WaitForSingleObject(p r3, i 0)i.r2'
  IntCmp $2 0 locked
  IntCmp $2 128 locked
  IntCmp $2 258 busy fail fail
  locked:
  \${IfNot} \${RunningX64}
    Goto wrongarch
  \${EndIf}
  SetShellVarContext all
  SetRegView 64
  StrCmp $uninstall 1 0 bootstrap
  ; Older installers did not register. Only ERROR_FILE_NOT_FOUND permits
  ; absence. Otherwise verify both fields before changing the product.
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000002, w "\${UninstallKey}", i 0, i 0x101, *p .r4)i.r2'
  IntCmp $2 2 bootstrap
  IntCmp $2 0 +2
  Goto fail
  System::Call 'advapi32::RegCloseKey(p r4)'
  ReadRegStr $4 HKLM "\${UninstallKey}" "DisplayVersion"
  StrCmpS $4 "${version}" 0 fail
  ReadRegStr $4 HKLM "\${UninstallKey}" "UninstallString"
  StrCmp $4 '"$PROGRAMFILES64\\Nimi\\Uninstall.exe"' 0 fail
  StrCpy $registered 1
  bootstrap:
  CreateDirectory "$PROGRAMFILES64\\Nimi"
  System::Call 'kernel32::GetFileAttributesW(w "$PROGRAMFILES64\\Nimi")i.r2'
  IntOp $2 $2 & 0x400
  IntCmp $2 0 +2
  Goto fail
  System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w "O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)", i 1, *p .r1, p 0)i.r2'
  IntCmp $2 0 fail
  System::Call 'advapi32::SetFileSecurityW(w "$PROGRAMFILES64\\Nimi", i 0x80000005, p r1)i.r2'
  System::Call 'kernel32::LocalFree(p r1)'
  IntCmp $2 0 fail
  ClearErrors
  GetTempFileName $0 "$PROGRAMFILES64\\Nimi"
  IfErrors fail
  Delete "$0"
  CreateDirectory "$0"
  IfErrors fail
  StrCpy $7 1
  ; Secure owner and DACL BEFORE extracting executable helper bytes. The
  ; bootstrap directory is administrative and no user-controlled temp path.
  System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w "O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)", i 1, *p .r1, p 0)i.r2'
  IntCmp $2 0 fail
  System::Call 'advapi32::SetFileSecurityW(w r0, i 0x80000005, p r1)i.r2'
  System::Call 'kernel32::LocalFree(p r1)'
  IntCmp $2 0 fail
  SetOutPath "$0"
  IfErrors fail
  SetOverwrite try
  File "${literal(path.join(root, 'NimiProductUpdater.exe'))}"
  File "${literal(path.join(root, 'nimi-product-identity.json'))}"
  SetOverwrite on
  IfErrors fail
  !if \${setup}
  StrCmp $uninstall 1 remove
  ; Allocate the uninstaller before the extraction space check and SCM change.
  WriteUninstaller "$0\\Uninstall.exe"
  IfErrors fail
  !insertmacro InstallStep CheckingFiles
  StrCmp $5 "" standaloneprepare
  ExecWait '"$0\\NimiProductUpdater.exe" --prepare ${version} ${extraction.logicalBytes} ${extraction.entries} "$5" $6' $2
  Goto prepared
  standaloneprepare:
  ExecWait '"$0\\NimiProductUpdater.exe" --prepare ${version} ${extraction.logicalBytes} ${extraction.entries}' $2
  prepared:
  IfErrors fail
  IntCmp $2 10 currentowner
  IntCmp $2 0 extract installfail installfail
  extract:
  ClearErrors
  !insertmacro InstallStep ExtractingFiles
  StrCpy $installIssue "$(CannotCopy)"
  SetOutPath "$PROGRAMFILES64\\Nimi\\Product\\${version}"
  IfErrors fail
  ; A locked file must take the normal cleanup path. Do not let the native
  ; Abort/Retry/Ignore dialog skip cleanup or continue with a partial copy.
  SetOverwrite try
  SetDetailsPrint textonly
  File /r /x NimiAppHost.exe "${literal(root)}\\*"
  SetDetailsPrint none
  SetOverwrite on
  IfErrors fail
  CopyFiles /SILENT "\${NimiHomeExe}" "$PROGRAMFILES64\\Nimi\\Product\\${version}\\NimiAppHost.exe"
  IfErrors fail
  StrCpy $installIssue ""
  currentowner:
  !insertmacro InstallStep ConfiguringService
  StrCmp $5 "" standaloneinstall
  ExecWait '"$0\\NimiProductUpdater.exe" --install ${version} "$5" $6' $2
  Goto installed
  standaloneinstall:
  ExecWait '"$0\\NimiProductUpdater.exe" --install ${version}' $2
  installed:
  IfErrors fail
  IntCmp $2 0 +2
  Goto installfail
  !insertmacro InstallStep FinishingSetup
  System::Call 'kernel32::MoveFileExW(w "$0\\Uninstall.exe", w "$PROGRAMFILES64\\Nimi\\Uninstall.exe", i 1)i.r1'
  IntCmp $1 0 fail
  !insertmacro RegisterUninstaller
  IfErrors fail
  Goto shortcut
  remove:
  !endif
  ExecWait '"$0\\NimiProductUpdater.exe" --uninstall ${version}' $2
  IfErrors fail
  IntCmp $2 0 shortcut installfail installfail
  shortcut:
${syncShortcut('$DESKTOP\\Nimi.lnk', 'desktop')}
${syncShortcut('$SMPROGRAMS\\Nimi.lnk', 'startmenu')}
  StrCmp $uninstall 1 unregister complete
  unregister:
  StrCmp $registered 1 0 complete
  ; RegDeleteKeyEx removes only a single key, never a subtree.
  System::Call 'advapi32::RegDeleteKeyExW(p 0x80000002, w "\${UninstallKey}", i 0x100, i 0)i.r1'
  StrCmp $1 0 0 fail
  Delete "$PROGRAMFILES64\\Nimi\\Uninstall.exe"
  IfErrors 0 complete
  ; A locked uninstaller must stay discoverable for a retry.
  !insertmacro RegisterUninstaller
  Goto fail
  complete:
  SetErrorLevel 0
  Goto end
  wrongarch:
  SetErrorLevel 36
  Goto end
  busy:
  SetErrorLevel 37
  Goto end
  fail:
  SetErrorLevel 5
  Goto end
  installfail:
  SetErrorLevel $2
  end:
  ; Only this attempt's unique bootstrap, on success and failure. Unknown
  ; entries are retained because RMDir is non-recursive.
  StrCmp $7 1 cleanup endmutex
  cleanup:
  SetOutPath "$PROGRAMFILES64\\Nimi"
  Delete "$0\\NimiProductUpdater.exe"
  Delete "$0\\nimi-product-identity.json"
  !if \${setup}
  StrCmp $uninstall 1 +2
  Delete "$0\\Uninstall.exe"
  !endif
  RMDir "$0"
  endmutex:
  IntCmp $3 0 aftermutex
  System::Call 'kernel32::ReleaseMutex(p r3)'
  System::Call 'kernel32::CloseHandle(p r3)'
  aftermutex:
  !if \${setup}
  StrCmp $uninstall 1 removalResult
  Call CheckInstallResult
  Goto done
  removalResult:
  !endif
  GetErrorLevel $2
  \${If} $2 = 0
    MessageBox MB_OK|MB_ICONINFORMATION|MB_SETFOREGROUND "$(Removed)"
  \${ElseIf} $2 = 34
    MessageBox MB_OK|MB_ICONEXCLAMATION|MB_SETFOREGROUND "$(InUse)"
  \${ElseIf} $2 = 35
    MessageBox MB_OK|MB_ICONEXCLAMATION|MB_SETFOREGROUND "$(RemovalPending)"
  \${ElseIf} $2 = 30
    MessageBox MB_OK|MB_ICONEXCLAMATION|MB_SETFOREGROUND "$(StopFailed)"
  \${Else}
    MessageBox MB_OK|MB_ICONEXCLAMATION|MB_SETFOREGROUND "$(RemoveFailed)"
  \${EndIf}
  !if \${setup}
  done:
  !endif
!macroend

Section
  !insertmacro RunProduct 1
SectionEnd

Section "Uninstall"
  !insertmacro RunProduct 0
SectionEnd
`;
}
