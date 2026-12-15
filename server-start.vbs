' Starts SITHUB as the shared server, the server's way: the SITHUB service when server-install.bat has made one
' (Windows then keeps it going), else server-run.bat in the background, with no window.
' The SITHUB shortcut on the server PC uses it (start-hidden.vbs), to start the server when it isn't running (e.g.
' after Stop server). If the server is already running, it does nothing, so running it twice is harmless.
Option Explicit

Dim sh, fso, dir
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir

' the SITHUB service (server-install.bat): started if it isn't running. Whoever is logged on here may start it.
If sh.Run("cmd /c sc query SITHUB >nul 2>&1", 0, True) = 0 Then
  ' (running, or on its way: starting, or about to be started again by Windows after a stop it didn't ask for)
  If sh.Run("cmd /c sc query SITHUB | findstr ""RUNNING PENDING"" >nul", 0, True) <> 0 Then
    If sh.Run("cmd /c sc start SITHUB >nul 2>&1", 0, True) <> 0 Then
      MsgBox "The SITHUB service didn't start." & vbCrLf & vbCrLf & _
        "Start ""SITHUB server"" in Services (services.msc), or restart the computer. What happened is in logs\sithub-service.wrapper.log in " & dir & ".", vbExclamation, "SITHUB server"
      WScript.Quit 1
    End If
  End If
  WScript.Quit 0
End If

If RunnerRunning() Then WScript.Quit 0
If sh.Run("cmd /c where node", 0, True) <> 0 Then
  MsgBox "Node.js was not found, so the SITHUB server can't start. Install it from https://nodejs.org.", vbExclamation, "SITHUB server"
  WScript.Quit 1
End If
' 0 = hidden window, False = don't wait. server-run.bat keeps it going and writes logs\server-run.log.
sh.Run "cmd /c """ & dir & "\server-run.bat""", 0, False

' True when server-run.bat is already running for this user (it runs from a copy in %TEMP%).
Function RunnerRunning()
  Dim wmi, procs
  RunnerRunning = False
  On Error Resume Next
  Set wmi = GetObject("winmgmts:\\.\root\cimv2")
  Set procs = wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name = 'cmd.exe' AND CommandLine LIKE '%cimanager-server-run.bat%'")
  If Err.Number = 0 Then RunnerRunning = (procs.Count > 0)
  On Error GoTo 0
End Function
