; Follow Microsoft's Execute In Explorer sample so the desktop user opens Home.
; https://learn.microsoft.com/windows/win32/shell/samples-execinexplorer
!define CLSID_ShellWindows {9BA05972-F6A8-11CF-A442-00A0C90A8F39}
!define IID_IShellWindows {85CB6900-4D95-11CF-960C-0080C7F4EE85}
!define SID_STopLevelBrowser {4C96BE40-915C-11CF-99D3-00AA004AE837}
!define IID_IShellBrowser {000214E2-0000-0000-C000-000000000046}
!define IID_IDispatch {00020400-0000-0000-C000-000000000046}
!define IID_IShellFolderViewDual {E7A1AF80-4D96-11CF-960C-0080C7F4EE85}
!define IID_IShellDispatch2 {A4C6892C-3BA9-11D2-9DEA-00C04FB16162}
!define SWC_DESKTOP 8
!define SWFO_NEEDDISPATCH 1
!define SVGIO_BACKGROUND 0

${NSISCOMIFACEDECL}IShellWindows FindWindowSW 15 (p,p,i,*i,i,*p)i
${NSISCOMIFACEDECL}IShellBrowser QueryActiveShellView 15 (*p)i
${NSISCOMIFACEDECL}IShellView GetItemObject 15 (i,g,*p)i
${NSISCOMIFACEDECL}IShellFolderViewDual get_Application 7 (*p)i
; The x86 installer passes each of ShellExecute's four VT_EMPTY VARIANTs
; by value on the stack as two zeroed 64-bit words.
!if ${NSIS_PTR_SIZE} != 4
  !error "OpenNimiHome requires the x86 NSIS stub"
!endif
${NSISCOMIFACEDECL}IShellDispatch2 ShellExecute 31 (p,l,l,l,l,l,l,l,l)i

; MUI can call the finish action while handling a synchronous window
; message. COM rejects outgoing calls then (RPC_E_CANTCALLOUT_ININPUTSYNCCALL).
; Remember the checked action and contact Explorer once the GUI has closed.
Var openHomeRequested
Function OpenNimiHome
  StrCpy $openHomeRequested 1
FunctionEnd

Function .onGUIEnd
  StrCmp $openHomeRequested 1 0 noLaunch
  System::Store "s"
  IfFileExists "${NimiHomeExe}" 0 failed
  System::Call 'ole32::CoCreateInstance(g "${CLSID_ShellWindows}", p 0, i ${CLSCTX_LOCAL_SERVER}, g "${IID_IShellWindows}", *p .r0)i'
  StrCmp $0 0 failed
  System::Call '*(l 0, l 0)p.r2'
  ${IShellWindows::FindWindowSW} $0 '($2,$2,${SWC_DESKTOP},,${SWFO_NEEDDISPATCH},.r1).r3'
  System::Free $2
  ${IUnknown::Release} $0 ""
  StrCmp $3 0 0 failed

  System::Call 'shlwapi::IUnknown_QueryService(p r1, g "${SID_STopLevelBrowser}", g "${IID_IShellBrowser}", *p .r0)i'
  ${IUnknown::Release} $1 ""
  StrCmp $0 0 failed
  ${IShellBrowser::QueryActiveShellView} $0 '(.r1)'
  ${IUnknown::Release} $0 ""
  StrCmp $1 0 failed
  ${IShellView::GetItemObject} $1 '(${SVGIO_BACKGROUND},"${IID_IDispatch}",.r0)'
  ${IUnknown::Release} $1 ""
  StrCmp $0 0 failed
  ${IUnknown::QueryInterface} $0 '("${IID_IShellFolderViewDual}",.r1)'
  ${IUnknown::Release} $0 ""
  StrCmp $1 0 failed
  ${IShellFolderViewDual::get_Application} $1 '(.r0)'
  ${IUnknown::Release} $1 ""
  StrCmp $0 0 failed
  ${IUnknown::QueryInterface} $0 '("${IID_IShellDispatch2}",.r1)'
  ${IUnknown::Release} $0 ""
  StrCmp $1 0 failed

  System::Call 'oleaut32::SysAllocString(w "${NimiHomeExe}")p.r2'
  StrCpy $3 -1
  ${If} $2 P<> 0
    ${IShellDispatch2::ShellExecute} $1 '($2,0,0,0,0,0,0,0,0).r3'
    System::Call 'oleaut32::SysFreeString(p r2)'
  ${EndIf}
  ${IUnknown::Release} $1 ""
  StrCmp $3 0 done
  failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "$(OpenHomeFailed)"
  done:
  System::Store "l"
  noLaunch:
FunctionEnd
