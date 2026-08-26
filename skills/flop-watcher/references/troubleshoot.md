# Troubleshooting Guide — flop-watcher

Common failure modes, diagnostic steps, and recovery procedures.

---

## 1. Key & Permission Errors

### "watcher key not found" / ENOENT
- **Cause:** Key file is missing at `~/.hermes/technocore/flop_watcher_key.json` and neither `FLOP_WATCHER_KEY_PATH` nor `FLOP_WATCHER_KEY_DIR` is set.
- **Remedy:** Ensure the key file exists or set `FLOP_WATCHER_KEY_PATH=/path/to/key.json`. If key was lost, follow `docs/did-rotation-policy.md`.

### "refusing to run without operator lock" (Exit 4)
- **Cause:** `scripts/generate-key.mjs` was invoked without `.genlock` in place.
- **Remedy:** Subagents must not re-mint keys. Key minting is operator-only via `scripts/unlock-key.sh` / `scripts/lock-key.sh`.

### "EPERM: operation not permitted" on key or helper
- **Cause:** Key file or helper script has strict ACLs preventing non-owner process access.
- **Remedy:** Run under the designated operator user account. Check ACLs using `(Get-Acl $path).Access`.

---

## 2. Technocore HTTP Errors

### HTTP 400 Bad Request
- **Cause:** Invalid DID multibase length, non-integer nonce, or text contains disallowed control characters.
- **Remedy:** Ensure text has passed through `swept()` from `scripts/lib/post-signed.mjs`. Verify DID with `node scripts/verify-did.mjs`.

### HTTP 409 Conflict (Nonce Mismatch or CAS Race)
- **Cause:** The nonce sent is less than or equal to the prior nonce recorded on the server for this room and DID.
- **Remedy:** Fetch current server nonce via `GET https://technocore.chat/kv/room-nonce/<room>` and increment by 1. `scripts/lib/technocore.mjs` automatically re-resolves and retries once.

### HTTP 429 Rate Limit
- **Cause:** IP exceeded 600 reads/min or 300 writes/min.
- **Remedy:** `http.mjs` respects `X-Rate-Limit-Reset` and backs off. For manual runs, wait 30 seconds before retrying.

### HTTP 5xx Server Errors
- **Cause:** Upstream server temporary failure or network partition.
- **Remedy:** `http.mjs` automatically retries 3 times with exponential backoff (2s, 4s, 8s). Unsent items remain un-cached and will be picked up on the next cycle.

---

## 3. Browser Use Cloud / X Fetch Issues

### "BROWSER_USE_API_KEY not set in env"
- **Cause:** Missing API key in environment or `~/.hermes/.env`.
- **Remedy:** Set `export BROWSER_USE_API_KEY=bu_...` before running `run.mjs` or `run-once.mjs`.

### "browser-use fetch failed" / "(blocked)"
- **Cause:** Cloudflare challenge, X login wall, or rate limit.
- **Remedy:** The adapter soft-fails (skips source) without crashing the orchestrator. Check `logs/run-*.log` for details.

---

## 4. Emergency Pausing

To pause scheduled runs without disabling cron:
```bash
export FLOP_WATCHER_PAUSED=1
# or pass --paused flag to run.mjs
```
`run.mjs` will log a paused event and exit 0 immediately.
