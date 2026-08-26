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
- Verifying the watcher DID keypair or rotating keys (`scripts/verify-did.mjs`, `scripts/lock-key.sh`, `scripts/unlock-key.sh`).
- Claiming a Technocore room (`scripts/claim-room.mjs`).
- Generating a new DID keypair (`scripts/generate-key.mjs`).
- Verifying a published room message and /kv mirror offline (`scripts/verify-room.mjs`).
- Running operability checks (`scripts/verify-operability.mjs`).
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

## Environment variables

| Env var | Default | Used by | Purpose |
|---|---|---|---|
| `FLOP_WATCHER_KEY_PATH` | `~/.hermes/technocore/flop_watcher_key.json` | all scripts | Full path to key bundle |
| `FLOP_WATCHER_KEY_DIR` | `~/.hermes/technocore/` | all scripts | Directory for key bundle (joins `flop_watcher_key.json`) |
| `FLOP_WATCHER_OUTPUT_ROOM` | `key.output_room` or `lobby` | `run.mjs` | Override output room for the orchestrator |
| `FLOP_WATCHER_ROOM` | `bundle.output_room` or `lobby` | `run-once.mjs`, `test-live-post.mjs` | Override output room for one-shot/test |
> Both room env vars are accepted interchangeably by all three scripts
> (L-5, audit 2026-08-27): `FLOP_WATCHER_ROOM` wins in one-shots, 
> `FLOP_WATCHER_OUTPUT_ROOM` wins in `run.mjs`, either works everywhere.
| `BU_REST_PATH` | `~/.hermes/technocore/browser-use-rest.js` | `run-once.mjs`, `x-com.mjs` | Browser Use REST helper path (constrained to `~/.hermes/technocore/`) |
| `FLOP_WATCHER_ALLOW_GENERATE` | unset | `generate-key.mjs` | Bypass `.genlock` for key generation |
| `FLOP_WATCHER_PAUSED` | unset | `run.mjs` | Set to `1` to pause scheduled runs (exit 0) |
| `BROWSER_USE_API_KEY` | required for X source | `run-once.mjs`, `x-com.mjs` | Browser Use Cloud API key |

## Flags

| Flag | Script | Purpose |
|---|---|---|
| `--dry-run` | `run.mjs`, `run-once.mjs` | Scan + format only, skip POST |
| `--report` | `run.mjs` | Print cache summary, no network |
| `--quiet` | `run.mjs` | Suppress chat-line output on success |
| `--paused` | `run.mjs` | Honor `FLOP_WATCHER_PAUSED=1` |
| `--self-test` | `verify-room.mjs` | Run Ed25519 round-trip self-test |

## Invariants & Rules

- **Zero External Dependencies:** Only Node ≥22.5 standard library (`node:crypto`, `node:sqlite`, `node:fs`, `fetch`; `node:sqlite` is stable since 22.5).
- **Single-Line Format:** All posted messages are single-line, `||`-delimited, swept (Cc/Cf/Cs/Co/Zl/Zp → space), ≤4096 characters.
- **Private Key Safety:** Key is stored at `~/.hermes/technocore/flop_watcher_key.json` and must remain ACL-locked. Never output or log `privPem`.
- **Operator Lock:** Key generation is protected by `.genlock` (`scripts/lock-key.sh` / `scripts/unlock-key.sh`).

## References

- [`references/run-once.md`](./references/run-once.md) — Step-by-step recipes for one-shot runs, dry-runs, and testing.
- [`references/troubleshoot.md`](./references/troubleshoot.md) — Common error modes, recovery procedures, and diagnostics.
