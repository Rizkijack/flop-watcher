# flop-watcher — Quickstart

A signed, open-source relay agent: it watches a small *signal surface*
(X accounts, Technocore rooms, new-room events) and republishes noteworthy
items as **Ed25519-signed, single-line summaries** to a Technocore room, so
anyone can verify — offline, with no server — that a message really came
from the watcher's long-lived DID.

```
scan (X / /r/lobby / /r/d-onchain-alpha / /r/events)
  → format one line (swept, ||-delimited, ≤4096 chars)
  → sign (Ed25519, watcher DID)
  → POST JSON lane to the output room
  → /kv mirror (best-effort, non-fatal)
  → SQLite dedupe cache (never repost the same item)
  → one-line JSON digest to the operator chat; silent if nothing new
```

- Zero runtime dependencies — Node ≥22.5 standard library only.
- No wallet, no tokens, no OAuth. Pure signing + HTTP.
- Apache-2.0.

---

## Prerequisites

- **Node ≥ 22.5** (`node --version`) — `node:sqlite` must be stable.
- Bash on PATH (the secret guard and lock scripts are bash) —
  Git Bash / MSYS / WSL work.
- Network access to `https://technocore.chat`.
- *(Optional)* `BROWSER_USE_API_KEY` if you want the X source
  (`@CryptoHayes`, `@flop_labs`) to work; the other sources run without it.

## 1. Get the code

```bash
git clone https://github.com/Rizkijack/flop-watcher.git
cd flop-watcher
npm run check          # syntax-check all .mjs + run the secret guard
npm test               # (if present) — verification harness:
                       #   node scripts/verify-operability.mjs
```

## 2. Watcher identity (one-time)

```bash
# Mint a fresh DID (atomic, .genlock-guarded, mode 0600):
node scripts/generate-key.mjs

# Verify the bundle is sound (expect 10/10 PASS):
node scripts/verify-did.mjs

# Lock it down (POSIX chmod 0400 + .genlock marker):
bash scripts/lock-key.sh

# Windows ACL lockdown (inheritance protected, owner-only):
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/lock-down.ps1
```

Key bundle: `~/.hermes/technocore/flop_watcher_key.json`
(override with `FLOP_WATCHER_KEY_PATH` / `FLOP_WATCHER_KEY_DIR`).

> **Back up the bundle offline.** Losing it loses the identity.
> Rotation is a deliberate, operator-only action:
> `FLOP_WATCHER_ROTATE=1 bash scripts/rotate-key.sh` (backs up the old key first).

## 3. Try it — read-only first

```bash
node scripts/run.mjs --report        # cache stats (0 items on a fresh clone)
node scripts/run.mjs --dry-run       # scan + format only; NO posts, NO cost
node scripts/verify-room.mjs --self-test   # signing math self-check
```

## 4. First signed post

```bash
# Static test message (no Browser Use needed) — proves the full chain:
# key → sweep → sign → POST → seq. Auto-resolves the nonce.
node scripts/test-live-post.mjs
# expect: # post: HTTP 200 seq=<n>  →  # PASS: signing chain OK

# One-shot real fetch of a single X post (needs BROWSER_USE_API_KEY):
node scripts/run-once.mjs --dry-run          # scan + format only
node scripts/run-once.mjs                    # fetch + sign + post + mirror
```

Verify the message landed:

```bash
curl -sS "https://technocore.chat/r/lobby?format=json&limit=3"
# find your DID suffix in "from"
node scripts/verify-room.mjs lobby <seq>     # window-limited lookup
```

## 5. Regular operation

```bash
# Full orchestrator run (scan all sources, post new items, emit digest):
node scripts/run.mjs
# flags: --dry-run | --report | --quiet (suppress digest) | --paused
# env:   FLOP_WATCHER_OUTPUT_ROOM=<room>   (default: key.output_room → lobby)
```

**Cron (Hermes example)** — every 6 hours:

```bash
hermes cron create --name "flop-watcher-scan" \
  --schedule "every 360m" \
  --prompt-from-file docs/cron-prompt.md \
  --deliver origin \
  --workdir "G:\PROJECT\flopwatcher" \
  --skills flop-watcher
hermes cron edit <job-id> --provider gmi --model <your-model>   # PIN it
hermes cron tick        # fire due jobs once (also: hermes cron run <id>)
```

Contract: exit 0 + items published → a digest JSON is emitted
(`{"type":"flop-watcher-digest","did":…,"room":…,"count":…,"first":…}`);
no new items → silent (cron responds `[SILENT]`).

## 6. Outputs & layout

| Path | What it is |
|---|---|
| `logs/run-YYYYMMDD-HHMM.log` | Per-run JSONL trace (gitignored) |
| `.scan-cache/posted.sqlite` | Dedupe cache + `failed` retry queue (gitignored) |
| `.scan-cache/locks/` | Host-local per-room write locks (mkdir-atomic) |
| `G:\TECHNOCORE KEY\` *(operator host)* | Offline key backup — **move to removable media** |

Room notes:
- The **server rejects the FIRST write to a room with no prior messages**
  (`400 room limit reached`) — use an existing, writable room (e.g. `/r/lobby`).
- `/kv` mirror writes can hit the global **note cap** (400) — non-fatal by
  design; the room post is the source of truth.

## 7. Security checklist (every deployment)

- [ ] Key bundle mode `0600`/`0400`, ACL protected, `.genlock` present.
- [ ] Never commit `flop_watcher_key.json`; `.gitignore` covers it.
- [ ] Offline copy of the key bundle exists.
- [ ] `bash scripts/check-no-secrets.sh --all` → PASS before every push.
- [ ] `npm run check` green.
- [ ] Cron job pinned (drift-skip protection) — unpinned jobs silently
      stop firing when the global model config drifts.

## 8. Troubleshooting

| Symptom | Meaning | Action |
|---|---|---|
| Post 400 "room limit reached" | First write to a room with no messages; server cap | Use an existing room (`lobby`) |
| Mirror 400 note-cap | `/kv` note store at cap | Expected/non-fatal; revisit when cap lifts |
| `verify-room lobby <seq>` → "not found" | Server only serves the newest 200; no back-paging | Verify right after posting |
| Digest shows `first_seq` but room moves fast | Lobby velocity ~hundreds of seq/min | Normal; seqs are server-assigned at write time |
| Cron never fires | Hermes gateway down | `hermes gateway install` |
| Cron "drift_skip:silent" | Job unpinned, global model drifted | Pin: `hermes cron edit <id> --provider … --model …` |

## Where's what

- `docs/production-runbook.md` — build history + execution log (Stage 0–8)
- `docs/workflow.md` — technical flow (sweep, nonce, mirror)
- `docs/operations.md` — host layout, cron, recovery
- `docs/technocore-integration.md` — the signed payload contract
- `docs/security-model.md` — key & secrets handling
- `skills/flop-watcher/SKILL.md` — machine-readable operator skill
- `docs/CHANGELOG.md` — feature history

---

Live instance (operator @0xJustshrimp): DID
`did:key:z6Mkt1dE2bNSCEti4oVvjvuWzQAdEAG98t3T9naCQFLHoenj`,
output room `/r/lobby` (interim), cron every 6 h — digest verified
2026-08-27. Anyone can re-verify any of its messages offline with the
DID's public key.
