#!/usr/bin/env bash
# unlock-key.sh — operator-only: clear .genlock + make key writable
# so a fresh key generation is possible.
#
# USE THIS BEFORE running scripts/generate-key.mjs if you intend to
# rotate the watcher DID. The script does NOT delete the existing key
# file; generate-key.mjs will still refuse to overwrite (atomic 'wx'
# guard). To actually rotate, run scripts/rotate-key.sh instead.

set -euo pipefail
# Prefer Windows $USERPROFILE (native), fall back to $HOME on POSIX.
_KEYHOME="${USERPROFILE:-$HOME}"
KEY_DIR="${FLOP_WATCHER_KEY_DIR:-$_KEYHOME/.hermes/technocore}"
KEY_PATH="${FLOP_WATCHER_KEY_PATH:-$KEY_DIR/flop_watcher_key.json}"
LOCK_PATH="$KEY_DIR/.genlock"

if [ -f "$LOCK_PATH" ]; then
  rm "$LOCK_PATH"
  echo "# .genlock removed: $LOCK_PATH"
else
  echo "# no .genlock present (was already unlocked)"
fi

# Make writable again so generate-key's 'wx' open has a chance (it will
# still exit 3 on the atomic guard until the key file is removed).
if [ -f "$KEY_PATH" ]; then
  if chmod 0600 "$KEY_PATH" 2>/dev/null; then
    echo "# chmod 0600 applied to $KEY_PATH"
  fi
fi

echo "# to actually rotate, run scripts/rotate-key.sh (not this one)"
echo "DONE"
