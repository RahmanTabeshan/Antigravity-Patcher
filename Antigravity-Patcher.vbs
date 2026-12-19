Option Explicit

Dim WshShell, fso, scriptDir, guiScript, nodePath, olderFound
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = scriptDir
guiScript = fso.BuildPath(scriptDir, "src\gui\server.js")

If Not fso.FileExists(guiScript) Then
    MsgBox "src\gui\server.js not found. Please run this launcher from the full application folder.", vbCritical, "Antigravity Patcher"
    WScript.Quit 1
End If

olderFound = False
nodePath = FindSupportedNode(olderFound)
If nodePath = "" Then
    If olderFound Then
        MsgBox "Installed Node.js is older than v22.12. Please install Node.js 22.12 or higher.", vbExclamation, "Antigravity Patcher"
    Else
        MsgBox "Node.js 22.12 or higher was not found on this system. Please install Node.js first.", vbExclamation, "Antigravity Patcher"
    End If
    WScript.Quit 1
End If

' Stop only node.exe processes running this project's src\gui\server.js or legacy font-gui.js before starting a fresh server
Dim psGuiPath, psLegacyGuiPath
psGuiPath = Replace(guiScript, "'", "''")
psLegacyGuiPath = Replace(fso.BuildPath(scriptDir, "font-gui.js"), "'", "''")
WshShell.Run "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command ""$m='" & psGuiPath & "'; $old='" & psLegacyGuiPath & "'; Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf($m, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_.CommandLine.IndexOf($old, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }""", 0, True

' Launch GUI server hidden using the verified Node.js 22.12+ binary
WshShell.Run """" & nodePath & """ """ & guiScript & """", 0, False

Function FindSupportedNode(ByRef sawOlder)
    Dim candidates(), count, pathEnv, parts, i, cand, rc
    count = 0
    sawOlder = False

    AddUniqueCandidate candidates, count, fso.BuildPath(WshShell.ExpandEnvironmentStrings("%ProgramFiles%"), "nodejs\node.exe")
    AddUniqueCandidate candidates, count, fso.BuildPath(WshShell.ExpandEnvironmentStrings("%ProgramFiles(x86)%"), "nodejs\node.exe")
    AddUniqueCandidate candidates, count, fso.BuildPath(WshShell.ExpandEnvironmentStrings("%LocalAppData%"), "Programs\nodejs\node.exe")

    pathEnv = WshShell.ExpandEnvironmentStrings("%PATH%")
    parts = Split(pathEnv, ";")
    For i = 0 To UBound(parts)
        cand = Trim(Replace(parts(i), """", ""))
        If cand <> "" Then
            AddUniqueCandidate candidates, count, fso.BuildPath(cand, "node.exe")
        End If
    Next

    For i = 0 To count - 1
        cand = candidates(i)
        If fso.FileExists(cand) Then
            rc = WshShell.Run("""" & cand & """ -e ""var p=process.versions.node.split('.').map(Number);process.exit((p[0]>22||(p[0]===22&&p[1]>=12))?0:2)""", 0, True)
            If rc = 0 Then
                FindSupportedNode = cand
                Exit Function
            ElseIf rc = 2 Then
                sawOlder = True
            End If
        End If
    Next

    FindSupportedNode = ""
End Function

Sub AddUniqueCandidate(ByRef arr, ByRef count, ByVal fullPath)
    Dim i, lowerPath
    If fullPath = "" Or InStr(fullPath, "%") > 0 Then Exit Sub
    lowerPath = LCase(fullPath)
    For i = 0 To count - 1
        If LCase(arr(i)) = lowerPath Then Exit Sub
    Next
    ReDim Preserve arr(count)
    arr(count) = fullPath
    count = count + 1
End Sub
