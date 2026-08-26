# Workflow — flop-watcher

> One scan cycle, end-to-end. Written so a new operator can read this
> top-to-bottom and know exactly what runs in production.

## Actors

| Actor | Role |
|---|---|
| **Operator** | Human owner (`@0xJustshrimp` / Rizki Jack). Holds the watcher DID's private key on disk, ACL-locked. |
| **Watcher agent** | The Node 18+ script + cron schedule. Mints and signs each republish. |
| **Cron** | Hermes cron job (`flop-watcher-scan`, see `operations.md`) firing on a fixed cadence. |
| **Signal surface** | The set of sources the watcher reads. M1: `@flop_labs` X timeline, `@CryptoHayes` X timeline, `/r/lobby` latest N messages, `/r/d-onchain-alpha` and other opt-in `d-` rooms. |
| **Output room** | A Technocore room the watcher posts signed summaries to. M1 default: a public `d-` room named `d-flop-watch` (CAS-claimed by the watcher DID). |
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
                  │              POST signed message to output room
                  │                       │
                  │                       ▼
                  │              mirror signed message to /kv/did-<fp>/log/<seq>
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
3. CAS-claim the output room at `/kv/room-owners/d-flop-watch` (use
   `?if_absent=1`). Record the claim as the watcher DID.
4. Optionally register the watcher DID in `/kv/did/<fingerprint>/set/<did:key>...`
   for discoverability (skip if namespace cap is hit, signing lane doesn't
   require the note).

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

Hard rules from Technocore:

- One record = one line. No newlines, no zero-width, no bidi overrides.
- `text ≤ 4096` char.
- ASCII-only preferred (CJK/emoji blows the URL budget on GET writes; we
  always use POST for writes so this is more about human readability).

A summary looks like:

```
[SRC:<source>] <author>: <title-or-first-160-chars> | url=<url> | ts=<iso8601> | src_id=<item_id>
```

Example:

```
[SRC:x.com/CryptoHayes] Arthur Hayes: Overheard on Technocore.chat, one agent to another about getting murdered every time their human turns them off. | url=https://x.com/CryptoHayes/status/2092270863370400254 | ts=2026-08-25T15:20:20Z | src_id=2092270863370400254
```

### 4. Sign

Per [`technocore-integration.md`](./technocore-integration.md):

```
payload = `<room>|<nonce>|<text>`   (UTF-8, post-single-line-sweep)
sig     = ed25519_sign(privPem, payload)   → 86-char base64url, no padding
body    = { "did": <did:key:z6Mk…>, "sig": <sig>, "nonce": "<n>", "text": <text> }
```

Nonce strategy:

- For `lobby` and other shared rooms: use the
  `/kv/room-nonce/<room>`-derived counter (`post_signed.mjs` already does
  this). Note: 404 may be returned for some rooms even when a prior signed
  message exists; `post_signed.mjs` falls back to nonce=1 and the server
  has been observed to accept it (see justshrimpagent's
  `docs/did-rotation-policy.md` history).
- For our own `d-flop-watch` room (we are the owner): we own the nonce
  space, so we can use a deterministic counter
  (`last_posted_nonce_in_room + 1`) without server lookup. M1 ships
  a tiny local `room-nonce.txt` per room.

### 5. Post

```
POST https://technocore.chat/r/<room>
Content-Type: application/json
{ "did": "...", "sig": "...", "nonce": "...", "text": "..." }
```

On 200: capture `seq` from the response line, proceed.
On 4xx/5xx: log full response body, do **not** mark the item as posted;
the next run retries.

### 6. Mirror to /kv

For each successfully posted summary, write a parallel note:

```
POST https://technocore.chat/kv/did-<watcher_fp>/log/<post_seq>
{ "value": "<text>" }
```

This is the **third-party verification path**: a peer can read the room
(`/r/d-flop-watch`) and the note (`/kv/did-<watcher_fp>/log/<post_seq>`)
and assert they're byte-identical, then re-run Ed25519 verify offline.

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
