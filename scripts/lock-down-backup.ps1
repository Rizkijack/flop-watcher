# lock-down-backup.ps1 — operator-only: ACL-lock an offline key backup.
#
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File lock-down-backup.ps1
#
# Locks G:\TECHNOCORE KEY\flop_watcher_key.json to:
#   - only the current user: FullControl
#   - inheritance protection ON (no BUILTIN\Users or Authenticated Users read)
# Mirrors lock-down.ps1 from ~/.hermes/technocore/ but targets the offline copy.

$ErrorActionPreference = "Stop"
$path = "G:\TECHNOCORE KEY\flop_watcher_key.json"
if (-not (Test-Path $path)) { Write-Error "backup not found: $path"; exit 2 }

$acl = Get-Acl $path
$acl.SetAccessRuleProtection($true, $false)   # remove inherited ACEs

$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
  $me, "FullControl", "Allow")
$acl.SetAccessRule($rule)
Set-Acl -Path $path -AclObject $acl

Write-Host "[OK] locked: $path"
Write-Host "--- VERIFY ---"
(Get-Acl $path).Access | ForEach-Object { $_.IdentityReference.Value + " | " + $_.FileSystemRights }
Write-Host "InheritanceProtected: " + (Get-Acl $path).AreAccessRulesProtected
