; Only the Save Print Output As window. The small "Printing" progress
; box appears first and must be ignored. After 5 seconds: Ctrl+Alt+S.
#Requires AutoHotkey v2.0
#SingleInstance Force
SetTitleMatchMode 2
deadline := A_TickCount + 50000
Loop {
    if (A_TickCount > deadline)
        ExitApp()
    if WinExist("Save Print Output As") {
        Sleep 5000
        if !WinExist("Save Print Output As")
            ExitApp()
        Sleep 250
        name := "nostalgia_" A_Now ".pdf"
        try ControlSetText(name, "Edit1", "Save Print Output As")
        Sleep 150
        Send "^!s"
        Sleep 200
        if WinExist("Save Print Output As")
            Send "!s"
        ExitApp()
    }
    Sleep 200
}
