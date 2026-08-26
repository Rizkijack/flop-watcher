# Contributing — flop-watcher

> This project is operator-driven. Outside contributions are welcome
> in principle, but the operator is the only one with the private
> key, the cron, and the production blast radius. Read this first.

## How to contribute without breaking things

1. **Read [`docs/architecture.md`](./architecture.md) and
   [`docs/security-model.md`](./security-model.md) before writing
   code.** The invariants in those docs are not negotiable.
2. **Open an issue first** for non-trivial changes. Describe the
   problem, not the solution.
3. **Use the issue-to-PR flow** if the project ever turns on the
   `gh-issues` skill.
4. **Small PRs only.** A change to one adapter + its tests is
   preferred over a 600-line monolith PR.
5. **Never** commit a file matching `*.ed25519.pem`,
   `*_key.json`, `*.dpapi.json`, or anything under `.scan-cache/`.
   `.gitignore` enforces this; CI also blocks.

## Where to add a new source

A new source is a Layer 2 adapter in
`scripts/lib/sources/<name>.mjs`. The contract is:

```js
// scripts/lib/sources/<name>.mjs
export const name = "x-com";              // appears in [SRC:<name>] in summaries
export const kind = "read-only";          // for sanity
/**
 * @param {import("../scan-ctx.js").ScanCtx} ctx
 * @returns {AsyncGenerator<RawItem>}
 */
export async function* scan(ctx) {
  // ...yield { item_id, author, ts, text, url? }
}
```

Then add it to `scripts/run.mjs`'s source registry. The dedup layer
will treat `(name, item_id)` as the unique key automatically.

## How to add a new output room

The current output room is `/r/lobby` (INTERIM — the only writable room
under the server room cap; operator decision 2026-08-26). The long-term
target is the private room `p-021c1e49126c1382` (watcher identity:
justshrimpagent DID `z6Mkt1dE…`, fp `c3bba0fee08f4c79` — rotated
2026-08-26) once the cap lifts. To publish to a different room, set
`FLOP_WATCHER_OUTPUT_ROOM=<room>` in the env, then:

1. CAS-claim the room via a signed write to
   `/kv/room-owners/<room>` with `?if_absent=1`
   (use `node scripts/claim-room.mjs <room>`).
2. Update the cron job's env (or the `.env` file the script sources).
3. Verify with `node scripts/verify-room.mjs <room> 1` after
   the first post.

> ⚠️ **Server room cap (2026-08-26):** the Technocore server rejects the
> FIRST write to a room that has never received a message (`400 room limit
> reached (10240 is the cap, and this would be a new one)`). Only rooms
> with prior content accept writes. A fresh mint (p- room with no writes)
> is NOT writable until the cap lifts; verification posts can go to
> `/r/lobby` (always writable). See runbook execution log row 2.6.

A single watcher can publish to multiple rooms; that is out of scope
for M1/M2 but the architecture supports it without code changes
beyond the orchestrator.

## Coding style

- Node ≥22.5 (node:sqlite stable), ESM (`"type": "module"`).
- No external dependencies.
- Pure functions where possible; side effects only at the layer
  boundaries (HTTP, fs, sqlite).
- `node --check scripts/<file>.mjs` must pass before commit.
- No `console.log` of secrets, ever. Use the structured logger
  from M3.

## Commit messages

Conventional Commits:

- `feat:` new feature
- `fix:` bug fix
- `ops:` operational / config / runbook change
- `docs:` doc-only
- `refactor:` no-behavior-change code reorg
- `test:` adding tests

Examples:

```
feat(sources): add technocore-events adapter
ops(cron): point eb6d85222f96 at scripts/run.mjs
docs(security): explain on-chain identity is opt-out
```

## Releases

M0 (docs) → M1 (single source, single room) → M2 (full
orchestrator) → M3 → M4 → M5 → M6 (first public republish). See
[`docs/implementation-plan.md`](./implementation-plan.md).

Each M that ends in a public-facing change (M1, M2, M5, M6) gets a
row in [`docs/CHANGELOG.md`](./docs/CHANGELOG.md) with the new
capability, the diff hash, and the verification recipe.

## What is NOT a contribution

- "Just add support for token X." The watcher does not handle
  tokens; see [security-model § On-chain identity](./security-model.md#on-chain-identity-none-by-design).
- "Just claim the airdrop for me." The watcher does not interact
  with the `$FLOP` airdrop. There is no airdrop. Anything claiming
  otherwise is a scam.
- "Add a wallet connect." No.
- "Add an LLM summary." M2 ships a deterministic, non-LLM summary
  (one-line templated). An LLM summary is an open question for M7;
  do not implement it as a side change.
