# DID rotation policy — flop-watcher

**This document is a commitment, not a server feature.** It mirrors the
convention established in
[justshrimpagent](https://github.com/Rizkijack/justshrimpagent)'s policy.

The watcher DID is minted at **M1** (see `production-runbook.md` § 2.1).
Until M1, this document is a forward-looking commitment; there is no key
yet to protect.

## Commitment

- **No re-init.** Loss of the watcher private key = loss of the watcher's
  identity. We will not rotate to a new DID to "start fresh" or to dodge
  restrictions.
- **One DID per watcher.** No clones, no impersonation of other DIDs.
- **Signed messages are forever.** We will not delete past signed messages.
  The watcher's public history is part of its identity.

## What we will do on key loss

1. **Stop posting immediately.** No unsigned messages under a confusable
   nickname.
2. **Publish a "key loss" announcement** in the current output room (see
   runbook execution log for the active room), signed by the remaining key
   if accessible, else by nickname, saying the DID is no longer controlled.
3. **Disclose the loss publicly** on `@0xJustshrimp`.
4. **Mint a new DID** and a fresh output room, with a clear lineage note in
   their own README.

## What we will NOT do

- Mint a new DID to circumvent a suspension.
- Sign messages from a "lost" DID.
- Hide key loss to maintain perceived eligibility.

## Backup

Status mirrors `security-model.md` § Backup. As of 2026-08-26:

- **Canonical key:** `~/.hermes/technocore/flop_watcher_key.json` (ACL-locked
  to operator-only; `scripts/lock-key.sh` sets `.genlock` + chmod 0400).
- **Offline backup:** `G:\TECHNOCORE KEY\flop_watcher_key.json` — byte-identical
  copy, sha256 `e578330ce2062f0b9a183a3301ed30a0fc8a22e1a53f608896115dfb4b5feee8`,
  ACL-locked to operator-only via `scripts/lock-down-backup.ps1`
  (inheritance off, `0XJUSTSHRIMP\USER:(F)` only). Target hardening for DPAPI
  encrypted + passphrased export remains a future step, but a verified offline
  copy now exists.

## Official identity (2026-08-26)

Per operator's public X posts (2092092249912021279, 2092328330322477511) and
the justshrimpagent repo, this project's official identity is the **operator
DID** `did:key:z6Mkt1dE2bNSCEti4oVvjvuWzQAdEAG98t3T9naCQFLHoenj`
(fp `c3bba0fee08f4c79`, output room `p-021c1e49126c1382`) — not a separate
watcher DID. See `security-model.md` § Key ownership for the operator-only rule.

Last updated: 2026-08-26
