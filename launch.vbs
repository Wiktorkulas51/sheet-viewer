Option Explicit
' Starts the viewer without a console window. Used by the Windows file association.
Dim shell, folder
If WScript.Arguments.Count = 0 Then WScript.Quit 1
Set shell = CreateObject("WScript.Shell")
folder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.Run """C:\Program Files\nodejs\node.exe"" """ & folder & "\server.mjs"" """ & WScript.Arguments(0) & """", 0, False
