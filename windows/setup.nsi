; From the repository root, after the Windows build:
;   python3 windows/brand.py
;   makensis -WX windows/setup.nsi
; Both setup and Uninstall.exe accept /S. Silent setup never launches the program.

Unicode true
!if /FileExists "${NSISDIR}\Stubs\lzma_solid-amd64-unicode"
  Target amd64-unicode
!endif
SetCompressor /SOLID lzma
RequestExecutionLevel user
ManifestDPIAware true
AllowSkipFiles off
SetFont "Segoe UI" 9

!include "MUI2.nsh"
!include "WinVer.nsh"
!include "x64.nsh"

!define PRODUCT "Mango Router"
!define VERSION "0.2.1"
!define RELEASE "${VERSION} Preview"
!define APP "Mango-Router.exe"
!define ICON "Mango-Router.ico"
!define LOCATION "$LOCALAPPDATA\Programs\${PRODUCT}"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\MangoRouter"

Name "${PRODUCT}"
BrandingText "${PRODUCT}  ·  ${RELEASE}"
OutFile "..\out\Mango-Router-Setup-${VERSION}-x64.exe"
InstallDir "${LOCATION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1049 "ProductName" "${PRODUCT}"
VIAddVersionKey /LANG=1049 "ProductVersion" "${RELEASE}"
VIAddVersionKey /LANG=1049 "FileDescription" "Установка ${PRODUCT} для Windows x64"
VIAddVersionKey /LANG=1049 "FileVersion" "${VERSION}.0"
VIAddVersionKey /LANG=1049 "LegalCopyright" "© Mango Router"

!define MUI_ICON "..\out\${ICON}"
!define MUI_UNICON "${MUI_ICON}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "..\out\mango-wizard.bmp"
!define MUI_TEXTCOLOR "19322E"
!define MUI_WELCOMEPAGE_TITLE "${PRODUCT}$\r$\n${RELEASE}"
!define MUI_WELCOMEPAGE_TEXT "Мастер установит программу для Xiaomi BE7000 (RC06) в ваш профиль Windows. Права администратора не нужны.$\r$\n$\r$\nУстановка не меняет настройки или прошивку роутера. Переход со штатной системы Xiaomi на Mango заблокирован.$\r$\n$\r$\nЕсли Mango Router уже открыт, закройте его перед обновлением."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Установка завершена"
!define MUI_FINISHPAGE_TEXT "Mango Router доступен в меню «Пуск».$\r$\nДля проверки подключите компьютер к сети роутера."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP}"
!define MUI_FINISHPAGE_RUN_TEXT "Запустить Mango Router"
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION DesktopShortcut
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Создать ярлык на рабочем столе"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!insertmacro MUI_PAGE_FINISH

!define MUI_UNCONFIRMPAGE_TEXT_TOP "Закройте Mango Router. Мастер удалит программу и её ярлыки из вашего профиля Windows. Настройки роутера сохранятся."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"

!macro Fail message
  MessageBox MB_OK|MB_ICONSTOP "${message}" /SD IDOK
  SetErrorLevel 2
  Abort
!macroend

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${IsNativeAMD64}
    !insertmacro Fail "Для Mango Router нужна Windows 10 или 11 на компьютере с процессором x64."
  ${EndIf}
  SetRegView 64
  SetShellVarContext current
  StrCpy $INSTDIR "${LOCATION}"
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  ${If} $0 != $INSTDIR
    ${If} ${FileExists} "$INSTDIR\${APP}"
    ${OrIf} ${FileExists} "$INSTDIR\${ICON}"
    ${OrIf} ${FileExists} "$INSTDIR\Uninstall.exe"
      !insertmacro Fail "В папке $INSTDIR уже есть файлы с такими именами. Переместите их и повторите установку."
    ${EndIf}
  ${EndIf}
FunctionEnd

; Preserve existing shortcuts, including the user's desktop choice on upgrade.
!macro AddShortcut folder flag
  ${IfNot} ${FileExists} "${folder}\${PRODUCT}.lnk"
    ClearErrors
    CreateShortcut "${folder}\${PRODUCT}.lnk" "$INSTDIR\${APP}" "" "$INSTDIR\${ICON}"
    ${IfNot} ${Errors}
      WriteRegDWORD HKCU "${ARP}" "${flag}" 1
    ${EndIf}
  ${EndIf}
!macroend

Function DesktopShortcut
  !insertmacro AddShortcut "$DESKTOP" "DesktopShortcut"
FunctionEnd

Section "Mango Router" Program
  SectionGetSize ${Program} $0
  ClearErrors
  SetOutPath "$INSTDIR"
  File "..\out\${APP}"
  File "..\out\${ICON}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${ARP}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${RELEASE}"
  WriteRegStr HKCU "${ARP}" "Publisher" "${PRODUCT}"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\${ICON}"
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${ARP}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${ARP}" "NoModify" 1
  WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
  WriteRegDWORD HKCU "${ARP}" "EstimatedSize" $0
  ${If} ${Errors}
    !insertmacro Fail "Не удалось завершить установку. Закройте Mango Router и повторите попытку."
  ${EndIf}
  !insertmacro AddShortcut "$SMPROGRAMS" "StartShortcut"
SectionEnd

Section "Uninstall"
  SetRegView 64
  SetShellVarContext current
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  ${If} $INSTDIR != "${LOCATION}"
  ${OrIf} $0 != $INSTDIR
    !insertmacro Fail "Установка Mango Router в этой папке не найдена. Файлы сохранены."
  ${EndIf}

  ClearErrors
  Delete "$INSTDIR\${APP}"
  ${If} ${Errors}
    !insertmacro Fail "Не удалось удалить программу. Закройте Mango Router и повторите попытку."
  ${EndIf}
  ReadRegDWORD $0 HKCU "${ARP}" "DesktopShortcut"
  ${If} $0 == 1
    Delete "$DESKTOP\${PRODUCT}.lnk"
  ${EndIf}
  ReadRegDWORD $0 HKCU "${ARP}" "StartShortcut"
  ${If} $0 == 1
    Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  ${EndIf}
  Delete "$INSTDIR\${ICON}"
  Delete "$INSTDIR\Uninstall.exe"
  DeleteRegKey HKCU "${ARP}"
  RMDir "$INSTDIR"
SectionEnd
