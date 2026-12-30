# Registers the viewer for the current user. Windows protects the default app choice,
# so picking "Zawsze" in "Otwórz za pomocą" stays with the user.
param([switch]$Uninstall)
$id = 'SheetViewer.Document'
$classes = 'HKCU:\Software\Classes'
$capabilities = 'HKCU:\Software\SheetViewer\Capabilities'
$types = '.csv', '.tsv', '.xlsx', '.xlsm', '.xls', '.ods'

if ($Uninstall) {
  Remove-Item "$classes\$id", 'HKCU:\Software\SheetViewer' -Recurse -ErrorAction SilentlyContinue
  Remove-ItemProperty 'HKCU:\Software\RegisteredApplications' -Name 'SheetViewer' -ErrorAction SilentlyContinue
  foreach ($t in $types) { Remove-ItemProperty "$classes\$t\OpenWithProgids" -Name $id -ErrorAction SilentlyContinue }
} else {
  $command = "`"$env:SystemRoot\System32\wscript.exe`" //B //Nologo `"$PSScriptRoot\launch.vbs`" `"%1`""
  New-Item "$classes\$id\DefaultIcon", "$classes\$id\Application", "$classes\$id\shell\open\command", "$capabilities\FileAssociations" -Force | Out-Null
  Set-Item "$classes\$id" 'Arkusz'
  Set-Item "$classes\$id\DefaultIcon" "$PSScriptRoot\icon.ico"
  Set-ItemProperty "$classes\$id\Application" ApplicationName 'Mini arkusz'
  Set-ItemProperty "$classes\$id\Application" ApplicationIcon "$PSScriptRoot\icon.ico"
  Set-ItemProperty "$classes\$id\shell\open" FriendlyAppName 'Mini arkusz'
  Set-Item "$classes\$id\shell\open\command" $command
  Set-ItemProperty $capabilities ApplicationName 'Mini arkusz'
  Set-ItemProperty $capabilities ApplicationDescription 'Edycja CSV i podgląd Excela'
  if (-not (Test-Path 'HKCU:\Software\RegisteredApplications')) { New-Item 'HKCU:\Software\RegisteredApplications' | Out-Null }
  Set-ItemProperty 'HKCU:\Software\RegisteredApplications' SheetViewer 'Software\SheetViewer\Capabilities'
  foreach ($t in $types) {
    New-Item "$classes\$t\OpenWithProgids" -Force:(-not (Test-Path "$classes\$t\OpenWithProgids")) -ErrorAction SilentlyContinue | Out-Null
    New-ItemProperty "$classes\$t\OpenWithProgids" -Name $id -Value '' -PropertyType String -Force | Out-Null
    Set-ItemProperty "$capabilities\FileAssociations" $t $id
  }
}
Add-Type -Namespace Win -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);'
[Win.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
