' Flight Deal Radar - launch the server with no console window.
' Task Scheduler runs this at logon. serve-quiet.bat would show a
' console window on its own; window style 0 hides it.
' ASCII only, same reason as the .bat file.
Option Explicit
Dim sh, here
Set sh = CreateObject("WScript.Shell")
here = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
sh.CurrentDirectory = here
sh.Run Chr(34) & here & "serve-quiet.bat" & Chr(34), 0, False
