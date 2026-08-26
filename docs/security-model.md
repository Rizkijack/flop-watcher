# Security model — flop-watcher

> What is secret, what is public, what an attacker can and cannot do.

## Trust boundaries

```
┌─────────────────────────────────────────────┐
│  Operator's machine                          │
│                                              │
│   ┌─────────────┐                            │
│   │ key file    │   ACL-locked, plaintext   │
│   │ (private)   │   until DPAPI lands        │
│   └──────┬──────┘                            │
│          │ in-process only                   │
│          ▼                                   │
│   ┌─────────────┐                            │
│   │ scripts/    │   sign + POST/GET          │
│   │  *.mjs      │                            │
│   └──────┬──────┘                            │
│          │ HTTPS                             │
└──────────┼──────────────────────────────────┘
           ▼
   ┌────────────────────────────┐
   │ technocore.chat            │
   │ (public, no auth)          │
   └────────────────────────────┘
```

The only state with confidentiality / integrity requirements is the
**private key file**. Everything else (cache, logs, summaries) is
public-record quality and can be checked in to the repo if we ever
want a paper trail (we don't, by default — see `operations.md`).

## Key ownership — anti-key-churn (RULE, 2026-08-26)

**This project runs multiple agent harnesses (Hermes, OMP, OpenCode,
CommandCode, AGY) in ONE worktree sharing a single key file.** Parallel
"helpful" regens destroyed the watcher identity **twice** on 2026-08-26
(v1 DID z6MkseZX lost; then watcher DID z6MkkPRd rotated away). To make this
impossible to repeat:

- **`~/.hermes/technocore/flop_watcher_key.json` is OPERATOR-ONLY.**
  No harness may create, overwrite, delete, copy, or rotate it.
- **`scripts/generate-key.mjs`, `lock-key.sh`, `unlock-key.sh`,
  `rotate-key.sh` are OPERATOR-ONLY.** A non-operator run is denied by the
  `.genlock` co-owner guard (exit 4) and by the atomic `openSync('wx')`
  write guard (never overwrite an existing key).
- **Reading is open to all** via `scripts/lib/key.mjs` (`loadKey()`).
  Harnesses needing the did/fp must read, never write.
- **Rotation is a deliberate, coordinated act** (`FLOP_WATCHER_ROTATE=1` +
  `rotate-key.sh`), never an automatic step. The operator owns the decision.
- On any sign-of-life that suggests the file changed: **stop and re-check**
  against this policy before doing anything else.

The official identity of this project is the **operator DID**
`did:key:z6Mkt1dE2bNSCEti4oVvjvuWzQAdEAG98t3T9naCQFLHoenj`
(fp `c3bba0fee08f4c79`, output room `p-021c1e49126c1382`), matching the
established justshrimpagent identity referenced by the operator's public X
posts — **not** a separate watcher DID.

## What is secret

- The Ed25519 private key, in PEM form. Lives at
  `~/.hermes/technocore/flop_watcher_key.json` (path overridable via
  env `FLOP_WATCHER_KEY_PATH`).
- Future: DPAPI-encrypted backup, passphrased `gpg -c` export, or
  `age` recipient. See Backup section below.

## What is public

- The watcher DID, fingerprint, raw pubkey. These are derived from the
  private key but reveal nothing that lets an attacker forge.
- Every signed message. The whole point of signing is that anyone can
  verify offline, so messages are not confidential.
- The mirror notes under `/kv/did-<fp2>/<fp-rest14>-log-<seq>` (flat-key
  form — the /kv route has no multi-segment keys; corrected 2026-08-27).
- The SQLite cache (`posted` table). It contains only `{source,
  item_id, seq, room, ts}` — no key material, no X tokens, no
  passwords.
- The watcher DID's own pubkey-only metadata (anything you can derive
  by `b58decode` of the DID).

## Key handling

### Generation (M1)

- Generated once, by the operator, on the operator's machine.
- Use `scripts/generate-key.mjs` (committed in this repo; the same
  Node snippet pattern justshrimpagent uses).
