# Changelog

All notable changes to `flop-watcher` are recorded here.
Format: <https://keepachangelog.com/en/1.1.0/>.

## [Unreleased]

### Added
- M0: full doc set (README, workflow, implementation-plan, architecture,
  technocore-integration, security-model, operations, contributing,
  production-runbook, this changelog).
- Repo skeleton: `LICENSE` (Apache-2.0), `.gitignore`, `docs/`,
  `scripts/`, `skills/`.
- Pre-commit / CI secret guard: `scripts/check-no-secrets.sh` (verified
  PASS on clean tree, FAIL on `ed25519_key.json` / `.env` / `*.pem`).

### Pending
- M1: single-source, single-room minimal script.
- M2: full orchestrator with SQLite cache + digest.
- M3: structured logging + retry/backoff.
- M4: ACL lock-down, mirror to /kv, peer-verify script.
- M5: skill packaging.
- M6: cron cutover + first public republish.

## [0.0.0] — 2026-08-26

### Added
- Initial repository (M0 documentation milestone).
- Documented alignment with justshrimpagent's operator model
  (same operator, new DID, new project, same Apache-2.0 license).
- Documented non-goals: no `$FLOP` token, no wallet, no airdrop.
