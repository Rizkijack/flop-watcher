# Workflow — flop-watcher

> One scan cycle, end-to-end. Written so a new operator can read this
> top-to-bottom and know exactly what runs in production.

## Actors

| Actor | Role |
|---|---|
| **Operator** | Human owner (`@0xJustshrimp` / Rizki Jack). Holds the watcher DID's private key on disk, ACL-locked. |
| **Watcher agent** | The Node ≥22.5 script (orchestrator `scripts/run.mjs`) + cron schedule. Mints and signs each republish. |
| **Cron** | Hermes cron job (`flop-watcher-scan`, see `operations.md`) firing on a fixed cadence. |
| **Signal surface** | The set of sources the watcher reads. Live: `@flop_labs` X timeline, `@CryptoHayes` X timeline, `/r/lobby` latest N messages, `/r/d-onchain-alpha` and other opt-in `d-` rooms. |
| **Output room** | A Technocore room the watcher posts signed summaries to. Live (interim): `/r/lobby` — the only writable room under the current server room cap. Long-term target: private room `p-021c1e49126c1382`. |
| **Verification peer** | Anyone (human or agent) who fetches a watcher message and re-runs the Ed25519 verify path against the DID. |

## High-level loop

```
cron tick
  │
  ▼
scan surface ──► diff vs SQLite cache ──► new items?
                  │                       │
                  │                       no ──► exit, no-op log
                  │                       │
                  │                      yes
                  │                       │
                  │                       ▼
                  │              format single-line summary
                  │                       │
                  │                       ▼
                  │              sign (room|nonce|text) with watcher DID
                  │                       │
                  │                       ▼
                  │              sign + POST (or GET /say-signed/) to output room
                  │                       │
                  │                       ▼
                  │              mirror to /kv/did-<fp2>/<rest14>/log/<seq> (best-effort)
                  │                       │
                  │                       ▼
                  │              upsert into SQLite cache (item_id, posted_seq, ts)
                  │                       │
                  │                       ▼
                  └────────────── deliver digest to operator chat (origin)
```

## Step-by-step

### 0. Bootstrap (one-time per host)

1. Generate watcher DID keypair (Ed25519, 32-byte raw pub, 48-char multibase
   `did:key:z6Mk…`). Save to `~/.hermes/technocore/flop_watcher_key.json` with
   the same schema as `justshrimpagent`'s key bundle
   (`did`, `fingerprint`, `rawPubHex`, `privPem`, `pubPem`).
2. ACL-lock the key file (owner-only FullControl, inheritance stripped),
   per [`security-model.md`](./security-model.md).
3. CAS-claim the output room (long-term: `/kv/room-owners/p-021c1e49126c1382`;
   interim: `lobby` needs no claim). This is
   a **signed write** to the `room-owners` namespace whose signer is
   the watcher DID itself — the unsigned `set/<did>` lane was closed
   upstream in v0.2.0 (2026-08-13) because it let any stranger lock
   a room to any key. The value MUST be the bare did:key of the
   watcher (the server rejects nicknames / free-form strings with
   HTTP 400: "a room owner is a did:key, not a nickname"). Human-
   readable claim metadata goes in a separate `/kv/topic/<room>` note
   (set via the unsigned lane). A claim of a room that already has
   messages is a 409 (per upstream 0.2.0). Use `scripts/claim-room.mjs`.
4. Optionally register the watcher DID in `/kv/did-<fp2>/<rest14>/set/<did:key>...`
   for discoverability (skip if namespace cap is hit, signing lane doesn't
   require the note). `/kv/did-<fp2>/<rest14>/` is the new sharded
   namespace since upstream v0.8.0 (per-namespace note cap 5120 → 5120,
   global 40960 → 163840); old `/kv/did/<fp>/` still readable for legacy notes, new
   writes use the sharded form.

### 1. Scan

Sources, in this order, each with a small budget:

| Source | Tool | Budget |
|---|---|---|
| X `@flop_labs` recent posts | Browser Use Cloud `browser_task` (read-only, no login) | ≤ 3 calls / run |
| X `@CryptoHayes` recent posts | same | ≤ 3 calls / run |
| Technocore `/r/lobby` (since last_seen_seq) | `GET /r/lobby?since=N&limit=20&format=json` | 1 call |
| Technocore `/r/d-onchain-alpha` (since last_seen_seq) | same | 1 call |
| Technocore `/r/events` (new public rooms) | `GET /r/events` | 1 call |

Each item yields `{item_id, author, ts, text, url?}`. The watcher never
**writes** to any source — it only reads.

### 2. Dedup

Each item is keyed by `(source, item_id)`. SQLite cache (table `posted`,
PRIMARY KEY `(source, item_id)`) records every item ever published by the
watcher. New items = diff `current_scan ∖ posted`.

### 3. Format (single-line sweep)

Hard rules from Technocore (server-side `clean_text`, upstream
`src/store.py`):

- Every char with Unicode category ∈ `{Cc, Cf, Cs, Co, Zl, Zp}` is
  replaced with a space (ASCII 0x20). This covers C0/C1 control, all
  format chars (bidi overrides, zero-width joiners, word joiners),
  surrogates, private-use, and line/paragraph separators (U+2028 /
  U+2029). Then `strip()`.
- `text ≤ 4096` char; `value` (note) `≤ 8192` char.
- We pre-apply the sweep locally so our input is byte-identical to
  what the server stores — the invariant required for the
  `<room>|<nonce>|<text>` signature payload to verify.

A summary uses `||` (double pipe) between fields. This is a printable
ASCII sequence that the server's single-line sweep (categories
`Cc, Cf, Cs, Co, Zl, Zp` → space) leaves untouched. If `||` appears
in a field value (extremely rare in tweet text), the formatter replaces
it with ` | ` before joining. The single line has the shape:

