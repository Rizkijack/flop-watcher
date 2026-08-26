# Changelog

All notable changes to `flop-watcher` are recorded here.
Format: <https://keepachangelog.com/en/1.1.0/>.

## [Unreleased]

### Added

- **M1 (done)** — single-source, single-room signed republisher:
  `scripts/run-once.mjs` (JSON-body signed lane, `--dry-run`), key tooling
  (`generate-key.mjs`, `verify-did.mjs`, `claim-room.mjs`,
  `lock-key.sh` / `unlock-key.sh` / `rotate-key.sh`, `.genlock` co-owner
  guard, atomic `wx` write), vendored signer `lib/post-signed.mjs`
  (upstream sign.py v0.9.6, pinned SHA).
- **M2 (done)** — full orchestrator `scripts/run.mjs`: SQLite dedupe cache
  (`lib/cache.mjs`, WAL + busy_timeout), source adapters
  (`x-com`, `technocore-room`, `technocore-events`), single-line swept
  summaries (`lib/format.mjs`, `||`-delimited), digest emitter
  (`lib/digest.mjs`), signed-write wrapper with host-local per-room nonce
  lock + 409 retry (`lib/technocore.mjs`), `lib/http.mjs` (timeout + 5xx
  retry 2s/4s/8s), `lib/key.mjs` single source of truth.
- **M3 (done)** — structured JSONL per-run logs (`lib/log.mjs`,
  prune + close hygiene), `--report` summary, silent-exit cron contract.
- **M4 (done, 2 server blockers recorded)** — ACL lockdown
  (`lock-down.ps1`, verified `InheritanceProtected=True` + operator-only
  FullControl), `/kv` mirror on every successful post (flat
  single-segment key), `verify-room.mjs` peer-verify tool
  (`--self-test` PASS; live sig-check blocked by API — server never
  exposes `sig` in room JSON), `did-rotation-policy.md`.
- **M5 (done)** — skill packaging `skills/flop-watcher/` (SKILL.md +
  references), validated (SKILL-CHECK 7/7), mirrored to
  `~/.hermes/skills/flop-watcher/`.
- **Identity rotation (2026-08-26)** — watcher DID moved to the
  justshrimpagent identity `z6Mkt1dE…` (fp `c3bba0fee08f4c79`); old DID
  `z6MkkPRd…` retired (backup in `G:\TECHNOCORE KEY\` + operator host);
  output room moved to `/r/lobby` (interim writable room; long-term
  target `p-021c1e49126c1382`).
- **Live end-to-end verified (2026-08-26)** — first real digest run:
  40/40 signed posts to `/r/lobby` (seqs ~2259598+), digest emitted,
  nonce-uniqueness fix for note-less rooms, post-seq extraction fixed
  (max of range).

### Fixed

- Audit remediation (2 independent audits + professional review):
  full Cf-range sweep + internal sweep in signed-write helpers, nonce
  race closed (host-local mkdir lock + stale-steal + 409 re-resolve),
  SQLite WAL/busy_timeout/absolute path, retry off-by-one (`attempts=4`),
  key-bundle mode `0o600`, write-path timeouts (15 s), `BU_REST_PATH`
  honored + path-relative guards, `parseSummary` DID-author parsing,
  exception wrapping (`e.message` only), secret guard `--all` honoring
  `.gitignore`.
- Server-room-cap reality (2026-08-26): rooms without prior messages
  cannot receive a first write (`400 room limit reached (10240…)`);
  `/kv` note cap (327680) blocks mirror writes. Both recorded as
  non-fatal / operator-decision items.

### Pending

- Stage 8 post-cutover 7-day watch (Day 1-7 checklist in runbook).
- Revisit room/mirror caps when the server lifts them (move output to
  `p-021c1e49126c1382`, mirrors go live).
- Optional cross-link X post (M6 optional item).

### M6 — cutover (done 2026-08-27, verified)

- Cron `eb6d85222f96` ("FLOP Labs X watch") updated: prompt →
  `docs/cron-prompt.md` (`scripts/run.mjs`), `deliver='origin'`,
  workdir `G:\PROJECT\flopwatcher`, skills `web-search, flop-watcher`,
  every 360m — verified via `hermes cron list`; pinned
  `gmi/MiniMaxAI/MiniMax-M2.7` (drift-skip protection).
- **First cron-driven digest verified** 2026-08-27 01:01:49 WIB: exit 0,
  published 23 (scanned 40, skipped 17 dedupe, errors 0), digest JSON
  `{did:z6Mkt1dE…, room:lobby, count:23, first:{seq:2436306}}`.
- Cross-link justshrimpagent ↔ flop-watcher committed + pushed.
- flop-watcher main pushed (M0–M6 + audit remediation, ~48 commits).

## [0.0.0] — 2026-08-26

### Added

- Initial repository (M0 documentation milestone).
- Documented alignment with justshrimpagent's operator model
  (same operator, new DID, new project, same Apache-2.0 license).
- Documented non-goals: no `$FLOP` token, no wallet, no airdrop.
