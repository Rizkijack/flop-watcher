# lock-down.ps1 — operator-only: ACL-lock the watcher key and technocore directory.
#
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File lock-down.ps1
#
# Locks:
#   - ~/.hermes/technocore/flop_watcher_key.json
#   - ~/.hermes/technocore
# to:
#   - only the current user: FullControl
#   - inheritance protection ON (no BUILTIN\Users or Authenticated Users read)
# Mirrors justshrimpagent's lock-down.ps1.

$ErrorActionPreference = "Stop"

$paths = @(
  "$env:USERPROFILE\.hermes\technocore\flop_watcher_key.json",
  "$env:USERPROFILE\.hermes\technocore"
)

$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User

foreach ($p in $paths) {
  if (-not (Test-Path $p)) {
    Write-Host "[SKIP] not found: $p"
    continue
  }
  $acl = Get-Acl $p
  $acl.SetAccessRuleProtection($true, $false)   # remove inherited ACEs
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
    $me, "FullControl", "Allow")
  $acl.SetAccessRule($rule)
  Set-Acl -Path $p -AclObject $acl
  Write-Host "[OK] locked: $p"
}

Write-Host "--- VERIFY ---"
foreach ($p in $paths) {
  if (Test-Path $p) {
    Write-Host "Path: $p"
    (Get-Acl $p).Access | ForEach-Object { "  " + $_.IdentityReference.Value + " | " + $_.FileSystemRights }
    Write-Host "  InheritanceProtected: " + (Get-Acl $p).AreAccessRulesProtected
  }
}
