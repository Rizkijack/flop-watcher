#!/usr/bin/env bash
# rotate-key.sh — operator-only, DANGER. Rotates the watcher DID.
#
# A rotation is a permanent identity change. Per docs/did-rotation-policy.md
# you must first:
#   1. publish a "key rotation" notice in the old output room
#   2. disclose on the operator's social handle
#   3. only THEN run this.
#
# What it does:
#   1. requires FLOP_WATCHER_ROTATE=1            (explicit consent flag)
#   2. backs up the CURRENT key to <dir>/backup-<timestamp>/flop_watcher_key.json
#      (so the old DID is never truly lost; store backups offline)
#   3. removes .genlock + the old key
#   4. re-runs generate-key.mjs (which now sees no key -> mints a fresh DID)
#   5. re-locks: writes a fresh .genlock + chmod 0400
#   6. prints the NEW did + fingerprint. It does NOT claim a room — that is
#      a separate deliberate step (scripts/claim-room.mjs <newRoom>).
#
# Set FLOP_WATCHER_ROTATE=1 to proceed; anything else aborts.

set -euo pipefail
# M-16 (audit 2026-08-27): the backup copy of the OLD private key was
# world-readable on POSIX (mkdir 0755 + cp 0644). Tight umask makes the
# backup dir 0700 / file 0600 for the whole script.
umask 077
if [ "${FLOP_WATCHER_ROTATE:-0}" != "1" ]; then
  echo "ABORT: rotation requires explicit FLOP_WATCHER_ROTATE=1" >&2
  echo "    this is a permanent identity change; see did-rotation-policy.md" >&2
  exit 5
fi

# Prefer Windows $USERPROFILE (native), fall back to $HOME on POSIX.
_KEYHOME="${USERPROFILE:-$HOME}"
KEY_DIR="${FLOP_WATCHER_KEY_DIR:-$_KEYHOME/.hermes/technocore}"
KEY_PATH="${FLOP_WATCHER_KEY_PATH:-$KEY_DIR/flop_watcher_key.json}"
LOCK_PATH="$KEY_DIR/.genlock"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
BK_DIR="$KEY_DIR/backup-$TS"

# 0. Preconditions
if [ ! -f "$KEY_PATH" ]; then
  echo "warn: no current key at $KEY_PATH; a fresh one will be minted"
fi
if [ -d "$BK_DIR" ]; then
  echo "ERR: backup dir already exists: $BK_DIR" >&2
  exit 6
fi

# 1. Backup current key (best-effort; must succeed if a key exists)
if [ -f "$KEY_PATH" ]; then
  mkdir -p "$BK_DIR"
  cp "$KEY_PATH" "$BK_DIR/flop_watcher_key.json"
  echo "# backed up old key -> $BK_DIR/flop_watcher_key.json"
  echo "# WARNING: STORE THIS BACKUP OFFLINE (it is the OLD did's private key)"
fi

# 2. Clear the lock + old key
rm -f "$LOCK_PATH" || true
rm -f "$KEY_PATH" || true
echo "# removed old key + .genlock (backed up first)"

# 3. Mint fresh key (co-owner guard would now reject without a lock, so we
#    bypass it — the operator set FLOP_WATCHER_ROTATE=1, which is the explicit
#    operator consent for this one action).
FLOP_WATCHER_ALLOW_GENERATE=1 node scripts/generate-key.mjs
echo ""

# 4. Re-lock
FLOP_WATCHER_KEY_DIR="$KEY_DIR" bash scripts/lock-key.sh

echo ""
echo "ROTATION DONE — new DID above. Re-claim a room with:"
echo "    node scripts/claim-room.mjs <newRoom> <$KEY_PATH>"
echo "Do NOT reuse the old room unless you still hold its owner key."
