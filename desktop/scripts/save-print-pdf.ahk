; AutoHotkey v1 — click Save on "Microsoft Print to PDF".
#NoEnv
#SingleInstance Force
SetTitleMatchMode, 2
WinWait, Print Output As, , 25
if ErrorLevel
  ExitApp
WinActivate, Print Output As
Sleep, 250
Send, !s
ExitApp
