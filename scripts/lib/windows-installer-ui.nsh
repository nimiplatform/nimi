; The standalone installer owns these pages. /S and /Uninstall skip them.
!include "MUI2.nsh"
ManifestDPIAware true
BrandingText "Nimi"
ShowInstDetails show
!define MUI_ICON "${NimiIcon}"
!define MUI_UNICON "${NimiIcon}"
!define MUI_ABORTWARNING
!define MUI_ABORTWARNING_CANCEL_DEFAULT

Var installIssue
!define MUI_WELCOMEPAGE_TITLE "$(SetupTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(SetupIntro)"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowWelcomeIcon
!insertmacro MUI_PAGE_WELCOME
!define MUI_INSTFILESPAGE_ABORTHEADER_TEXT "$(InstallFailedTitle)"
!define MUI_INSTFILESPAGE_ABORTHEADER_SUBTEXT "$installIssue"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "$(SetupComplete)"
!define MUI_FINISHPAGE_TEXT "$(SetupCompleteText)"
!define MUI_FINISHPAGE_NOREBOOTSUPPORT
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "$(OpenHome)"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenNimiHome
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowFinishIcon
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
SetFont /LANG=${LANG_ENGLISH} "Segoe UI" 9
SetFont /LANG=${LANG_SIMPCHINESE} "Microsoft YaHei UI" 9

LangString SetupTitle ${LANG_ENGLISH} "Install $(^Name)"
LangString SetupTitle ${LANG_SIMPCHINESE} "安装 $(^Name)"
LangString SetupIntro ${LANG_ENGLISH} "Setup will install Nimi and its local service for everyone who uses this PC.$\r$\n$\r$\nInstallation folder$\r$\n$PROGRAMFILES64\Nimi$\r$\n$\r$\nQuit Nimi Home and all Nimi Apps, then choose Install."
LangString SetupIntro ${LANG_SIMPCHINESE} "将为这台电脑上的所有用户安装 Nimi 和本地服务。$\r$\n$\r$\n安装位置$\r$\n$PROGRAMFILES64\Nimi$\r$\n$\r$\n请先退出 Nimi Home 和所有 Nimi 应用。$\r$\n点击“安装”开始。"
LangString SetupComplete ${LANG_ENGLISH} "Nimi is installed"
LangString SetupComplete ${LANG_SIMPCHINESE} "Nimi 安装完成"
LangString SetupCompleteText ${LANG_ENGLISH} "Choose Finish to close setup. When you open Nimi, it starts its local service as needed."
LangString SetupCompleteText ${LANG_SIMPCHINESE} "点击“完成”关闭安装向导。$\r$\nNimi 会在需要时启动本地服务。"
LangString OpenHome ${LANG_ENGLISH} "Open Nimi"
LangString OpenHome ${LANG_SIMPCHINESE} "启动 Nimi"
LangString OpenHomeFailed ${LANG_ENGLISH} "Setup finished but could not open Nimi. Open the file below from File Explorer with your usual Windows account. If the file is missing, run setup again.$\r$\n$\r$\n${NimiHomeExe}"
LangString OpenHomeFailed ${LANG_SIMPCHINESE} "安装已完成，但未能启动 Nimi。请用平时登录的 Windows 账号，在文件资源管理器中打开以下文件。如果找不到文件，请重新安装。$\r$\n$\r$\n${NimiHomeExe}"

; Use the icon embedded in this setup executable on both full-window pages.
!macro NimiPageIcon page
  Function Show${page}Icon
    ShowWindow $mui.${page}Page.Image ${SW_HIDE}
    ${NSD_CreateIcon} 20u 57u 70u 65u ""
    Pop $0
    SetCtlColors $0 "" "${MUI_BGCOLOR}"
    LoadAndSetImage /EXERESOURCE /RESIZETOFITWIDTH $0 ${IMAGE_ICON} ${LR_SHARED} 103
  FunctionEnd
!macroend
!insertmacro NimiPageIcon Welcome
!insertmacro NimiPageIcon Finish

LangString CheckingSystem ${LANG_ENGLISH} "Checking this computer…"
LangString CheckingSystem ${LANG_SIMPCHINESE} "正在检查系统环境…"
LangString CheckingFiles ${LANG_ENGLISH} "Checking the installer and free disk space…"
LangString CheckingFiles ${LANG_SIMPCHINESE} "正在检查安装包和可用磁盘空间…"
LangString ExtractingFiles ${LANG_ENGLISH} "Extracting Nimi files…"
LangString ExtractingFiles ${LANG_SIMPCHINESE} "正在解压 Nimi 文件…"
LangString ConfiguringService ${LANG_ENGLISH} "Verifying files and configuring the local service…"
LangString ConfiguringService ${LANG_SIMPCHINESE} "正在验证文件并配置本地服务…"
LangString FinishingSetup ${LANG_ENGLISH} "Registering Nimi with Windows…"
LangString FinishingSetup ${LANG_SIMPCHINESE} "正在向 Windows 注册 Nimi…"

!macro InstallStep message
  SetDetailsPrint both
  DetailPrint "$(${message})"
  SetDetailsPrint none
!macroend

