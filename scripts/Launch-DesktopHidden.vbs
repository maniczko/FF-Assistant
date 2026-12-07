Option Explicit

Dim fso, shell, procEnv, root, localAppData, launcherScript, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
Set procEnv = shell.Environment("PROCESS")

root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))

If Len(Trim(procEnv("FF_FAST_MODE_CONSENT"))) = 0 Then
    procEnv("FF_FAST_MODE_CONSENT") = "1"
End If
If Len(Trim(procEnv("FF_DESKTOP_AX_TRIAL"))) = 0 Then
    procEnv("FF_DESKTOP_AX_TRIAL") = "1"
End If
If Len(Trim(procEnv("FF_LIVE_BUDGET_FILE"))) = 0 Then
    procEnv("FF_LIVE_BUDGET_FILE") = root & "\config\acceptance-budget-2026-11-24.json"
End If
If Len(Trim(procEnv("FF_OPENAI_MODEL"))) = 0 Then
    procEnv("FF_OPENAI_MODEL") = "gpt-5.4-mini"
End If
If Len(Trim(procEnv("FF_LIVE_LEDGER_PATH"))) = 0 Then
    localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
    If Len(Trim(localAppData)) > 0 And InStr(localAppData, "%LOCALAPPDATA%") = 0 Then
        procEnv("FF_LIVE_LEDGER_PATH") = localAppData & "\FfAssistant-P0\acceptance-ledger.json"
    End If
End If
If Len(Trim(procEnv("FF_LATENCY"))) = 0 Then
    procEnv("FF_LATENCY") = "1"
End If
procEnv("FF_HIDDEN_HOST") = "1"

launcherScript = root & "\scripts\Start-Windows-LiveManual.ps1"
If Not fso.FileExists(launcherScript) Then
    MsgBox "Brak skryptu startowego FF Assistant: " & launcherScript, 16, "FF Assistant"
    WScript.Quit 1
End If

shell.CurrentDirectory = root
cmd = "powershell.exe -NoLogo -NoProfile -WindowStyle Hidden -STA -File """ & launcherScript & """ -DesktopMode Live"
shell.Run cmd, 0, False
