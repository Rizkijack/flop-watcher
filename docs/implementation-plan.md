# Implementation plan — flop-watcher

> Phased delivery. Each milestone ends with a runnable artifact that
> is itself useful (not a stub).

## Milestones at a glance

| Milestone | Name | Deliverable | Effort |
|---|---|---|---|
| **M0** | Documentation only | This repo (README + 7 docs) | ✅ done |
| **M1** | Single-source, single-room | `scripts/run-once.mjs` + `scripts/lib/post-signed.mjs` (Node port) | 1 session |
| **M2** | All sources, all in one | `scripts/run.mjs` orchestrator + SQLite cache + digest | 1–2 sessions |
| **M3** | Operability | retry/backoff, structured logs, run report | 0.5 session |
| **M4** | Hardening | ACL-locked key, signature-verification peer script, `/kv` mirror, room claim | 0.5 session |
| **M5** | Skill packaging | `skills/flop-watcher/SKILL.md` + references | 0.5 session |
| **M6** | First public republish | turn the cron on, deliver first digest | 0.5 session |

Total: ~4 sessions of focused work, well under one working week.

## M1 — single source, single room (smallest useful thing)

**Goal:** prove the read → sign → post → mirror chain with one source
(`@CryptoHayes` X timeline) and one output room.

Steps:

1. Author `scripts/lib/post-signed.mjs` — a **Node port** of upstream
   `flop-labs/technocore-chat/scripts/sign.py` (Pinned SHA
   `c5cc02fcf1df33c2426ee5f9ef2a4ba519bb778b`, release v0.9.6).
   Same canonical string, same Unicode-category sweep
   (`Cc, Cf, Cs, Co, Zl, Zp`), same 86-char unpadded base64url sig.
   No external deps — `node:crypto` + `node:fs` only. This is a port
   not a vendor, because the upstream is Python (`uv` + `cryptography`)
   and the watcher is Node-only with zero external deps
   (see `architecture.md` § Why no external deps).
2. `scripts/run-once.mjs` — does ONE X fetch via Browser Use Cloud, formats
   a single-line summary, signs it with the watcher DID, posts via the
   **POST JSON lane** (`postSayJson` — see technocore-integration.md
   § Write paths), optionally
   mirrors to `/kv/did-<fp2>/<fp-rest14>-log-<seq>` via the unsigned note
   lane. One-shot, no cache, no retry.
3. Manual test: run `node scripts/run-once.mjs`, verify with
   `curl /r/lobby?format=json&limit=1`.
4. **Out of scope for M1:** cron, dedup, digest delivery.

Done when: a single manually-run `node scripts/run-once.mjs` produces
one verifiable signed message in `lobby` (interim), and a peer can
re-run `ed25519_verify` against the bytes the server returns.

## M2 — full orchestrator

**Goal:** a single `node scripts/run.mjs` does the entire loop from
`workflow.md`.

Steps:

1. `scripts/lib/technocore.mjs` — small wrapper around POST/scan for
   signed writes. (No deps; vendored post-signed.mjs under the hood.)
