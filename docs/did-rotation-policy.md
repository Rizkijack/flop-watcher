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

Status mirrors `security-model.md` § Backup. Key file is ACL-locked; a DPAPI
encrypted copy and a passphrased export are the target hardening steps.

Last updated: 2026-08-26
