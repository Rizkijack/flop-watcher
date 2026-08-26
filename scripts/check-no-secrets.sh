#!/usr/bin/env bash
# ============================================================================
# check-no-secrets.sh — pre-commit / CI guard for flop-watcher
# ----------------------------------------------------------------------------
# Fails loudly if any tracked file looks like a secret, key, or sensitive
# runtime state. Run before any push, and in CI on every PR.
#
# Patterns policed:
#   - PEM private key headers (BEGIN PRIVATE KEY / ENCRYPTED PRIVATE KEY)
#   - Any tracked file matching a secret-extension pattern
#   - Common env-var-style secret assignment (KEY=... at start of line)
#
# Usage:
#   bash scripts/check-no-secrets.sh            # check tracked files
#   bash scripts/check-no-secrets.sh --staged   # check staged files only
#   bash scripts/check-no-secrets.sh --all      # check every file in tree
#
# Exit codes:
#   0 = clean
#   1 = at least one secret pattern matched
# ============================================================================

set -u
SCOPE="${1:-tracked}"

red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
ylw() { printf '\033[33m%s\033[0m\n' "$*"; }

ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$ROOT" || exit 1

case "$SCOPE" in
  --staged)
    mapfile -t FILES < <(git diff --cached --name-only --diff-filter=ACM)
    ylw "Scanning staged files (${#FILES[@]})..."
    ;;
  --all)
    mapfile -t FILES < <(find . -type f -not -path './.git/*' | sed 's|^\./||')
    ylw "Scanning every file in tree (${#FILES[@]})..."
    ;;
  *)
    mapfile -t FILES < <(git ls-files)
    ylw "Scanning tracked files (${#FILES[@]})..."
    ;;
esac

# --- Pattern 1: PEM private key headers ---
PEM_PATTERN='-----BEGIN (ENCRYPTED )?((ED25519|ED 25519|EC|RSA|OPENSSH|DSA|PGP) )?PRIVATE KEY( BLOCK)?-----'
PEM_HITS=$(grep -rIEHn "$PEM_PATTERN" "${FILES[@]}" 2>/dev/null || true)

# --- Pattern 2: files whose NAME matches a secret extension ---
NAME_HITS=""
for f in "${FILES[@]}"; do
  case "$f" in
    *.ed25519.pem|*_ed25519.pem|*.ed25519.key|*_ed25519.key|*.ed25519_key.json|*_ed25519_key.json|\
    *.pem|*.key|*.keypair|*.keystore|*key.json|*_key.json|*key.pem|*private*.pem|*_privkey.json|*_private_key.json|*_signing_key.json|*_watcher_key.json|*_flop_watcher_key.json|\
    *.dpapi.json|*.dpapi.bak|*.dpapi.json.bak|*.dpapi.tmp|*.protected.json|\
    did_bundle.json|did.json|identity.json|\
    *.sqlite|*.sqlite-journal|posted.db|posted.sqlite|\
    room-nonce.txt|*.env|.env|*.env.*|.env.*|*.token.txt|*_token.json|*token.json|\
    .gh-token|.gh_token|.auth.json|.auth|xauth*|twitterauth*|*.cred|*.credential)
      NAME_HITS+="$f"$'\n'
      ;;
  esac
done

# --- Pattern 3: hardcoded env-style secrets (loose; tune as needed) ---
# Skips markdown docs (the docs legitimately contain KEY= examples).
ENV_PATTERN='(^|[^a-zA-Z0-9_])([A-Z][A-Z0-9_]*_(API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL))=[A-Za-z0-9]{16,}'
ENV_HITS=""
for f in "${FILES[@]}"; do
  case "$f" in
    *.md|*.MD|README*|LICENSE*|CHANGELOG*|*.txt) continue ;;
  esac
  if file "$f" 2>/dev/null | grep -qE 'text|JSON|XML|YAML|empty'; then
    HITS=$(grep -EHn "$ENV_PATTERN" "$f" 2>/dev/null || true)
    [ -n "$HITS" ] && ENV_HITS+="$HITS"$'\n'
  fi
done

FAIL=0
if [ -n "${PEM_HITS:-}" ]; then
  red "FAIL: PEM private key header detected in tracked file(s):"
  echo "$PEM_HITS"
  FAIL=1
fi
if [ -n "${NAME_HITS:-}" ]; then
  red "FAIL: tracked file with secret-style name:"
  echo "$NAME_HITS"
  FAIL=1
fi
if [ -n "${ENV_HITS:-}" ]; then
  red "FAIL: possible hardcoded env-style secret in:"
  echo "$ENV_HITS"
  FAIL=1
fi

if [ $FAIL -eq 0 ]; then
  green "OK: no secret patterns matched. ($SCOPE)"
  exit 0
else
  red "ABORT: secret pattern(s) detected. Fix before commit/push."
  exit 1
fi
