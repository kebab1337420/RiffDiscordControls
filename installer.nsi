Unicode true
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "StrFunc.nsh"
${Using:StrFunc} StrTrimNewLines

!define APP_NAME "Riff Discord Controls"
!define APP_VERSION "1.2.11"
!define APP_PUBLISHER "kebab1337420"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\RiffDiscordControls"

Name "${APP_NAME}"
OutFile "dist\RiffDiscordControls-Setup-${APP_VERSION}.exe"
InstallDir "$LOCALAPPDATA\RiffDiscordControls"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
BrandingText "${APP_NAME} ${APP_VERSION}"
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "1.2.11.0"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} Setup"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"

Var RiffDataDir
Var RiffDirEdit
Var RiffDirBrowse
Var ResultOK
Var VencordOK
Var RiffOK
Var ResultMsg

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Installing ${APP_NAME}"
!define MUI_WELCOMEPAGE_TEXT "This assistant installs the Riff Discord Controls plugin and its panel in Vencord (Discord).$\r$\n$\r$\nRiff and Discord will need to be restarted when it finishes."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
Page custom RiffDirPageCreate RiffDirPageLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Installation complete"
!define MUI_FINISHPAGE_TEXT "${APP_NAME} is installed.$\r$\n$\r$\nRestart Riff and then Discord to load the plugin and the panel."
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Function .onInit
    StrCpy $ResultOK "1"
    StrCpy $VencordOK "0"
    StrCpy $RiffOK "0"
    StrCpy $ResultMsg ""
    InitPluginsDir
    File /oname=$PLUGINSDIR\detect-riff-dir.ps1 "scripts\detect-riff-dir.ps1"
    nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\detect-riff-dir.ps1"'
    Pop $0
    Pop $1
    ${If} $0 == "0"
        ${StrTrimNewLines} $RiffDataDir $1
    ${EndIf}
    ${If} $RiffDataDir == ""
        StrCpy $RiffDataDir "$LOCALAPPDATA\Riff"
    ${EndIf}
FunctionEnd

Function RiffDirPageCreate
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
        Abort
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 24u "Riff data directory (the one containing the plugins folder):"
    Pop $0
    ${NSD_CreateDirRequest} 0 30u 100% 14u "$RiffDataDir"
    Pop $RiffDirEdit
    ${NSD_CreateBrowseButton} 0 48u 100% 14u "Browse..."
    Pop $RiffDirBrowse
    ${NSD_OnClick} $RiffDirBrowse RiffDirBrowseClick
    ${NSD_CreateLabel} 0 70u 100% 30u "Detected from the Riff configuration. Edit it if needed."
    Pop $0

    nsDialogs::Show
FunctionEnd

Function RiffDirBrowseClick
    ${NSD_GetText} $RiffDirEdit $0
    nsDialogs::SelectFolderDialog "Choose the Riff data directory" "$0"
    Pop $1
    ${If} $1 != "error"
        ${NSD_SetText} $RiffDirEdit "$1"
    ${EndIf}
FunctionEnd

Function RiffDirPageLeave
    ${NSD_GetText} $RiffDirEdit $RiffDataDir
    ${If} $RiffDataDir == ""
        MessageBox MB_ICONEXCLAMATION "Please choose the Riff data directory."
        Abort
    ${EndIf}
FunctionEnd

Section "-Application"
    SetOutPath "$INSTDIR"
    WriteUninstaller "$INSTDIR\uninstall.exe"

    SetOutPath "$INSTDIR\helpers"
    File "scripts\enable-riff-plugin.ps1"
    File "scripts\build-vencord.ps1"
    File "scripts\finalize-install.ps1"

    WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
    WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
    WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
    WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\uninstall.exe"
    WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
    WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
    WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Riff plugin (player)" SEC_RIFF
    SectionIn RO

    SetOutPath "$RiffDataDir\plugins"
    File "payload\riff-discord-controls.js"

    SetDetailsPrint both
    DetailPrint "Enabling the plugin in Riff..."
    nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\enable-riff-plugin.ps1" -Mode Enable -PluginsDir "$RiffDataDir\plugins"'
    Pop $0
    SetDetailsPrint lastused

    ${If} $0 != "0"
        StrCpy $ResultOK "0"
        StrCpy $RiffOK "0"
        StrCpy $ResultMsg "Could not enable the Riff plugin in plugins.json."
        MessageBox MB_ICONEXCLAMATION "Could not enable the plugin in plugins.json (code $0). Check permissions on $RiffDataDir\plugins." /SD IDOK
    ${Else}
        StrCpy $RiffOK "1"
    ${EndIf}

    WriteRegStr HKCU "${UNINST_KEY}" "RiffDataDir" "$RiffDataDir"