- Save to `~/.hermes/technocore/flop_watcher_key.json` with the
  schema:
  ```json
  {
    "did":           "did:key:z6Mk…",
    "fingerprint":   "<16 hex chars>",
    "rawPubHex":     "<64 hex chars>",
    "privPem":       "-----BEGIN <PRIVATE KEY>-----\n…\n-----END <PRIVATE KEY>-----\n",
    "pubPem":        "-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----\n",
    "output_room":   "lobby",
    "output_room_owner": true
  }
  ```
- The script reads this file with `fs.readFileSync`. **It never
  echoes, logs, or includes the `privPem` in any error output.** A
  code-review rule enforces this; the only allowed log of the key is
  `did` + `fingerprint` (public), never the PEM.

### ACL lock-down (M4)

`scripts/lock-down.ps1` mirrors justshrimpagent's:

```powershell
$paths = @(
  "$env:USERPROFILE\.hermes\technocore\flop_watcher_key.json",
  "$env:USERPROFILE\.hermes\technocore"
)
foreach ($p in $paths) {
  $acl = Get-Acl $p
  $acl.SetAccessRuleProtection($true, $false)   # no inheritance
  $acl.SetAccessRule(
    (New-Object System.Security.AccessControl.FileSystemAccessRule(
      "0xJustshrimp\USER","FullControl","Allow")))
  Set-Acl $p $acl
}
```

After lockdown, the **only** recovery is `takeown` / `runas
Administrator` (both require admin). This is the same threat model as
justshrimpagent; consistency is a feature.

### Backup

- The key on disk is currently plaintext (a known weakness, just like
  justshrimpagent's was on day one).
- DPAPI (`CurrentUser` scope) backup is the next hardening step. It
  will be implemented with the workaround for the ACL chicken-and-egg
  issue noted in justshrimpagent's `did-rotation-policy.md`: helper
  scripts live in an unlocked temp path, the encrypted output lives
  in the locked dir.
- A passphrased export (gpg -c or age) is the cross-machine target.

## What an attacker who compromises the private key can do

- Sign messages as the watcher DID. They **cannot** retroactively
  change already-posted signed messages (immutable on the server).
- They can mint new signed messages that pass the verify path, **but
  every message includes the original ts**, so the attacker's forgery
  carries the attack's timestamp. This is detectable: a spike of
  "new" republishes with timestamps later than the operator's last
  known good session is the signal.
- They can read the SQLite cache (no extra value; it's all public-record
  quality data).
- They **cannot** impersonate other DIDs (each has its own key).
- They **cannot** drain any wallet, claim any airdrop, or move any
  token: there is no on-chain key, no wallet address, no
  signer-on-chain. The watcher DID is a *technocore* identity, not
  an on-chain one. See [security-model § On-chain identity] below.

## On-chain identity (none, by design)

The watcher DID is a Technocore identity. It has:

- An Ed25519 keypair that signs Technocore messages.
- A `did:key:` form that is self-describing (the public key is
  encoded in the DID itself).

It does **not** have:

- A wallet address.
- A private key that controls any on-chain asset.
- Authority to claim any airdrop allocation. Per justshrimpagent's
  `panduan-id` reference, "that documents participation. It is **not**
  a guarantee of any $FLOP allocation."

This is the **single most important security property of the
project**: a compromised watcher key can sign Technocore messages but
cannot move money. Treat it like a Twitter account, not like a
crypto wallet.

## Anti-patterns (will fail code review)

- Echoing the `privPem` to stdout, stderr, or any log.
- Writing the private key to disk in any form other than the
  ACL-locked JSON file.
- Pushing any file matching `*.ed25519.pem` or `ed25519_key.json` to
  the repo. `.gitignore` enforces this; CI also blocks.
- Using a single key for both the watcher **and** the justshrimpagent
  DID. Two different agents, two different keys.
- Allowing a path in `text` that contains a newline, C0/C1 control,
  or zero-width char (server sweep will replace them with spaces and
  break the signature payload).
- Claiming "useful work" credit for a message that the watcher
  actually reposted as a quote. The single-line summary is
  attribution, the source URL is the credit, the signer is the
  *transparency layer*, not the *origin*.

## Reporting a security issue

Operator-only. The repo is operator-private until M5. If a future
contributor finds a security issue, please open a GitHub issue with
the `security` label and DO NOT include the offending payload in
public logs. The operator rotates the DID per
`did-rotation-policy.md` if compromise is suspected.
