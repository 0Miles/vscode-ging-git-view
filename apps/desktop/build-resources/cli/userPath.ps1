# Adds a folder to, or removes it from, the user's PATH: the value Path under
# HKCU\Environment. The Windows installer runs it for the folder of GING's
# `ging` command (#710, installer.nsh): -Action Add on install, -Action Remove
# on uninstall.
#
# PowerShell rather than NSIS's own string handling: an NSIS string holds 1024
# characters, and a longer PATH read into one would be written back cut off.
# The value is read unexpanded and written back as the kind it was, so the
# user's %VARIABLE% entries stay as they are. Comparison ignores case and a
# trailing backslash, as Windows does.
param(
  [Parameter(Mandatory = $true)][ValidateSet('Add', 'Remove')][string]$Action,
  [Parameter(Mandatory = $true)][string]$Folder
)
$ErrorActionPreference = 'Stop'

$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $names = $key.GetValueNames()
  $exists = $names -contains 'Path'
  $current = if ($exists) {
    $key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  } else { '' }
  $kind = if ($exists) { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }

  $wanted = $Folder.TrimEnd('\')
  $entries = @($current -split ';' | Where-Object { $_ -ne '' })
  $others = @($entries | Where-Object { $_.TrimEnd('\') -ine $wanted })

  if ($Action -eq 'Add') {
    if ($others.Count -lt $entries.Count) { exit 0 }
    $next = @($entries) + $Folder
  } else {
    if ($others.Count -eq $entries.Count) { exit 0 }
    $next = $others
  }

  if ($next.Count -eq 0) {
    $key.DeleteValue('Path', $false)
  } else {
    $key.SetValue('Path', ($next -join ';'), $kind)
  }
} finally {
  $key.Dispose()
}
