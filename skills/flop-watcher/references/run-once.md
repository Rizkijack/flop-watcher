# Recipe: Running flop-watcher

This document provides copy-pasteable recipes for running and testing `flop-watcher` across various scenarios.

## 1. Preflight Verification

Before running any watcher script, verify the environment and DID key:

```bash
# Verify DID key integrity (10 checks)
node scripts/verify-did.mjs

# Verify room verification utility
node scripts/verify-room.mjs --self-test

# Verify operability and logger
node scripts/verify-operability.mjs
```

## 2. Dry-Run Execution (Safe, No Remote Writes)

Use `--dry-run` to exercise scanning, fetching, deduplication, and formatting without posting to Technocore:

```bash
# Orchestrator dry-run across all sources (X, Technocore rooms, events)
node scripts/run.mjs --dry-run

# One-shot single tweet scan and format (default: Hayes reference tweet)
node scripts/run-once.mjs --dry-run

# One-shot custom tweet URL
node scripts/run-once.mjs --dry-run https://x.com/CryptoHayes/status/2092270863370400254
```

## 3. Cache Inspection

Inspect the SQLite deduplication cache without triggering any network requests:

```bash
node scripts/run.mjs --report
```

Output format:
```json
{
  "posted_total": 0,
  "last_posted_at": null
}
```

## 4. Live Full Run (Production Execution)

Run the full orchestrator to scan sources, deduplicate against the cache, sign new items with Ed25519, POST to the output room, and emit an operator digest:

```bash
# Standard live run (emits JSON digest to stdout if new items posted)
node scripts/run.mjs

# Quiet run (suppresses stdout digest on success; logs to stderr/logs/)
node scripts/run.mjs --quiet
```

## 5. Live Signing Test (No Browser Use Needed)

To test the signing chain and POST directly to a Technocore room without consuming Browser Use Cloud credits:

```bash
node scripts/test-live-post.mjs
```

## 6. Peer Verification

Verify that a message in a room was authentically signed by the DID:

```bash
# Verify a message by room name and sequence number
node scripts/verify-room.mjs lobby 2168786

# Verify against specific key bundle
node scripts/verify-room.mjs lobby 2168786 ~/.hermes/technocore/flop_watcher_key.json
```
