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
#   - for the directory: child files and subdirectories INHERIT the lock
#     (ContainerInherit, ObjectInherit) so any future files created there
#     are not exposed to other users between lock-down runs.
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

  # Use inheritance flags so the rule propagates to child objects
  # (ContainerInherit + ObjectInherit) for directories, with PropagationFlags
  # None: ONE ACE covers "this folder + children". (InheritOnly would leave
  # the folder itself with zero Allow ACEs after inheritance protection is
  # enabled — the owner would lose access until takeown.) For files, the
  # inheritance flags are no-ops, so a single overload works for both.
  $isDir = (Get-Item $p).PSIsContainer
  $inheritanceFlags = [System.Security.AccessControl.InheritanceFlags]::None
  $propagationFlags = [System.Security.AccessControl.PropagationFlags]::None
  if ($isDir) {
    $inheritanceFlags = [System.Security.AccessControl.InheritanceFlags]`
      ([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor `
       [System.Security.AccessControl.InheritanceFlags]::ObjectInherit)
    $propagationFlags = [System.Security.AccessControl.PropagationFlags]::None
  }
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
    $me, "FullControl", $inheritanceFlags, $propagationFlags, "Allow")
  $acl.SetAccessRule($rule)
  Set-Acl -Path $p -AclObject $acl
  Write-Host "[OK] locked: $p (isDir=$isDir, inheritance=$inheritanceFlags)"
}

Write-Host "--- VERIFY ---"
foreach ($p in $paths) {
  if (Test-Path $p) {
    Write-Host "Path: $p"
    (Get-Acl $p).Access | ForEach-Object { "  " + $_.IdentityReference.Value + " | " + $_.FileSystemRights + " | Inherit=" + $_.InheritanceFlags }
    Write-Host "  InheritanceProtected: " + (Get-Acl $p).AreAccessRulesProtected
  }
}
