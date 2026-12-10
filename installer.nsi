Unicode true
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "StrFunc.nsh"
${Using:StrFunc} StrTrimNewLines

!define APP_NAME "Riff Discord Controls"
!define APP_VERSION "1.2.0"
!define APP_PUBLISHER "Alaric"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\RiffDiscordControls"

Name "${APP_NAME}"
OutFile "dist\RiffDiscordControls-Setup-${APP_VERSION}.exe"
InstallDir "$LOCALAPPDATA\RiffDiscordControls"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
BrandingText "${APP_NAME} ${APP_VERSION}"
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "1.2.0.0"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} Setup"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"

Var RiffDataDir
Var RiffDirEdit
Var RiffDirBrowse

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Installation de ${APP_NAME}"
!define MUI_WELCOMEPAGE_TEXT "Cet assistant installe le plugin Riff Discord Controls et son panneau dans Vencord (Discord).$\r$\n$\r$\nRiff et Discord devront etre redemarres a la fin."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
Page custom RiffDirPageCreate RiffDirPageLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Installation terminee"
!define MUI_FINISHPAGE_TEXT "${APP_NAME} est installe.$\r$\n$\r$\nRedemarre Riff puis Discord pour charger le plugin et le panneau."
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "French"

Function .onInit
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

    ${NSD_CreateLabel} 0 0 100% 24u "Dossier de donnees de Riff (celui qui contient le dossier plugins) :"
    Pop $0
    ${NSD_CreateDirRequest} 0 30u 100% 14u "$RiffDataDir"
    Pop $RiffDirEdit
    ${NSD_CreateBrowseButton} 0 48u 100% 14u "Parcourir..."
    Pop $RiffDirBrowse
    ${NSD_OnClick} $RiffDirBrowse RiffDirBrowseClick
    ${NSD_CreateLabel} 0 70u 100% 30u "Detecte depuis la configuration de Riff. Modifie-le si necessaire."
    Pop $0

    nsDialogs::Show
FunctionEnd

Function RiffDirBrowseClick
    ${NSD_GetText} $RiffDirEdit $0
    nsDialogs::SelectFolderDialog "Choisir le dossier de donnees de Riff" "$0"
    Pop $1
    ${If} $1 != "error"
        ${NSD_SetText} $RiffDirEdit "$1"
    ${EndIf}
FunctionEnd

Function RiffDirPageLeave
    ${NSD_GetText} $RiffDirEdit $RiffDataDir
    ${If} $RiffDataDir == ""
        MessageBox MB_ICONEXCLAMATION "Choisis le dossier de donnees de Riff."
        Abort
    ${EndIf}
FunctionEnd

Section "-Application"
    SetOutPath "$INSTDIR"
    WriteUninstaller "$INSTDIR\uninstall.exe"

    SetOutPath "$INSTDIR\helpers"
    File "scripts\enable-riff-plugin.ps1"
    File "scripts\build-vencord.ps1"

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

Section "Plugin Riff (lecteur)" SEC_RIFF
    SectionIn RO

    SetOutPath "$RiffDataDir\plugins"
    File "payload\riff-discord-controls.js"

    SetDetailsPrint both
    DetailPrint "Activation du plugin dans Riff..."
    nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\enable-riff-plugin.ps1" -Mode Enable -PluginsDir "$RiffDataDir\plugins"'
    Pop $0
    SetDetailsPrint lastused

    ${If} $0 != "0"
        MessageBox MB_ICONEXCLAMATION "Impossible d'activer le plugin dans plugins.json (code $0). Verifie les droits sur $RiffDataDir\plugins." /SD IDOK
    ${EndIf}

    WriteRegStr HKCU "${UNINST_KEY}" "RiffDataDir" "$RiffDataDir"
SectionEnd

Section "Panneau Vencord (Discord)" SEC_VENCORD
    ${IfNot} ${FileExists} "$APPDATA\Vencord\package.json"
        MessageBox MB_ICONEXCLAMATION "Vencord (installation source) est introuvable dans $APPDATA\Vencord. Le panneau Discord ne sera pas installe." /SD IDOK
    ${Else}
        SetOutPath "$APPDATA\Vencord\src\userplugins\riffControls"
        File /r "payload\riffControls\*.*"

        SetDetailsPrint both
        DetailPrint "Compilation de Vencord (le panneau sera integre)..."
        nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\build-vencord.ps1" -VencordDir "$APPDATA\Vencord"'
        Pop $0
        SetDetailsPrint lastused

        ${If} $0 != "0"
            MessageBox MB_ICONEXCLAMATION "La compilation de Vencord a echoue (code $0).$\r$\n$\r$\nConsulte le log : $TEMP\RiffDiscordControls-build.log$\r$\nLes fichiers du plugin ont bien ete copies ; tu peux relancer la compilation manuellement." /SD IDOK
        ${EndIf}
    ${EndIf}
SectionEnd

LangString DESC_Riff ${LANG_FRENCH} "Installe le plugin dans Riff et l'active dans plugins.json."
LangString DESC_Vencord ${LANG_FRENCH} "Installe le panneau dans Vencord et recompile Vencord."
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
            DetailPrint "Desactivation du plugin dans Riff..."
            nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\enable-riff-plugin.ps1" -Mode Disable -PluginsDir "$RiffDataDir\plugins"'
            Pop $0
            SetDetailsPrint lastused
        ${EndIf}
    ${EndIf}

    RMDir /r "$APPDATA\Vencord\src\userplugins\riffControls"

    ${If} ${FileExists} "$APPDATA\Vencord\package.json"
        ${If} ${FileExists} "$INSTDIR\helpers\build-vencord.ps1"
            SetDetailsPrint both
            DetailPrint "Recompilation de Vencord sans le panneau..."
            nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\helpers\build-vencord.ps1" -VencordDir "$APPDATA\Vencord"'
            Pop $0
            SetDetailsPrint lastused
        ${EndIf}
    ${EndIf}

    DeleteRegKey HKCU "${UNINST_KEY}"
    Delete "$INSTDIR\uninstall.exe"
    RMDir /r "$INSTDIR"
SectionEnd
