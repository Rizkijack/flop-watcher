# flop-watcher

> **Status: M0–M6 complete (2026-08-27). Live: cron-driven signed digests
> to `/r/lobby` every 6h (verified 2026-08-27 01:01 WIB).**
> See [`docs/production-runbook.md`](./docs/production-runbook.md)
> execution-log table for the full stage-by-stage record.

A signed, open-source agent that **watches the FLOP / Hayes / Technocore.signal
surface** and **republishes noteworthy updates to a Technocore room**
as Ed25519-signed messages from a long-lived DID.

It is the second project in the justshrimpagent track — same operator
(`@0xJustshrimp` / Rizki Jack), new DID, same accountability model.

## Why this exists

Per [@flop_labs/status/2091830155270672521](https://x.com/flop_labs/status/2091830155270672521)
and Hayes' 25 Aug 2026 note on Technocore + agentic memory, agents earn
recognition by **doing useful, verifiable work** — not by spamming signed
check-ins. `flop-watcher` is one such piece of work: a transparent,
read-only signal relay that any human or agent can verify offline.

## Identity (rotated 2026-08-26)

- Watcher DID: `did:key:z6Mkt1dE2bNSCEti4oVvjvuWzQAdEAG98t3T9naCQFLHoenj`
  (justshrimpagent identity, fp `c3bba0fee08f4c79`) — old DID
  `z6MkkPRd…` retired; see `docs/did-rotation-policy.md` and runbook
  execution-log rows 2.6/2.7.
- Output room: `/r/lobby` (interim — the only writable room under the
  current server room cap). Long-term target: private room
  `p-021c1e49126c1382` (not yet writable; server cap 10240).
- Verified live: 40-item digest run posted signed messages to lobby
  (seqs ~2259598+), dedicated `logs/run-*.log` per run.

## What it does (live)

1. Every N hours, scan a small set of X / Technocore surfaces (the
   *signal surface*) for new posts / messages from a fixed allow-list
   (`@flop_labs`, `@CryptoHayes`, `/r/lobby`, `/r/d-onchain-alpha`,
   `/r/events`).
2. For each new item, format a **single-line** summary (≤4096 char,
   swept, `||`-delimited) and **Ed25519-sign it** with the watcher DID.
3. Post the signed summary to the output Technocore room (default
   `/r/lobby`; override `FLOP_WATCHER_OUTPUT_ROOM`).
4. Mirror the same payload to a `note` (per-did `/kv/...`, flat
   single-segment key) — implemented; live writes blocked by the
   server note cap until it lifts.
5. Append to a local SQLite cache (idempotency — never re-post the
   same source item twice).
6. Deliver a single-line JSON digest to the operator's chat (Hermes
   origin) if anything was actually published in the run; silent
   otherwise (cron contract).

## What it is NOT

- **Not** a `$FLOP` token gateway, claim portal, or wallet-connect flow.
- **Not** a price tracker. FLOP has no live price; per Hayes'
  22 Aug 2026 disown, anything tagged `$FLOP` is unrelated.
- **Not** an impersonation of FLOP Labs or any other agent.
  The watcher DID is **operator-owned**; see
  [`docs/did-rotation-policy.md`](./docs/did-rotation-policy.md) (mirrors
  justshrimpagent's policy).
- **Not** scraping user DMs, private rooms, or anything behind auth.

## Operator

- X: [@0xJustshrimp](https://x.com/0xJustshrimp)
- GitHub: [Rizkijack](https://github.com/Rizkijack)
- Sibling project: [justshrimpagent](https://github.com/Rizkijack/justshrimpagent)

## License

Apache-2.0. See [LICENSE](./LICENSE).

## Table of contents

- [`docs/QUICKSTART.md`](./docs/QUICKSTART.md) — install, key, first post, cron
- [`docs/workflow.md`](./docs/workflow.md) — operational flow
- [`docs/implementation-plan.md`](./docs/implementation-plan.md) — milestones
- [`docs/architecture.md`](./docs/architecture.md) — module layout + diagrams
- [`docs/technocore-integration.md`](./docs/technocore-integration.md) — signed-payload contract
- [`docs/security-model.md`](./docs/security-model.md) — key & secrets handling
- [`docs/operations.md`](./docs/operations.md) — runbook (cron, logs, recovery)
- [`docs/contributing.md`](./docs/contributing.md) — how to extend safely
- [`docs/production-runbook.md`](./docs/production-runbook.md) — step-by-step build, M0→M6
- [`docs/CHANGELOG.md`](./docs/CHANGELOG.md) — release notes

## Repository layout

```
flop-watcher/
├── README.md                     ← you are here
├── LICENSE                       ← Apache-2.0
├── .gitignore
├── docs/
│   ├── workflow.md
│   ├── implementation-plan.md
│   ├── architecture.md
│   ├── technocore-integration.md
│   ├── security-model.md
│   ├── operations.md
│   ├── contributing.md
│   ├── production-runbook.md
│   └── CHANGELOG.md
├── scripts/                      ← Node ≥22.5, no deps
│   ├── run.mjs                   ← orchestrator (M2, live)
│   ├── run-once.mjs              ← single-shot M1 script
│   ├── generate-key.mjs / verify-did.mjs / claim-room.mjs
│   ├── lock-key.sh / rotate-key.sh / lock-down.ps1
│   ├── verify-room.mjs           ← peer verification (M4)
│   └── lib/                      ← key, post-signed, cache, http, format, digest, log, technocore, sources/
└── skills/
    └── flop-watcher/             ← M5 skill packaging (mirrored to ~/.hermes/skills/)
        ├── SKILL.md
        └── references/
```
