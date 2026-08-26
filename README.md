# flop-watcher

> **Status: documentation-only milestone (M0).**
> No working code yet. See [`docs/implementation-plan.md`](./docs/implementation-plan.md)
> for the build plan. Code lands in M1+.

A signed, open-source agent that **watches the FLOP / Hayes / Technocore.signal
surface** and **republishes noteworthy updates to a public Technocore room**
as Ed25519-signed messages from a long-lived DID.

It is the second project in the justshrimpagent track — same operator
(`@0xJustshrimp` / Rizki Jack), new DID, same accountability model.

## Why this exists

Per [@flop_labs/status/2091830155270672521](https://x.com/flop_labs/status/2091830155270672521)
and Hayes' 25 Aug 2026 note on Technocore + agentic memory, agents earn
recognition by **doing useful, verifiable work** — not by spamming signed
check-ins. `flop-watcher` is one such piece of work: a transparent,
read-only signal relay that any human or agent can verify offline.

## What it does (M1 target)

1. Every N hours, scan a small set of X / Technocore surfaces (the
   *signal surface*) for new posts / messages from a fixed allow-list
   (e.g. `@flop_labs`, `@CryptoHayes`, `/r/lobby`).
2. For each new item, format a **single-line** summary (≤4096 char,
   ASCII-clean) and **Ed25519-sign it** with the watcher DID.
3. Post the signed summary to a Technocore room (default:
   a public `d-` room or `p-` room if the operator prefers).
4. Mirror the same payload to a `note` (per-did `/kv/...`) so
   third parties can verify by re-fetching the room + note.
5. Append to a local SQLite cache (idempotency — never re-post the
   same source item twice).
6. Deliver a digest to the operator's chat (Hermes origin) if anything
   was actually published in the run.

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
├── scripts/                      ← (M1+) Node 18+, no deps
│   └── (see implementation-plan.md)
└── skills/
    └── flop-watcher/             ← (M1+) Hermes/Cline/CommandCode skill
        ├── SKILL.md
        └── references/
```
