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
    # HonOUR .gitignore: combine tracked files + untracked files that are
    # NOT gitignored. Plain `find .` was matching runtime/ignored artifacts
    # (e.g. .scan-cache/posted.sqlite), a false positive that blocked push
    # (P0-2). git ls-files --others --exclude-standard respects .gitignore.
    mapfile -t FILES < <(git ls-files -c -o --exclude-standard)
    ylw "Scanning tracked + non-ignored untracked files (${#FILES[@]})..."
    ;;
  *)
    mapfile -t FILES < <(git ls-files)
    ylw "Scanning tracked files (${#FILES[@]})..."
    ;;
esac

# --- Pattern 1: PEM private key headers ---
# H-14 (audit 2026-08-27): the pattern starts with dashes ("-----BEGIN"),
# so bare `grep "$PEM_PATTERN"` parsed it as an OPTION cluster and died with
# "unknown option" -> the `|| true` swallowed it -> PEM detection silently
# never ran (false-negative gate). `-e` marks it explicitly as a pattern.
PEM_PATTERN='-----BEGIN (ENCRYPTED )?((ED25519|ED 25519|EC|RSA|OPENSSH|DSA|PGP) )?PRIVATE KEY( BLOCK)?-----'
PEM_HITS=""
if [ "${#FILES[@]}" -gt 0 ]; then
  PEM_HITS=$(grep -rIEHn -e "$PEM_PATTERN" "${FILES[@]}" 2>/dev/null || true)
else
  ylw "(no files — skipping PEM scan; nothing to check)"
fi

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
# Value class covers [A-Za-z0-9_-+/=.@:]{16,} so keys with dashes/underscores
# (e.g. sk-proj-..., bu_..., AKIA-..., ghp_...) are caught — the previous
# [A-Za-z0-9]{16,} width wrongly let the project's OWN bu_ format slip.
# Suffix list is broad: catches _KEY, _ACCESS_KEY, _KEY_ID, _SECRET, _TOKEN,
# _PASSWORD, _PASSWD, _CREDENTIAL, _TICKET, _SSH_KEY, _CLIENT_SECRET, etc.
ENV_NAME='[A-Z][A-Z0-9_]*(_KEY|_KEY_ID|_ACCESS_KEY|_ACCESS_TOKEN|_SECRET|_SECRET_KEY|_CLIENT_SECRET|_TOKEN|_API_KEY|_API_TOKEN|_PASSWORD|_PASSWD|_CREDENTIAL|_PASSPHRASE|_SSH_KEY|_SIGNING_KEY|_PRIVATE_KEY|_AUTH|_AUTHN|_AUTHT)'
ENV_VALUE='[A-Za-z0-9_+/=.@:,-]{16,}'
# (hyphen placed LAST in the class — a `\-` escape inside [...] breaks grep with
#  "invalid range end" on MSYS/GNU. Trailing hyphen is a literal, no escape.)
ENV_PATTERN="(^|[^a-zA-Z0-9_])${ENV_NAME}=${ENV_VALUE}"
ENV_HITS=""
for f in "${FILES[@]}"; do
  case "$f" in
    *.md|*.MD|README*|LICENSE*|CHANGELOG*|*.txt) continue ;;
  esac
  if [ -e "$f" ] && [ -f "$f" ] && file "$f" 2>/dev/null | grep -qE 'text|JSON|XML|YAML|empty|ASCII'; then
    HITS=$(grep -oE "$ENV_PATTERN" "$f" 2>/dev/null || true)
    [ -n "$HITS" ] && ENV_HITS+="$f"$'\n'"$(echo "$HITS" | sed 's/\(=[A-Za-z0-9_]\{1,6\}\).*/\1***REDACTED/' | head -8)"$'\n'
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
