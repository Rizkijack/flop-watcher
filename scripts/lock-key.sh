#!/usr/bin/env bash
# lock-key.sh — operator-only: place a .genlock marker in the key dir
# and mark the key file read-only so harnesses cannot accidentally
# regenerate the watcher DID.
#
# Idempotent. Safe to re-run.
#
# What it does:
#   1. writes ~/.hermes/technocore/.genlock (a small text marker; the
#      contents are NOT secret, just an "operator was here" stamp)
#   2. sets the key file itself to 0400 (read-only, owner-only) on POSIX;
#      on Windows (where chmod is partial), it ALSO creates an .owner.txt
#      marker the operator can check by hand
#   3. prints the current DID + fingerprint (verify before locking)
#
# To unlock (operator-only, for key rotation), use unlock-key.sh.

set -euo pipefail
# Prefer Windows $USERPROFILE (native), fall back to $HOME on POSIX.
_KEYHOME="${USERPROFILE:-$HOME}"
KEY_DIR="${FLOP_WATCHER_KEY_DIR:-$_KEYHOME/.hermes/technocore}"
KEY_PATH="${FLOP_WATCHER_KEY_PATH:-$KEY_DIR/flop_watcher_key.json}"
LOCK_PATH="$KEY_DIR/.genlock"

if [ ! -f "$KEY_PATH" ]; then
  echo "ERR key not found: $KEY_PATH" >&2
  echo "    run: node scripts/generate-key.mjs  (with FLOP_WATCHER_ALLOW_GENERATE=1 if .genlock exists from a prior host)" >&2
  exit 2
fi

# 1. Verify the key still parses + show its DID/fingerprint
node -e "
  const fs=require('fs');
  const k=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
  console.log('# locking: did=' + k.did + '  fp=' + k.fingerprint + '  room=' + (k.output_room||'(none)'));
" "$KEY_PATH"

# 2. Write the .genlock marker (idempotent; updates mtime).
{
  echo "# flop-watcher key-ownership lock"
  echo "# This marker is created by scripts/lock-key.sh (operator-only)."
  echo "# It tells generate-key.mjs that regeneration is operator-approved."
  echo "#"
  echo "host:    ${COMPUTERNAME:-$(hostname)}"
  echo "operator:${USER:-${USERNAME:-unknown}}"
  echo "locked:  $(date -u +%Y-%m-%dT%H:%M:%SZ)"
} > "$LOCK_PATH"

# 3. Best-effort read-only on the key file.
#    POSIX chmod works on macOS/Linux/git-bash. On native Windows the
#    ACL has to be set with PowerShell (see scripts/lock-down.ps1 from
#    the security-model). We DO NOT auto-fail if chmod is a no-op.
if chmod 0400 "$KEY_PATH" 2>/dev/null; then
  echo "# chmod 0400 applied to $KEY_PATH"
else
  echo "# chmod 0400 unavailable on this filesystem (Windows?). Use scripts/lock-down.ps1 for ACL."
fi

echo "# lock marker: $LOCK_PATH"
echo "DONE"
