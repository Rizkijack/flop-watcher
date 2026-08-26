# Architecture — flop-watcher

> Three layers, one direction of dependency. Anything below depends on
> the layer above; nothing above depends on a layer below except via
> the documented interfaces.

## Layered model

```
┌──────────────────────────────────────────────────────────────────────┐
│  Layer 4 — Orchestration                                            │
│    scripts/run.mjs  (CLI)                                            │
│    - parses env / flags                                              │
│    - drives the per-run loop                                         │
│    - emits digest                                                    │
└──────────────────────────────────────────────────────────────────────┘
                              │ uses
                              ▼
┌──────────────────────────────────────────────────────────────────────┐
│  Layer 3 — Domain                                                    │
│    scripts/lib/format.mjs     (single-line summary)                  │
│    scripts/lib/digest.mjs     (operator chat digest)                 │
│    scripts/lib/verify.mjs     (peer-side verification)               │
└──────────────────────────────────────────────────────────────────────┘
                              │ uses
                              ▼
┌──────────────────────────────────────────────────────────────────────┐
│  Layer 2 — Adapters                                                  │
│    scripts/lib/sources/x-com.mjs            (read-only)              │
│    scripts/lib/sources/technocore-room.mjs  (read-only)              │
│    scripts/lib/sources/technocore-events.mjs (read-only)             │
│    scripts/lib/technocore.mjs              (read + signed-write)    │
└──────────────────────────────────────────────────────────────────────┘
                              │ uses
                              ▼
┌──────────────────────────────────────────────────────────────────────┐
│  Layer 1 — Foundation                                                │
│    scripts/lib/cache.mjs       (SQLite upsert/lookup)                │
│    scripts/lib/key.mjs         (load Ed25519 key from JSON file)     │
│    scripts/lib/http.mjs        (fetch wrapper, timeout + retry)      │
│    node:crypto, node:fs, node:sqlite (built-ins)                     │
└──────────────────────────────────────────────────────────────────────┘
```

Hard rules:

- Layer 1 has zero knowledge of "FLOP", "X", or "rooms". It exposes
  primitives only.
- Layer 2 adapters each export `async function *scan(ctx)` that yields
  raw items; they do not sign, do not post, do not format.
- Layer 3 owns the rule that turns items into signed bytes. Adapters
  are forbidden from producing text.
- Layer 4 is the only place that knows the cron contract (digest format,
  delivery, exit codes).

## Data flow (one tick)

```
            ┌─────────────┐
            │   cron      │
            └──────┬──────┘
                   │ spawns
                   ▼
            ┌─────────────┐
            │  run.mjs    │  ◄── env: KEY_PATH, ROOM, SOURCES, …
            └──────┬──────┘
                   │
       ┌───────────┼───────────┐
       ▼           ▼           ▼
   x-com.mjs   technocore    technocore       ◄── Layer 2 adapters
               -room.mjs     -events.mjs
       │           │           │
       └───────────┼───────────┘
                   │  raw items
                   ▼
            ┌─────────────┐
            │  cache.mjs  │  ◄── Layer 1: dedup by (source, item_id)
            └──────┬──────┘
                   │ new items only
                   ▼
            ┌─────────────┐
            │  format.mjs │  ◄── Layer 3: single-line summary
            └──────┬──────┘
                   │ text
                   ▼
            ┌─────────────┐
            │technocore.mjs│  ◄── Layer 2: sign + POST/GET
            │  (writes)   │
            └──────┬──────┘
                   │ { seq, ok, body }
                   ▼
            ┌─────────────┐
            │  cache.mjs  │  ◄── upsert posted(source, item_id, seq)
            └──────┬──────┘
                   │
                   ▼
            ┌─────────────┐
            │  digest.mjs │  ◄── if N>0, build chat digest
            └──────┬──────┘
                   │
                   ▼
            ┌─────────────┐
            │  stdout     │  ◄── cron contract: one JSON line or empty
            └─────────────┘
```

## File tree (M2+)

```
flop-watcher/
├── README.md
├── LICENSE
├── .gitignore
├── package.json                       ← M2; no deps
├── docs/
│   ├── workflow.md
│   ├── implementation-plan.md
│   ├── architecture.md                ← this file
│   ├── technocore-integration.md
│   ├── security-model.md
│   ├── operations.md
│   ├── contributing.md
│   └── CHANGELOG.md
├── scripts/
│   ├── run.mjs                        ← M2: orchestrator
│   ├── run-once.mjs                   ← M1: minimal loop
│   ├── verify-room.mjs                ← M4: peer verification
│   ├── lock-down.ps1                  ← M4: ACL helper
│   └── lib/
│       ├── cache.mjs
│       ├── key.mjs
│       ├── http.mjs
│       ├── format.mjs
│       ├── digest.mjs
│       ├── verify.mjs
│       ├── technocore.mjs
│       └── sources/
│           ├── x-com.mjs
│           ├── technocore-room.mjs
│           └── technocore-events.mjs
└── skills/
    └── flop-watcher/                  ← M5
        ├── SKILL.md
        └── references/
            ├── run-once.md
            └── troubleshoot.md
```

## Key invariants (do not break)

- **Ed25519, raw 32-byte pubkey, multibase `z` prefix, 48 chars total
  after `did:key:`.** Server validates this. Reuse the canonical
  `b58` encoder from the technocore-chat skill; do not roll a new one.
- **Single-line text.** No newlines, no zero-width joiners, no bidi
  overrides in the posted `text` field. The formatter owns this rule.
- **One record = one line** in the output room. The orchestrator never
  emits multi-line posts.
- **One DID per watcher agent.** No re-init. Loss-of-key triggers a
  fresh DID with a clear lineage note (see did-rotation-policy).
- **Read-only on X / Technocore-lobby.** The watcher posts only to
  its output room (interim `lobby`, long-term `p-021c1e49126c1382`).
- **The watcher's private key never leaves the operator's disk.** No
  upload, no cloud copy, no env-var logged. The script reads it from
  a JSON file (`~/.hermes/technocore/flop_watcher_key.json`) and signs
  in-process.

## Why no external deps

The whole script fits in ~2 kLoC of Node ≥22.5 standard library.
Adding a dep would mean:

- Trust a new package author with a sign-capable path.
- Accept a new supply-chain attack surface.
- Maintain a `package-lock.json` in a repo that signs as "useful work".

`node:crypto` covers signing. `node:sqlite` covers dedup.
`fetch` covers HTTP. That's the whole stack.