SectionEnd

Section "Vencord panel (Discord)" SEC_VENCORD
    ${IfNot} ${FileExists} "$APPDATA\Vencord\package.json"
        StrCpy $ResultOK "0"
        StrCpy $VencordOK "0"
        StrCpy $ResultMsg "Vencord was not found; the Discord panel was not installed."
        MessageBox MB_ICONEXCLAMATION "Vencord (source installation) was not found in $APPDATA\Vencord. The Discord panel will not be installed." /SD IDOK
    ${Else}
        SetOutPath "$APPDATA\Vencord\src\userplugins\riffControls"
        File /r "payload\riffControls\*.*"

        SetDetailsPrint both
        DetailPrint "Building Vencord (the panel will be integrated)..."
        nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\build-vencord.ps1" -VencordDir "$APPDATA\Vencord"'
        Pop $0
        SetDetailsPrint lastused

        ${If} $0 == "0"
            StrCpy $VencordOK "1"
        ${Else}
            StrCpy $VencordOK "0"
            StrCpy $ResultOK "0"
            StrCpy $ResultMsg "Vencord build failed."
            MessageBox MB_ICONEXCLAMATION "Vencord build failed (code $0).$\r$\n$\r$\nCheck the log: $TEMP\RiffDiscordControls-build.log$\r$\nThe plugin files were copied successfully; you can rebuild manually." /SD IDOK
        ${EndIf}
    ${EndIf}
SectionEnd

Function WriteInstallResult
    ${If} $VencordOK != "1"
        StrCpy $ResultOK "0"
    ${EndIf}
    ${If} $RiffOK != "1"
        StrCpy $ResultOK "0"
    ${EndIf}

    nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\finalize-install.ps1" -VencordDir "$APPDATA\Vencord" -Marker "riff-controls-build-1.2.11" -RiffPluginPath "$RiffDataDir\plugins\riff-discord-controls.js" -ResultPath "$LOCALAPPDATA\RiffDiscordControls\install-result.json" -Version "${APP_VERSION}" -RiffEnabled "$RiffOK" -VencordBuild "$VencordOK"'
    Pop $0
    Pop $1

    ${If} $0 == "0"
        StrCpy $ResultOK "1"
        StrCpy $ResultMsg ""
    ${Else}
        StrCpy $ResultOK "0"
        StrCpy $ResultMsg "Installation checks failed. See the install result file."
    ${EndIf}
FunctionEnd

Function .onInstSuccess
    Call WriteInstallResult
    ${If} $ResultOK != "1"
        MessageBox MB_ICONEXCLAMATION "Installation finished with checks: $ResultMsg Result: $LOCALAPPDATA\\RiffDiscordControls\\install-result.json" /SD IDOK
    ${EndIf}
FunctionEnd

Function .onInstFailed
    StrCpy $RiffOK "0"
    StrCpy $VencordOK "0"
    Call WriteInstallResult
FunctionEnd

LangString DESC_Riff ${LANG_ENGLISH} "Installs the plugin in Riff and enables it in plugins.json."
LangString DESC_Vencord ${LANG_ENGLISH} "Installs the panel in Vencord and rebuilds Vencord."
!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
!insertmacro MUI_DESCRIPTION_TEXT ${SEC_RIFF} $(DESC_Riff)
!insertmacro MUI_DESCRIPTION_TEXT ${SEC_VENCORD} $(DESC_Vencord)
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
    ReadRegStr $RiffDataDir HKCU "${UNINST_KEY}" "RiffDataDir"

    ${If} $RiffDataDir != ""
        Delete "$RiffDataDir\plugins\riff-discord-controls.js"
        ${If} ${FileExists} "$INSTDIR\helpers\enable-riff-plugin.ps1"
            SetDetailsPrint both
            DetailPrint "Disabling the plugin in Riff..."
            nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\enable-riff-plugin.ps1" -Mode Disable -PluginsDir "$RiffDataDir\plugins"'
            Pop $0
            SetDetailsPrint lastused
        ${EndIf}
    ${EndIf}

    RMDir /r "$APPDATA\Vencord\src\userplugins\riffControls"

    ${If} ${FileExists} "$APPDATA\Vencord\package.json"
        ${If} ${FileExists} "$INSTDIR\helpers\build-vencord.ps1"
            SetDetailsPrint both
            DetailPrint "Rebuilding Vencord without the panel..."
            nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\build-vencord.ps1" -VencordDir "$APPDATA\Vencord"'
            Pop $0
            SetDetailsPrint lastused
        ${EndIf}
    ${EndIf}

    DeleteRegKey HKCU "${UNINST_KEY}"
    Delete "$INSTDIR\uninstall.exe"
    RMDir /r "$INSTDIR"
SectionEnd