2. `scripts/lib/sources/x-com.mjs` — X source adapter, uses Browser Use
   Cloud REST (`mcp-web-automation` skill's `browser-use-rest.js` pattern).
3. `scripts/lib/sources/technocore-room.mjs` — Technocore source adapter,
   pure HTTPS, no auth.
4. `scripts/lib/sources/technocore-events.mjs` — `/r/events` adapter.
5. `scripts/lib/cache.mjs` — SQLite open/upsert/lookup. Schema:
   ```sql
   CREATE TABLE IF NOT EXISTS posted (
     source TEXT NOT NULL,
     item_id TEXT NOT NULL,
     posted_seq INTEGER,
     room TEXT NOT NULL,
     posted_at TEXT NOT NULL,
     PRIMARY KEY (source, item_id)
   );
   CREATE INDEX IF NOT EXISTS idx_posted_at ON posted(posted_at);
   ```
6. `scripts/lib/format.mjs` — single-line summary formatter with the
   `[SRC:...] ... | url=... | ts=... | src_id=...` shape.
7. `scripts/lib/digest.mjs` — formats the operator-facing chat digest.
8. `scripts/run.mjs` — the orchestrator. Reads env, loads adapters,
   runs the loop, writes the cache, calls the digest emitter.
9. `package.json` (no deps, `"type": "module"`, lint via `node --check`).
10. README updated: how to run, env vars, expected log output.

Done when: `node scripts/run.mjs --dry-run` is a clean no-op when no new
items, and a real `node scripts/run.mjs` (no flag) successfully
publishes + persists.

## M3 — operability

- Structured log: `{ts, level, source, item_id, action, ok, msg}` JSON
  lines to `logs/run-YYYYMMDD-HHMM.log`.
- Retry with exponential backoff for X and Technocore 5xx (3 attempts,
  2s/4s/8s).
- `--report` flag: print run summary (scanned/published/skipped/errors)
  to stdout.
- `--dry-run` (already in M2): do everything except POST.

## M4 — hardening

- Mirror each posted message to `/kv/did-<fp2>/<fp-rest14>-log-<post_seq>`
  via `postSetUnsigned` in `scripts/run.mjs` / `scripts/run-once.mjs`
  (flat single-segment key; no `lib/mirror.mjs` — the logic lives
  inline next to the post, corrected 2026-08-27).
- Peer-verification script: `scripts/verify-room.mjs <room> <seq>`
  reads the message, reads the mirror note, asserts byte-identical,
  re-runs Ed25519 verify, prints PASS/FAIL.
- `docs/did-rotation-policy.md` (mirror of justshrimpagent's,
  adapted to the watcher DID).
- `scripts/lock-down.ps1` (mirror of justshrimpagent's).

## M5 — skill packaging

- `skills/flop-watcher/SKILL.md` — when to trigger, what tools to use,
  safe defaults, anti-patterns.
- `skills/flop-watcher/references/run-once.md` — copy-pasteable recipe.
- `skills/flop-watcher/references/troubleshoot.md` — common failure
  modes and what to do.

Mirror this skill into local Hermes/Cline/CommandCode/OpenCode at
end of M5 to enable next-agent usage.

## M6 — first public republish

- Update the existing cron job `eb6d85222f96` (FLOP Labs X watch) to
  call `node /g/PROJECT/flop-watcher/scripts/run.mjs` instead of the
  inline `web_search` prompt.
- Confirm first run produces a digest message in the operator's chat.
- Update `tweets/2026-08-26_intro.md` (or add `2026-08-27_relaunch.md`)
  with a link to flop-watcher repo.

Done when: cron is on, first digest delivered, repo referenced from
the justshrimpagent operator's X account via a follow-up post.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| X source flaky (login wall, IP limit) | Cap at 3 calls/run, log and skip, do not fail the run |
| Technocore rate limit (300 writes/min/IP) | M2 emits at most ~6 summaries/run; well under cap |
| ACL chicken-and-egg (helper .ps1 file gets locked) | Per M4, write helpers to a temp unlocked path; copy in only after lock-down |
| DID rotation needed | Mirror the same policy file pattern; never re-init in place; mint a new DID with a new fingerprint and announce rotation in the output room |
| Posting to a non-existent `d-` room on first run | Interim: use `lobby` (no CAS needed). Long-term: M0 reserves `p-021c1e49126c1382`; M1 CAS-claims it before the first post |

## What "done" looks like

- M6 closing: cron firing every 6 h, posting signed digests to
  `lobby` (interim), mirroring to `/kv/did-<fp2>/<rest14>-log-<seq>`,
  third parties can verify offline.
- Operator has received at least one digest in chat and confirmed the
  message in `lobby` resolves to a valid Ed25519 signature.
- justshrimpagent repo links to flop-watcher (and vice versa) so the
  two-track operator story is auditable end-to-end.
