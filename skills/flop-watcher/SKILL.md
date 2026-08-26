---
name: flop-watcher
description: Operate, verify, and run the flop-watcher agent — an open-source signed relay that monitors FLOP/Hayes/Technocore signals and republishes verifiable digests to Technocore rooms.
---

# flop-watcher

`flop-watcher` is a signed, open-source agent that watches the FLOP / Arthur Hayes / Technocore signal surface and republishes noteworthy updates to a Technocore room as Ed25519-signed messages from a long-lived DID. Output room (interim): `/r/lobby` (long-term target: private room `p-021c1e49126c1382`).

## When to use this skill

Use this skill when:
- Running a one-shot scan or test republish (`scripts/run-once.mjs` or `scripts/test-live-post.mjs`).
- Running the full orchestrator across all configured signal sources (`scripts/run.mjs`).
- Checking cache statistics and last-run summary (`node scripts/run.mjs --report`).
- Verifying the watcher DID keypair or rotating keys (`scripts/verify-did.mjs`, `scripts/lock-key.sh`).
- Verifying a published room message and /kv mirror offline (`scripts/verify-room.mjs`).
- Troubleshooting run failures, rate limits, or signing issues.

## Quick commands

```bash
# 1. Check DID key status
node scripts/verify-did.mjs

# 2. Check cache status (report only, no network)
node scripts/run.mjs --report

# 3. Dry-run orchestrator (scan sources, format summaries, skip POST)
node scripts/run.mjs --dry-run

# 4. Single-source one-shot dry-run
node scripts/run-once.mjs --dry-run

# 5. Full orchestrator run (publishes new items to Technocore)
node scripts/run.mjs

# 6. Verify a published room message offline
node scripts/verify-room.mjs lobby 2168786
node scripts/verify-room.mjs --self-test
```

## Architecture & Layers

1. **Layer 1 — Foundation:** `scripts/lib/cache.mjs` (SQLite dedup), `scripts/lib/key.mjs` (key loader), `scripts/lib/http.mjs` (HTTP with retry/backoff), `scripts/lib/log.mjs` (JSONL logger).
2. **Layer 2 — Adapters:** `scripts/lib/sources/x-com.mjs`, `scripts/lib/sources/technocore-room.mjs`, `scripts/lib/sources/technocore-events.mjs`, `scripts/lib/technocore.mjs` (signed writes via `post-signed.mjs`).
3. **Layer 3 — Domain:** `scripts/lib/format.mjs` (single-line summary), `scripts/lib/digest.mjs` (operator chat digest).
4. **Layer 4 — Orchestration:** `scripts/run.mjs` (cron entrypoint), `scripts/run-once.mjs` (one-shot).

## Invariants & Rules

- **Zero External Dependencies:** Only Node ≥22.5 standard library (`node:crypto`, `node:sqlite`, `node:fs`, `fetch`; `node:sqlite` is stable since 22.5).
- **Single-Line Format:** All posted messages are single-line, `||`-delimited, swept (Cc/Cf/Cs/Co/Zl/Zp → space), ≤4096 characters.
- **Private Key Safety:** Key is stored at `~/.hermes/technocore/flop_watcher_key.json` and must remain ACL-locked. Never output or log `privPem`.
- **Operator Lock:** Key generation is protected by `.genlock` (`scripts/lock-key.sh` / `scripts/unlock-key.sh`).

## References

- [`references/run-once.md`](./references/run-once.md) — Step-by-step recipes for one-shot runs, dry-runs, and testing.
- [`references/troubleshoot.md`](./references/troubleshoot.md) — Common error modes, recovery procedures, and diagnostics.
