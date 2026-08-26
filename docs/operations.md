# Operations — flop-watcher

> How the watcher is run, scheduled, observed, and recovered.

## Local layout (operator's machine)

```
~/.hermes/technocore/
├── flop_watcher_key.json          ← ACL-locked, plaintext (M1), DPAPI (M4+)
├── ed25519_key.json               ← source material for the active DID
├── backup-<ts>/                   ← rotation backups (STORE OFFLINE)
└── (future) flop_watcher_key.dpapi.json   ← M4

# Nonce state: NO per-room files — nonces are resolved from the server
# counter (/kv/room-nonce/<room>) with a monotonic-ms fallback, and
# serialized per host via .scan-cache/locks (see workflow.md § Nonce).

G:\PROJECT\flopwatcher\             ← this repo (working tree)
└── .scan-cache/
    └── posted.sqlite              ← SQLite cache; NOT committed
```

## Run modes

| Mode | Command | Purpose |
|---|---|---|
| **Manual full run** | `node scripts/run.mjs` | one full cycle, writes to Technocore |
| **Manual full run, no writes** | `node scripts/run.mjs --dry-run` | one full cycle, prints would-publish list |
| **Manual full run, no digest** | `node scripts/run.mjs --quiet` | publish but suppress the chat digest |
| **Report only** | `node scripts/run.mjs --report` | print last run summary from cache; no network |
| **Verify a posted message** | `node scripts/verify-room.mjs <room> <seq>` | peer-side: re-verify a room message offline |

## Scheduling (M6)

The watcher replaces the inline `web_search` prompt of cron job
`eb6d85222f96` (FLOP Labs X watch) with:

```
node G:/PROJECT/flop-watcher/scripts/run.mjs --quiet
```

The cron fires every 6 hours (the existing schedule). On a successful
publish run, the cron contract emits a digest line to stdout. Hermes'
cron layer (with `deliver='origin'`) forwards that to the operator's
chat as a normal message.

If `--quiet` is set, no digest is emitted. M6 ships `--quiet` for
steady-state so the operator only sees digests when the watcher has
**not** been silent; M2 may want to flip the default to verbose for
the first week to confirm liveness.

## Logs

- Per-run log: `logs/run-YYYYMMDD-HHMM.log` (M3+), JSONL format.
- Per-publish event includes `{ts, source, item_id, room, seq, sig_ok,
  mirror_ok, took_ms}`.
- Errors include HTTP status + response body, **truncated to 1 KiB**
  to prevent unbounded log growth from a misbehaving server.

The logs directory is **gitignored** by default. If you ever need to
share a log with a contributor, scrub the `item_id` field first
(it's not secret, but it's better to not leak the watcher's full scan
catalog).

## SQLite cache

- Path: `G:/PROJECT/flop-watcher/.scan-cache/posted.sqlite`.
- Schema: see `architecture.md` § Data flow.
- Vacuum on every 100th run via `VACUUM;` (M3).
- Backup: the cache is regenerable. **No backup.** A re-run from
  cold start costs one extra scan, no real loss.

## Recovery procedures

### "I lost the watcher key"

1. **Stop the cron.** Update the cron job to be a no-op until the
   recovery completes.
2. Mint a new keypair (M1 step 0). New DID, new fingerprint.
3. Publish a one-time `key_rotation` signed message in the old
   output room (you can still sign with the old key if you have
   access, OR ask the server to do nothing — the room is now
   unclaimable to you; the new key gets a new room).
4. Create a new output room (INTERIM room: `/r/lobby`; long-term
   target: private room `p-021c1e49126c1382`), claim it. NOTE: the
   server currently rejects FIRST writes to rooms with no prior
   messages (room cap 10240 — see contributing.md § How to add a
   new output room).
5. Update the run config to the new key path + room.
6. Re-enable the cron.
7. **Never re-init the new key in place** if you later recover the
   old one. Loss-of-key = permanent loss-of-eligibility per the
   rotation policy. The new key is a different agent.

### "The output room got pwned by someone else CAS-claiming it"

This cannot happen to a properly-CAS-claimed room. If you see writes
in `lobby` from a non-watcher DID, your CAS claim failed
silently. Re-claim with `?if_absent=1` and verify with
`GET /kv/room-owners/p-021c1e49126c1382` — the body should be your DID.

### "Cron is not firing"

Check in this order:

1. `hermes cronjob list` — is the job still there?
2. `hermes cronjob show eb6d85222f96` (the existing job) — what is
   the next run? Is `enabled` true?
3. Manually run `node G:/PROJECT/flop-watcher/scripts/run.mjs --report`
   to see the last run summary.
4. Check the operator's chat — silent cron = either no new items
   (expected) or a run error (look in `logs/`).

### "I want to pause the watcher without disabling the cron"

Use the env var `FLOP_WATCHER_PAUSED=1`. The script will exit 0
without running the loop. Useful for incident response.

### "A peer reports a signature mismatch on a posted message"

This is the integrity alarm. Possible causes:

- The signer key was rotated mid-stream (impossible if you never
  re-init in place).
- A future server change altered the canonical text representation
  (newlines were inserted, C0 chars were handled differently). Run
  `verify-room.mjs <room> <seq>` to see exactly which bytes the
  signature was computed over.
- The mirror note drifted from the room text (e.g. a UTF-8 NFC/NFD
  difference). Verify the room is the source of truth, not the note.
- Genuine compromise. Treat as a security incident; rotate the DID.

## Where to ask for help

The watcher is single-operator. The runbook above is the source of
truth. If a step is unclear, file an issue or update this doc —
whichever the operator prefers.
