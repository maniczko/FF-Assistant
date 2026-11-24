#Requires AutoHotkey v2.0
#SingleInstance Force
#MaxThreadsPerHotkey 1
; F10 avoids conflict with the existing F9 script.
^!F10:: {
    try {
        Run('powershell.exe -NoLogo -NoProfile -NonInteractive -STA -File "' A_ScriptDir '\copy.ps1"', A_ScriptDir, 'Hide', &pid)
        handle := DllCall('OpenProcess', 'UInt', 0x1000, 'Int', false, 'UInt', pid, 'Ptr')
        if !handle {
            TrayTip('Nie udało się sprawdzić wyniku kopiowania.', 'Fireflies', 2)
            return
        }
        timedOut := ProcessWaitClose(pid, 12)
        if timedOut {
            ProcessClose(pid)
            DllCall('CloseHandle', 'Ptr', handle)
            TrayTip('Fireflies: przekroczono czas. Sprawdź aktywne nagranie.', 'Kopiowanie nieudane', 2)
        } else {
            exitCode := 1
            ok := DllCall('GetExitCodeProcess', 'Ptr', handle, 'UInt*', &exitCode)
            DllCall('CloseHandle', 'Ptr', handle)
            if (ok && exitCode = 0)
                TrayTip('Transkrypcja jest w schowku.', 'Fireflies', 1)
            else if (ok && exitCode = 2)
                TrayTip('Tekst skopiowano, ale nie potwierdzono przywrócenia panelu.', 'Fireflies', 2)
            else
                TrayTip('Nie udało się skopiować. Sprawdź panel i aktywne nagranie.', 'Fireflies', 2)
        }
    } catch {
        TrayTip('Nie udało się uruchomić kopiowania.', 'Fireflies', 2)
    }
}