LangString InstallFailedTitle ${LANG_ENGLISH} "Nimi installation did not finish"
LangString InstallFailedTitle ${LANG_SIMPCHINESE} "Nimi 安装未完成"
LangString InstallErrorCode ${LANG_ENGLISH} "Installation failed (error $2)."
LangString InstallErrorCode ${LANG_SIMPCHINESE} "安装失败（错误码 $2）。"
LangString InstallerBusy ${LANG_ENGLISH} "Another Nimi installation or removal is in progress. Wait for it to finish and try again."
LangString InstallerBusy ${LANG_SIMPCHINESE} "另一个 Nimi 安装或卸载程序正在运行。请等待它完成后重试。"
LangString RequiresX64 ${LANG_ENGLISH} "This installer requires 64-bit Windows."
LangString RequiresX64 ${LANG_SIMPCHINESE} "此安装包需要 64 位 Windows。"
LangString CannotCopy ${LANG_ENGLISH} "Setup could not write the program files. Quit Nimi Home and all Nimi Apps, then try again."
LangString CannotCopy ${LANG_SIMPCHINESE} "无法写入程序文件。请退出 Nimi Home 和所有 Nimi 应用后重试。"
LangString CannotStop ${LANG_ENGLISH} "The local service could not stop. Quit Nimi Home and all Nimi Apps, then run setup again."
LangString CannotStop ${LANG_SIMPCHINESE} "未能停止本地服务。请退出 Nimi Home 和所有 Nimi 应用，再重新安装。"
LangString CannotStart ${LANG_ENGLISH} "The local service could not start. Restart Windows and run setup again."
LangString CannotStart ${LANG_SIMPCHINESE} "未能启动本地服务。请重启 Windows 后重新安装。"
LangString ExpiredUpdate ${LANG_ENGLISH} "This update has expired. Check for updates again in Nimi."
LangString ExpiredUpdate ${LANG_SIMPCHINESE} "此更新已过期。请在 Nimi 中重新检查更新。"
LangString DiskFull ${LANG_ENGLISH} "There is not enough disk space. Free up space on the drive containing $PROGRAMFILES64 and run setup again."
LangString DiskFull ${LANG_SIMPCHINESE} "可用磁盘空间不足。请在 $PROGRAMFILES64 所在的磁盘上腾出空间，再重新安装。"
LangString InstallInUse ${LANG_ENGLISH} "Quit Home and all Nimi Apps, then run this installer again."
LangString InstallInUse ${LANG_SIMPCHINESE} "请先退出 Home 和所有 Nimi 应用，再重新运行此安装程序。"
LangString PriorServiceConflict ${LANG_ENGLISH} "An existing NimiRuntime service or incompatible older Nimi version was found on this computer and cannot be upgraded in place.$\r$\n$\r$\nUninstall the older Nimi version (or remove a legacy local-development NimiRuntime service) first, then run this installer again. Your user data was not changed."
LangString PriorServiceConflict ${LANG_SIMPCHINESE} "这台电脑上已存在不兼容的旧版 Nimi 或本地开发版 NimiRuntime 服务，无法直接覆盖安装。$\r$\n$\r$\n请先卸载旧版 Nimi（若曾安装过本地开发版服务，请先停止并删除旧的 NimiRuntime 服务），再重新运行此安装程序。你的用户数据未被修改。"
LangString VersionConflict ${LANG_ENGLISH} "This update is incompatible with the installed version of Nimi. Check for updates again in Home."
LangString VersionConflict ${LANG_SIMPCHINESE} "此更新与已安装的 Nimi 版本不兼容。请在 Home 中重新检查更新。"
LangString RepairActiveVersion ${LANG_ENGLISH} "The active version of Nimi has missing or damaged files. Repair it using the latest official installer."
LangString RepairActiveVersion ${LANG_SIMPCHINESE} "当前使用的 Nimi 版本有文件缺失或损坏，请使用最新的正式安装包修复。"
LangString SetupFailed ${LANG_ENGLISH} "Quit Nimi Home and all Nimi Apps, then try again with the latest full installer."
LangString SetupFailed ${LANG_SIMPCHINESE} "请退出 Nimi Home 和所有 Nimi 应用，再用最新的完整安装包重试。"

Function CheckInstallResult
  IfSilent done
  GetErrorLevel $2
  IntCmp $2 0 done
  ${If} $2 = 30
    StrCpy $installIssue "$(CannotStop)"
  ${ElseIf} $2 = 31
    StrCpy $installIssue "$(CannotStart)"
  ${ElseIf} $2 = 32
    StrCpy $installIssue "$(ExpiredUpdate)"
  ${ElseIf} $2 = 33
    StrCpy $installIssue "$(DiskFull)"
  ${ElseIf} $2 = 34
    StrCpy $installIssue "$(InstallInUse)"
  ${ElseIf} $2 = 36
    StrCpy $installIssue "$(RequiresX64)"
  ${ElseIf} $2 = 37
    StrCpy $installIssue "$(InstallerBusy)"
  ${ElseIf} $2 = 38
    StrCpy $installIssue "$(PriorServiceConflict)"
  ${ElseIf} $2 = 39
    StrCpy $installIssue "$(SetupFailed)"
  ${ElseIf} $2 = 42
    StrCpy $installIssue "$(VersionConflict)"
  ${ElseIf} $2 = 43
    StrCpy $installIssue "$(RepairActiveVersion)"
  ${ElseIf} $installIssue == ""
    StrCpy $installIssue "$(SetupFailed)"
  ${EndIf}
  SetDetailsPrint both
  MessageBox MB_OK|MB_ICONSTOP|MB_SETFOREGROUND "$(InstallErrorCode)$\r$\n$\r$\n$installIssue"
  ; SetErrorLevel alone would still advance to the success page.
  Abort "$(InstallErrorCode)"
  done:
FunctionEnd