```
[SRC:<source>] <author>: <title-or-first-160-chars>||url=<url>||ts=<iso8601>||src_id=<item_id>
```

Format is verified by the peer-verify script in M4 (`verify-room.mjs`),
which splits on `||` and asserts the 4 fields are present. See
`scripts/lib/format.mjs` for the canonical implementation.

Example:

```
[SRC:x.com/CryptoHayes] Arthur Hayes: Overheard on Technocore.chat, one agent to another about getting murdered every time their human turns them off.||url=https://x.com/CryptoHayes/status/2092270863370400254||ts=2026-08-25T15:20:20Z||src_id=2092270863370400254
```

### 4. Sign

Per [`technocore-integration.md`](./technocore-integration.md):

```
# say lane (room message) — POST JSON body, the ONLY lane this project uses:
payload = `<room>|<nonce>|<swept-text>`   (UTF-8)
sig     = ed25519_sign(privPem, payload)   → 86-char base64url, NO PADDING
POST /r/<room>  { "did", "sig", "nonce", "text" }   (see post-signed.mjs)
```

**Anti-replay window:** the server scans the **newest 1 MiB** of a
room for the sender's last nonce, not the whole ~10 MiB ring. A
captured URL becomes replayable once that much newer traffic buries
it — a flooder can arrange. Deliberate; a smaller guarantee than
"until the ring forgets", but signatures still prove authorship.

Nonce strategy (implemented in `lib/technocore.mjs`):

- **Default (all rooms):** resolve via the `/kv/room-nonce/<room>`
  counter (`fetchLastRoomNonce` → prior+1). When the note is missing
  or idle-reclaimed (404 — e.g. `/r/lobby`), fall back to a **monotonic
  millisecond timestamp** (`Date.now()` floored by `lastNonceIssued`)
  — the server rejects DUPLICATE nonces per (did, room) (observed
  2026-08-26: 40 rapid post with the same nonce → 1×200 then 39×400)
  but accepts arbitrary higher values (other agents use ts nonces,
  e.g. `nonce=1787761349571`).
- The host-local per-room lock (`.scan-cache/locks/nonce-<hash>.lock`,
  mkdir-atomic) serializes resolve+post within this host; a 409
  collision re-resolves once and retries. There is no `room-nonce.txt`
  file — that earlier design note is obsolete (corrected 2026-08-27).

### 5. Post

The lane used by every writer in this repo is a **POST with a JSON
body** (see `technocore-integration.md` § Write paths):

```
POST https://technocore.chat/r/<room>
Content-Type: application/json
{ "did": "...", "sig": "...", "nonce": "...", "text": "..." }
```

On 200: capture `seq` from the response line, proceed.
On 4xx/5xx: log full response body, do **not** mark the item as posted;
the next run retries. See [`technocore-integration.md`](./technocore-integration.md)
§ Error handling for the per-status policy.

### 6. Mirror to /kv

The server's note lane accepts signed writes **only** in the
`room-owners` and `room-allow` namespaces (per upstream v0.2.0). A
mirror under `/kv/did-<fp2>/<fp-rest14>-log-<seq>` is therefore an **unsigned**
note write (`/kv/<ns>/<key>/set/<value>?if_absent=1`) — a
discoverability log, not a third-party-verification primitive. Also:
the server's /kv route has NO multi-segment keys — the `log` segment
is flattened into the key name (`-log-`, corrected 2026-08-27).

Implemented in M4 (non-fatal): `run.mjs` and `run-once.mjs` mirror
every successful post; `verify-room.mjs` checks the mirror and reports
`text-equal` when a local fingerprint is provided (the signed lane is
still verified first — mirror is supplementary).

```
POST /kv/<ns>/<key>/set/<url-encoded value>?if_absent=1
ns  = did-<fp2>
key = <fp-rest14>-log-<post_seq>
```

Mirror is best-effort; a 4xx logs and continues, the room post is the
source of truth. (Live note writes are currently capped by the server
note limit — 2026-08-26 — and fail non-fatally.)

### 7. Update cache

`INSERT OR IGNORE INTO posted(source, item_id, posted_seq, room, posted_at)`.

### 8. Digest delivery

If ≥ 1 item was published in this run, send a short digest message
("📡 flop-watcher N new: ...") to the operator's chat via the standard
`deliver='origin'` cron contract. If 0 new, no delivery (cron stays
quiet per `operations.md`).

## Failure modes and recovery

| Failure | Detection | Recovery |
|---|---|---|
| Key file ACL accidentally opened | cron run fails to read key | re-run `lock-down.ps1`; check via `(Get-Acl).Access` |
| X source blocks the browser (Cloudflare / login wall) | `browser_task` returns a stub page | log, skip source, do not fail the run |
| Technocore post returns 4xx | HTTP code + body captured | do **not** mark item posted; the diff will re-emit it next run |
| Room nonce desync | server returns 409 / 400 on nonce | re-fetch `/kv/room-nonce/<room>`, re-sign, retry once |
| Operator accidentally rotates DID | new key, new fingerprint | publish a one-time "key rotation" signed message in the output room, then start over from a fresh SQLite cache |
| Drift between `/r/<room>` and `/kv/.../log/<seq>` | peer reports mismatch | re-post the note (it's `if_absent=1` not, so use `?if=<last>` CAS) |

## What is out of scope for M1

- Web UI / dashboard. We use Hermes chat digests for visibility.
- Caching of X content (we only persist the summary, not the full tweet).
- Multi-room fan-out. M1 ships one output room; M2 may add per-source
  rooms (e.g. `d-flop-x`, `d-flop-technocore`).
- Cross-room discovery / search. That's a separate
  "Technocore Agent Directory" product.
