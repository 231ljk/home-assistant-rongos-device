Unicode true
SetCompressor /FINAL lzma

!define APPNAME "Home Assistant"
!define APPVERSION "2026.1.5"
!define PUBLISHER "RongOS"

Name "${APPNAME}"
OutFile "HomeAssistant-2026.1.5-win64-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Home Assistant"
InstallDirRegKey HKCU "Software\Home Assistant" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUnInstDetails show
BrandingText ""

VIProductVersion "2026.1.5.0"
VIAddVersionKey /LANG=2052 "ProductName" "${APPNAME}"
VIAddVersionKey /LANG=2052 "CompanyName" "${PUBLISHER}"
VIAddVersionKey /LANG=2052 "FileDescription" "Home Assistant 桌面客户端"
VIAddVersionKey /LANG=2052 "FileVersion" "${APPVERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${APPVERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "RongOS"

!include "MUI2.nsh"
!define MUI_ICON "app.ico"
!define MUI_UNICON "app.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Home Assistant.exe"
!define MUI_FINISHPAGE_RUN_TEXT "启动 Home Assistant"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "MainSection" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "pkg\HomeAssistant\*.*"

  WriteUninstaller "$INSTDIR\Uninstall Home Assistant.exe"

  CreateDirectory "$SMPROGRAMS\Home Assistant"
  CreateShortCut "$SMPROGRAMS\Home Assistant\Home Assistant.lnk" "$INSTDIR\Home Assistant.exe" "" "$INSTDIR\app.ico" 0
  CreateShortCut "$SMPROGRAMS\Home Assistant\卸载.lnk" "$INSTDIR\Uninstall Home Assistant.exe"

  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Home Assistant" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Home Assistant" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Home Assistant" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Home Assistant" "UninstallString" '"$INSTDIR\Uninstall Home Assistant.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Home Assistant" "DisplayIcon" "$INSTDIR\app.ico"
  WriteRegStr HKCU "Software\Home Assistant" "InstallDir" "$INSTDIR"
SectionEnd

Section "Uninstall"
  Delete "$INSTDIR\Uninstall Home Assistant.exe"
  Delete "$INSTDIR\app.ico"
  RMDir /r "$INSTDIR"
  Delete "$SMPROGRAMS\Home Assistant\Home Assistant.lnk"
  Delete "$SMPROGRAMS\Home Assistant\卸载.lnk"
  RMDir "$SMPROGRAMS\Home Assistant"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Home Assistant"
  DeleteRegKey HKCU "Software\Home Assistant"
SectionEnd
