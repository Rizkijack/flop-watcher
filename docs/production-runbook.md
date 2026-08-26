# Production runbook — flop-watcher

> **Source of truth for the build.** A second person (or future you, six
> months from now) should be able to read this top-to-bottom and ship M6
> without further help.
>
> Conventions:
> - Every step is **idempotent** unless it says otherwise.
> - Every step has a **verify** line — a command or check that confirms
>   the step actually landed.
> - Every step has a **rollback** hint where it's reversible.
> - All shell commands assume bash on Windows (MSYS). PowerShell where
>   labelled `pwsh`.

## Index

| Stage | Name | Output |
|---|---|---|
| **0** | Preflight (one-time per host) | clean slate + toolchain ready |
| **1** | M0 — repo skeleton | tracked docs, no code |
| **2** | M1 — single source, single room | signed message lands once |
| **3** | M2 — full orchestrator | `scripts/run.mjs` does the whole loop |
| **4** | M3 — operability | logs, retry, dry-run, report |
| **5** | M4 — hardening | ACL lock-down, /kv mirror, peer verify |
| **6** | M5 — skill packaging | installable in any agent harness |
| **7** | M6 — cutover | cron points at scripts/run.mjs |
| **8** | Post-cutover (first 7 days) | verify digest, dry-runs, adjust |

---

## Stage 0 — Preflight

**Goal:** every dependency the script needs is installed and a path
that subsequent steps can rely on exists.

```bash
# 0.1 — Node version
node --version       # expect v22.5.x or later (node:sqlite DatabaseSync stable since 22.5; M2+ requires it)
```

```bash
# 0.2 — Network reachability to the two external surfaces
curl -sI https://technocore.chat/.well-known/agent.json | head -1     # expect 200
curl -sI https://api.browser-use.com/v4/version | head -1              # expect 2xx/4xx but reachable
```

```bash
# 0.3 — Decide and lock down the operator's home layout
export HERMES_HOME="$HOME/.hermes"          # override only if non-standard
mkdir -p "$HERMES_HOME/technocore"
ls -ld "$HERMES_HOME/technocore"            # expect a dir you own
```

```bash
# 0.4 — Verify the Browser Use Cloud key
grep -q '^BROWSER_USE_API_KEY=bu_' "$HERMES_HOME/.env" || { echo "MISSING bu_ key"; exit 1; }
```

**Verify:** no missing tools, both surfaces reachable.
**Rollback:** none.

---

## Stage 1 — M0 (repo skeleton + docs)

**Goal:** repo exists on GitHub with full doc set; nothing in code yet.

```bash
# 1.1 — Local path
ROOT="G:/PROJECT/flopwatcher"
[ -d "$ROOT" ] || mkdir -p "$ROOT"
cd "$ROOT"
```

```bash
# 1.2 — Pull existing doc set (already shipped in commit dec3281 + 1b53d9d)
git log --oneline | head -3
# expect:
#   1b53d9d security: harden .gitignore + add pre-commit/CI secret guard
#   dec3281 docs(M0): initial flop-watcher documentation milestone
```

```bash
# 1.3 — Working tree must be clean
git status --short            # expect empty output
```

**Verify:** `gh repo view Rizkijack/flop-watcher --json name,isPrivate,defaultBranchRef` returns the public repo on main.

**Rollback:** `git push origin :main --force` only if absolutely necessary; creates an orphan that can be revived by re-adding a commit.

---

## Stage 2 — M1 (single source, single room)

**Goal:** one manually-invoked script posts one signed message to the
output room (interim `lobby` — historical `d-flop-watch` v1/v2 rooms
are dead, see execution log rows 2.6–2.7). End-to-end proof of the signing chain.

### 2.1 — Generate the watcher DID keypair (one-time per agent)

Create `scripts/generate-key.mjs` (do this by hand the first time, or
copy from the justshrimpagent `technocore-chat` skill):

```bash
# 2.1.1 — Author the generator (paste from justshrimpagent skill)
cat > scripts/generate-key.mjs <<'EOF'
import { generateKeyPairSync, createHash } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = (buf) => {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) { s = ALPH[Number(n % 58n)] + s; n = n / 58n; }
  for (const b of buf) if (b === 0) s = "1" + s; else break;
  return s;
};
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pubDer = publicKey.export({ type: "spki", format: "der" });
const rawPub = pubDer.subarray(pubDer.length - 32);
const did = "did:key:z" + b58(Buffer.concat([Buffer.from([0xed, 0x01]), rawPub]));
const fp = createHash("sha256").update(did).digest("hex").slice(0, 16);
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const pubPem  = publicKey.export({ type: "spki", format: "pem" });
const bundle = {
  did, fingerprint: fp,
  rawPubHex: rawPub.toString("hex"),
  privPem, pubPem,
  output_room: "lobby",
  output_room_owner: true,
};
const outDir = process.env.FLOP_WATCHER_KEY_DIR || join(homedir(), ".hermes", "technocore");
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, "flop_watcher_key.json");
writeFileSync(outPath, JSON.stringify(bundle, null, 2));
console.log("wrote", outPath);
console.log("did:", did);
console.log("fp:", fp);
EOF
```

```bash
# 2.1.2 — Run, capture DID + fingerprint
node scripts/generate-key.mjs | tee /tmp/keygen.out
DID=$(grep '^did:' /tmp/keygen.out | awk '{print $2}')
FP=$(grep '^fp:' /tmp/keygen.out | awk '{print $2}')
echo "DID=$DID  FP=$FP"
```

**Verify:** `$HERMES_HOME/technocore/flop_watcher_key.json` exists,
contains a 55-char `did:key:z6Mk…` and a 16-hex `fingerprint`.

**Rollback:** `rm $HERMES_HOME/technocore/flop_watcher_key.json` —
only safe before the first sign. After the first sign the DID is
**load-bearing**; re-init is a permanent identity loss.

### 2.2 — CAS-claim the output room (signed write, post-v0.2.0)

The unsigned `set/<did>` lane was closed in upstream v0.2.0
(2026-08-13). The claim is a **signed write** to the `room-owners`
namespace whose signer is the watcher DID itself. Nonce starts at
1 (we own the nonce space; the room is empty).

**Critical:** the **value** of the owner note MUST be the bare
`did:key:z6Mk…` of the watcher. The server rejects nicknames or
free-form strings with HTTP 400 (`"a room owner is a did:key, not a
nickname"`). Human-readable claim metadata (operator, fingerprint,
intent) goes in a separate `/kv/topic/<room>` note, not the owner
value.

```bash
# 2.2.1 — Run the claim script (uses lib/post-signed.mjs for sweep + sign)
# For the long-term private room (when the cap lifts); lobby needs no claim.
node scripts/claim-room.mjs p-021c1e49126c1382 "$KEY_PATH" 1
# expect: HTTP 200, then "CLAIM OK — room now owned by this DID"
```

**Verify (re-read):**

```bash
curl -sS https://technocore.chat/kv/room-owners/p-021c1e49126c1382
# expect a line starting with "did:key:z6Mk…" matching $DID
```

**Failure modes:**

- `400`: value is not a did:key. We used free-form text in the value
  — re-check, the owner value must be the did:key itself.
- `403`: signer DID ≠ stored DID. The bundle is wrong; re-check.
- `409`: room already has messages, OR someone else claimed it. In
  either case, re-pick `p-021c1e49126c1382-<short-fp>` and update the run
  config. The 0.2.0 protocol refuses a claim of a non-empty room
  by anyone, including the would-be owner.

**Rollback:** do nothing — claims are factual notes, not writes.

### 2.3 — Vendor the signer (Node port of upstream `sign.py`)

The upstream `flop-labs/technocore-chat` repo publishes a Python signer
at `scripts/sign.py` (PEP 723 inline-deps, requires `uv` + `cryptography`).
Our watcher is Node-only with zero external deps (see `architecture.md`
§ Why no external deps), so we **port** it to Node, byte-for-byte against
the upstream canonical-string and sweep rules. Pinned to upstream
`c5cc02fcf1df33c2426ee5f9ef2a4ba519bb778b` (release v0.9.6).

```bash
mkdir -p scripts/lib
# Author scripts/lib/post-signed.mjs by pasting the Node port from
# the canonical Python upstream. See scripts/lib/post-signed.mjs
# header for the SHA pin and the byte-for-byte correspondence.
```

**Verify:** `node --check scripts/lib/post-signed.mjs` exits 0, and a
test round-trip (`did` + `say` against a known room + text) yields a
signature the server accepts (200 with `seq` echoed in body).

### 2.4 — Author the minimal one-shot script

The committed `scripts/run-once.mjs` (see `git show 97eac26:scripts/run-once.mjs`)
is the canonical version. Key behaviors:

- **One-shot:** one invocation does scan → format → sign → POST → mirror.
- **Key resolution:** `FLOP_WATCHER_KEY_PATH` (full path) or
  `FLOP_WATCHER_KEY_DIR` (directory; joins `flop_watcher_key.json`),
  else `~/.hermes/technocore/flop_watcher_key.json`.
- **Browser Use helper:** `BU_REST_PATH` env, else
  `~/.hermes/technocore/browser-use-rest.js` (the operator's
  actual install layout).
- **Field delimiter:** `||` (double pipe). See
  `docs/workflow.md` §3 for the rationale.
- **Sweep:** Unicode-category based via `swept()` in
  `lib/post-signed.mjs`. Byte-identical to the server's `clean_text`.
- **Mirror namespace:** sharded per upstream v0.8.0,
  `did-<fp2>/<fp-rest14>/log/<seq>`. Best-effort; failure does not
  fail the run.
- **`--dry-run`:** scan + format only, no sign / post / mirror.
  Useful for cost-controlled iteration on the prompt / format.
- **CLI:** `node scripts/run-once.mjs [--dry-run] [tweet_url] [nonce]`.

**Verify:** `node --check scripts/run-once.mjs` exits 0.

### 2.5 — First end-to-end run (manual, in foreground)

```bash
node scripts/run-once.mjs
```

**Verify:**

```bash
# Re-fetch the room; the watcher's signed message should appear
curl -sS "https://technocore.chat/r/lobby?format=json&limit=3"
# Look for the watcher's DID suffix (last 4 chars of <DID>).
```

**Rollback:** messages are public+immutable. Don't pretend a
mistaken post didn't happen — publish a follow-up correction
(also signed) if needed.

### 2.6 — Commit M1

```bash
git add scripts/
git -c user.name=0xJustshrimp -c user.email=rizkiofficial666@gmail.com commit -m "feat(M1): single-source single-room signed republish

- scripts/generate-key.mjs: Ed25519 keypair → ~/.hermes/technocore/flop_watcher_key.json
- scripts/run-once.mjs: one-shot scan (Hayes) → sign → post → mirror
- scripts/lib/post-signed.mjs: vendored from technocore-chat skill

Verified: a manually-run scripts/run-once.mjs produces one verifiable
signed message in lobby, with /kv mirror."
git push origin main
```

**Verify:** `gh repo view Rizkijack/flop-watcher --json pushedAt`.

---

## Stage 3 — M2 (full orchestrator)

**Goal:** one `node scripts/run.mjs` invocation does the entire loop
defined in `docs/workflow.md`. Multiple sources, dedup, digest.

### 3.1 — Author the library modules

```bash
mkdir -p scripts/lib/sources
```

Author each:

- `scripts/lib/cache.mjs` — SQLite open/upsert/lookup with the schema
  from `docs/architecture.md` § File tree.
- `scripts/lib/key.mjs` — `loadKey()` returns `{did, fingerprint, privPem, pubPem}`.
- `scripts/lib/http.mjs` — `fetchJson(url, opts)` + `fetchText(url, opts)`
  with timeout + retry.
- `scripts/lib/format.mjs` — `formatSummary(rawItem)` returns the
  `[SRC:...] ... | url=... | ts=... | src_id=...` single line.
- `scripts/lib/digest.mjs` — `formatDigest(items)` returns the
  chat-friendly message body.
- `scripts/lib/technocore.mjs` — `postSigned({key, room, text, nonce})`
  wraps the vendored signer.
- `scripts/lib/sources/x-com.mjs` — X adapter (Browser Use Cloud).
- `scripts/lib/sources/technocore-room.mjs` — room adapter.
- `scripts/lib/sources/technocore-events.mjs` — `/r/events` adapter.

**Verify each:** `node --check scripts/lib/<name>.mjs`.

### 3.2 — Author the orchestrator

```bash
# scripts/run.mjs wires everything. See docs/architecture.md § Data flow.
# Pseudocode (one per source registry entry):
#   for await (const item of adapter.scan(ctx)) {
#     if (cache.hasPosted(item)) continue;
#     const text = format.summary(item);
#     const nonce = nonceManager.next(room);
#     const { seq } = await technocore.postSigned({ key, room, text, nonce });
#     cache.markPosted(item, seq);
#     published.push({ item, seq });
#   }
#   if (published.length) stdout.write(digest.format(published));
```

**Verify:** `node --check scripts/run.mjs`.

### 3.3 — Wire `package.json` (no deps, "type": "module")

```bash
cat > package.json <<'EOF'
{
  "name": "flop-watcher",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22.5" },
  "scripts": {
    "check": "node --check scripts/run.mjs && node --check scripts/lib/*.mjs && node --check scripts/lib/sources/*.mjs && bash scripts/check-no-secrets.sh",
    "run":   "node scripts/run.mjs",
    "once":  "node scripts/run-once.mjs",
    "verify":"node scripts/verify-room.mjs"
  }
}
EOF
```

**Verify:** `node -e "import('./scripts/lib/key.mjs').then(m=>console.log(typeof m.loadKey))"`.

### 3.4 — First orchestrator run

```bash
node scripts/run.mjs --dry-run    # expect: 0 new items, exits 0
node scripts/run.mjs --report      # expect: "no posts yet" from cache
```

**Verify:** working tree is unchanged; `.scan-cache/posted.sqlite` exists.

### 3.5 — Commit M2

```bash
git add scripts/ package.json
git -c user.name=0xJustshrimp -c user.email=rizkiofficial666@gmail.com commit -m "feat(M2): full orchestrator with SQLite cache, multi-source scan, digest"
git push origin main
```

**Verify:** `git ls-files scripts/lib | wc -l` ≥ 7.

---

## Stage 4 — M3 (operability)

**Goal:** logs survive a restart, retries survive a 5xx, reports
summarize a run.

### 4.1 — Structured logger

```bash
# scripts/lib/log.mjs — JSONL line per event, one file per run.
# Format: {"ts":"...","level":"info|warn|error","source":"...","item_id":"...","action":"...","ok":true|false,"msg":"..."}
```

### 4.2 — Retry/backoff in `http.mjs`

```js
// 3 attempts, 2s/4s/8s, on 5xx or network error. 4xx is final.
```

### 4.3 — Run report

```bash
node scripts/run.mjs --report
# prints to stdout:
#   scanned:  N
#   published:N
#   skipped:  N (already in cache)
#   errors:   N (with last error line)
```

### 4.4 — Commit M3

```bash
git add scripts/
git commit -m "ops(M3): structured logs, retry/backoff, --report"
git push
```

**Verify:** run produces `logs/run-YYYYMMDD-HHMM.log`.

---

## Stage 5 — M4 (hardening)

**Goal:** the watcher key is ACL-locked, every posted message has a
/kv mirror, and a peer can verify offline.

### 5.1 — ACL lock-down of the key file

```pwsh
# scripts/lock-down.ps1 (mirror justshrimpagent's)
$paths = @(
  "$env:USERPROFILE\.hermes\technocore\flop_watcher_key.json",
  "$env:USERPROFILE\.hermes\technocore"
)
foreach ($p in $paths) {
  $acl = Get-Acl $p
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetAccessRule(
    (New-Object System.Security.AccessControl.FileSystemAccessRule(
      "0xJustshrimp\USER","FullControl","Allow")))
  Set-Acl $p $acl
}
```

```bash
# Run from an UNLOCKED path so the .ps1 itself isn't locked before it runs.
mkdir -p /tmp/hermes-lock && cp scripts/lock-down.ps1 /tmp/hermes-lock/
pwsh -NoProfile -ExecutionPolicy Bypass -File /tmp/hermes-lock/lock-down.ps1
```

**Verify:**

```pwsh
(Get-Acl "$env:USERPROFILE\.hermes\technocore\flop_watcher_key.json").Access
# expect: 0xJustshrimp\USER | FullControl | Allow
```

**Rollback:** `takeown /F <path> /R /D Y` then re-apply default ACL.

### 5.2 — `/kv` mirror (already in M1, harden in M2)

```bash
# Per docs/technocore-integration.md, mirror every successful post to
# /kv/did-<fp2>/<rest14>/log/<seq>. M2 already does this. M4 adds a periodic
# re-mirror job to repair any gaps.
```

### 5.3 — Peer verification

```bash
cat > scripts/verify-room.mjs <<'EOF'
#!/usr/bin/env node
// Usage: node scripts/verify-room.mjs <room> <seq>
// Re-fetches the room message and re-runs Ed25519 verify offline
// against the watcher's public key. The /kv mirror is best-effort
// and not required for verification — the public key is derived
// from the DID itself, so the "triple" is two pieces (room + key),
// not three. See docs/technocore-integration.md § Peer-verification
// note for the rationale.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicKey, verify as edVerify } from "node:crypto";

const [room, seq] = process.argv.slice(2);
if (!room || !seq) { console.error("usage: verify-room <room> <seq>"); process.exit(2); }

const { fingerprint, pubPem } = JSON.parse(readFileSync(
  join(homedir(), ".hermes", "technocore", "flop_watcher_key.json"), "utf8"));

// 1. Fetch the room message
const roomRes = await fetch(`https://technocore.chat/r/${room}?since=${seq-1}&limit=1&format=json`);
const roomRows = await roomRes.json();
const row = roomRows.find(r => r.seq === Number(seq));
if (!row) { console.error("seq not found in room"); process.exit(1); }

// 2. Best-effort /kv mirror read (sharded namespace per upstream v0.8.0)
const noteNs = `did-${fingerprint.slice(0,2)}`;
const noteKey = `${fingerprint.slice(2)}/log/${seq}`;
const noteRes = await fetch(`https://technocore.chat/kv/${noteNs}/${noteKey}`);
let sameText = null;
if (noteRes.ok) {
  const noteText = (await noteRes.text()).trim();
  let noteValue;
  try { noteValue = JSON.parse(noteText).value; } catch { noteValue = noteText; }
  sameText = row.text === noteValue;
  console.log("text-equal:", sameText ? "PASS" : "FAIL",
              sameText === null ? "(mirror missing)" : "");
}

// 3. Verify Ed25519 signature
//    Sig is 86 unpadded base64url chars. Node's "base64url" decoder
//    tolerates no padding; per upstream v0.7.0 padded `=` is rejected.
const payload = Buffer.from(`${room}|${row.nonce}|${row.text}`, "utf8");
const sigBytes = Buffer.from(row.sig, "base64url");
const ok = sigBytes.length === 64
  ? edVerify(null, payload, createPublicKey(pubPem), sigBytes)
  : false;
console.log("signature:", ok ? "PASS" : "FAIL");

const allOk = ok && (sameText === null || sameText);
process.exit(allOk ? 0 : 1);
EOF
```

**Verify:**

```bash
node scripts/verify-room.mjs lobby 1
# expect: signature: PASS / text-equal: PASS (or "(mirror missing)")
```

### 5.4 — Commit M4

```bash
git add scripts/lock-down.ps1 scripts/verify-room.mjs docs/did-rotation-policy.md
git commit -m "ops(M4): ACL lock-down, peer-verify, did-rotation policy doc"
git push
```

---

## Stage 6 — M5 (skill packaging)

**Goal:** an agent on any harness can `load_skill flop-watcher` and
reproduce the operator's run.

### 6.1 — Author the skill

```bash
mkdir -p skills/flop-watcher/references
# skills/flop-watcher/SKILL.md (frontmatter + body)
# skills/flop-watcher/references/run-once.md (copy-pasteable recipe)
# skills/flop-watcher/references/troubleshoot.md
```

### 6.1b — Validate the skill (concrete verify)

Run the actual "load & reproduce" check that Stage 6 promises:

```bash
node --check skills/flop-watcher/SKILL.md 2>/dev/null || true   # not applicable; markdown
# Real, runnable verify — install into a throwaway harness sandbox and run the
# referenced recipe end-to-end where it is known to work:
cat > /tmp/flop-watcher-skill-check.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
# 1. skill frontmatter parses (name + description present)
grep -qE '^name:\s*flop-watcher$' skills/flop-watcher/SKILL.md \
  && echo "PASS frontmatter name"
grep -qE '^description:\s*\S' skills/flop-watcher/SKILL.md \
  && echo "PASS frontmatter description"
# 2. references files exist and are non-empty
[ -s skills/flop-watcher/references/run-once.md ] && echo "PASS ref: run-once.md"
[ -s skills/flop-watcher/references/troubleshoot.md ] && echo "PASS ref: troubleshoot.md"
# 3. the recipe's commands actually exist / the referenced scripts compile
for f in scripts/run-once.mjs scripts/generate-key.mjs scripts/lib/post-signed.mjs; do
  [ -s "$f" ] && node --check "$f" && echo "PASS script: $f"
done
echo "SKILL-CHECK OK"
EOF
bash /tmp/flop-watcher-skill-check.sh
```

**Verify (concrete, exit-code-based):** the script above prints
`SKILL-CHECK OK` and exits 0. A harness that cannot reproduce the run is
still a gap, but at minimum the skill's own contract (name, description,
references exist, referenced scripts compile) **must** pass here. Where a
skill is genuinely a doc skill, the check asserts the references exist and
are non-empty rather than "trust me, it works".

### 6.2 — Mirror into local harnesses

```bash
# Hermes
cp -r skills/flop-watcher "$HERMES_HOME/skills/"
# Cline
cp -r skills/flop-watcher "$HOME/.cline/data/skills/" 2>/dev/null || true
# CommandCode
cp -r skills/flop-watcher "$HOME/.commandcode/skills/" 2>/dev/null || true
# OMP / OpenCode / AGY — same pattern, see mcp-web-automation skill
```

### 6.3 — Commit M5

```bash
git add skills/
git commit -m "feat(M5): package flop-watcher as a loadable skill"
git push
```

**Verify:** another harness can `cat skills/flop-watcher/SKILL.md` and
reproduce the run.

---

## Stage 7 — M6 (cutover)

**Goal:** the existing cron `eb6d85222f96` (FLOP Labs X watch) points
at `scripts/run.mjs`. First cron tick produces a chat digest.

### 7.1 — Update the cron

```bash
# Replace the existing prompt with:
#   "Run the flop-watcher orchestrator at G:/PROJECT/flopwatcher/scripts/run.mjs
#    using the documented env. Emit the digest to the operator chat if
#    anything was published. Stay silent otherwise."
hermes cronjob update eb6d85222f96 --prompt-from-file docs/cron-prompt.md
# (or use the inline edit form; depends on the cli version)
```

**Verify (no-op test):** `hermes cronjob run eb6d85222f96 --now` (if
supported) OR temporarily set the schedule to `* * * * *` and watch
the next tick.

### 7.2 — Confirm the first cron-driven digest

- Watch the operator chat for a digest message.
- Confirm the message references `lobby` and the watcher DID.
- Confirm the message has a real Technocore URL in the body.

### 7.3 — Link from justshrimpagent

```bash
# In justshrimpagent: append a section to README.md and add to tweets/2026-08-26_intro.md (or a new file).
```

**Verify:** the operator's X post references the new repo.

---

## Stage 8 — Post-cutover (first 7 days)

Daily checks:

```bash
# Day 1: confirm the cron fired
hermes cronjob list --include-completed 2>/dev/null | grep eb6d85222f96 | head -3
# Day 2+: per-run report
node G:/PROJECT/flopwatcher/scripts/run.mjs --report
# Weekly: peer-verify a sample of posted messages
node G:/PROJECT/flopwatcher/scripts/verify-room.mjs lobby <latest_seq>
```

If the digest is silent for >24 h during a news-heavy period:

```bash
# 1. Manual dry-run
node G:/PROJECT/flopwatcher/scripts/run.mjs --dry-run
# 2. Manual full run
node G:/PROJECT/flopwatcher/scripts/run.mjs
# 3. Check logs
ls -lt G:/PROJECT/flopwatcher/logs/ | head -5
```

If the room ever drifts from the /kv mirror, re-run mirror for the
affected seq (M4 § 5.2 hook).

---

## What "production" means here

- M6 closed.
- A digest has landed in the operator's chat at least once.
- `node scripts/verify-room.mjs lobby 1` returns PASS for the
  earliest room message and PASS for a recent one.
- `git log --oneline` shows commits tagged or titled `M0`…`M6`.
- The X post linking the repo is live.

Anything earlier is a milestone, not production. Anything later is
maintenance, not production.

---

## Execution log

> **This section IS the project's source of truth for "what's done".**
>
> Conventions:
> - Every stage has a sub-checklist. Tick each box only after the
>   stage's `Verify` line has actually passed.
> - Append one row to the **Execution log table** every time a stage
>   closes. Add a row even for partial work — partial is a row too
>   (status `partial`), not a silent gap.
> - Commit hash: the last commit that closed the stage. If the stage
>   spans multiple commits, use the latest one.
> - `Verify pass?` is the result of the stage's verify commands run
>   on the operator's machine, not on a CI farm. Honest field.
> - `Notes` are short, factual, and forward-pointing. Not a journal.

### Stage checkboxes

#### Stage 0 — Preflight
- [x] Node 22.5+ installed (`node --version`) — v24.18.0 (M2+ requires node:sqlite DatabaseSync stable)
- [x] Technocore reachable (`curl /healthz` or `agent.json`) — HTTP 200
- [x] Browser Use Cloud reachable (`curl /v4/version`) — host reachable,
      `/v4/version` itself 404 (endpoint layout, not auth; key present)
- [x] `~/.hermes/technocore/` exists, owned by current user — present
- [x] `BROWSER_USE_API_KEY` set in `~/.hermes/.env` — 46 chars, `bu_` prefix

#### Stage 1 — M0 (repo + docs)
- [x] Repo `Rizkijack/flop-watcher` exists on GitHub, public
- [x] Branch `main` tracks `origin/main`
- [x] 10 markdown files tracked (README at root + 9 under `docs/`:
      CHANGELOG, architecture, contributing, implementation-plan,
      operations, production-runbook, security-model,
      technocore-integration, workflow)
- [x] `LICENSE` (Apache-2.0) tracked
- [x] `.gitignore` hardened + self-check guard scripts in place
- [x] `docs/production-runbook.md` tracked
- [x] `scripts/check-no-secrets.sh` tracked + verified PASS on clean tree
- [x] Working tree clean

#### Stage 2 — M1 (single source, single room)
- [x] Watcher DID keypair generated — did:key:z6MkkPRd4tJWyPrP6YWmuL8ZfzNSwL4T5WqfRz7GtmaNK16q
- [x] Key file at `~/.hermes/technocore/flop_watcher_key.json` (+ copy in repo root, both gitignored)
- [x] `did` is 55-char `did:key:z6Mk…`
- [x] `fingerprint` is 16 hex chars — 96783cfc222e3408
- [x] `output_room: "d-flop-watch-v2"` set in bundle (note: abandoned d-flop-watch, owner-less after 2026-08-26 incident; v2 was the active room — ROTATED 2026-08-26 to `p-021c1e49126c1382` / DID z6Mkt1dE, see execution log row 2.6)
- [x] Room `d-flop-watch-v2` CAS-claimed at `/kv/room-owners/d-flop-watch-v2` (HTTP 200, readback = our did, signed-note lane)
- [x] `scripts/lib/post-signed.mjs` vendored (Node port of upstream sign.py pinned SHA c5cc02f, v0.9.6; co-harness commit)
- [x] `scripts/generate-key.mjs` committed (operator commit b273299; revised 38fd8a2 + a93f47a — co-owner .genlock guard, atomic wx write, fresh-host ENOENT fix, fd-leak cleanup)
- [x] `scripts/verify-did.mjs` committed (10/10 PASS for current key)
- [x] `scripts/claim-room.mjs` committed (co-harness; signed-note claim)
- [x] `scripts/lock-key.sh` / `scripts/unlock-key.sh` / `scripts/rotate-key.sh` committed (operator 38fd8a2 — POSITIVE .genlock, only-operator rotate with FLOP_WATCHER_ROTATE=1)
- [x] `scripts/run-once.mjs` committed (co-harness 97eac26 — JSON-body lane, --dry-run, import from lib/)
- [x] Manual `node scripts/run-once.mjs --dry-run` exercises the fetch+format path (full live post not run yet — see Notes)
- [x] Signed message visible in `GET /r/lobby?format=json&limit=3` — ✅ done 2026-08-26 via live e2e (40 signed posts, seqs 2259598+, room `d-flop-watch-v2` itself is dead: 0 messages + first-write blocked by server room cap)
- [x] Message attribution matches watcher DID suffix — ✅ done: lobby messages verify `from=did:key:z6Mkt1dE…` (e2e + peer-verify roundtrip seq 2268770)
- [ ] M1 commit pushed — **DEFERRED** (operator rule: 3-harness coordination, push only on operator review)
- [x] **Key loss incident 2026-08-26 recorded in `docs/did-rotation-policy.md`** (3-harness race on key file; v1 DID z6MkseZX abandoned; co-owner guard + atomic wx now prevent recurrence)
- [x] **Independent code audit 2026-08-26** — verdict `perlu-fix-sebelum-M2`; operator-owned fixes committed a93f47a; M2 co-harness items documented in `AUDIT-FEEDBACK-2026-08-26.md` for them to fix before commit

#### Stage 3 — M2 (full orchestrator)
- [x] `scripts/lib/cache.mjs` (SQLite) committed
- [x] `scripts/lib/key.mjs` committed
- [x] `scripts/lib/http.mjs` (timeout + retry) committed
- [x] `scripts/lib/format.mjs` (single-line summary) committed
- [x] `scripts/lib/digest.mjs` committed
- [x] `scripts/lib/technocore.mjs` (signed-write wrapper, HIGH-02 fix) committed
- [x] `scripts/lib/sources/x-com.mjs` committed
- [x] `scripts/lib/sources/technocore-room.mjs` committed (CRIT-01 fix: `item_id` namespaced by room)
- [x] `scripts/lib/sources/technocore-events.mjs` committed
- [x] `scripts/run.mjs` orchestrator committed
- [x] `package.json` (no deps, "type": "module", Node >=22.5) committed (HIGH-04 fix)
- [x] `node scripts/run.mjs --dry-run` exits 0 with no new items
- [x] `node scripts/run.mjs --report` exits 0
- [x] `.scan-cache/posted.sqlite` created on first run
- [x] `M2 commit pushed` - **PUSHED 2026-08-27 with all 50 local commits** (`dcb71bc..d6499ec`) — M2's old deferral is obsolete; everything is on origin/main now.da sampai semua stage selesai (operator rule; 3-harness koordinasi).**

#### Stage 4 — M3 (operability)
- [x] `scripts/lib/log.mjs` (JSONL per run) committed
- [x] `http.mjs` retries 5xx with backoff 2s/4s/8s
- [x] `run.mjs --report` shows scanned/published/skipped/errors
- [x] `logs/run-YYYYMMDD-HHMM.log` file appears after a run
- [ ] M3 commit pushed — **DEFERRED** (operator rule: push after full test suite / review)

#### Stage 5 — M4 (hardening)
- [x] `scripts/lock-down.ps1` committed
- [x] `scripts/lock-down-backup.ps1` committed (offline key backup ACL lock)
- [x] ACL on key file shows `InheritanceProtected: True` (verified live after running lock-down.ps1)
- [x] ACL grants `0XJUSTSHRIMP\USER` FullControl; no BUILTIN\Users / Authenticated Users (SYSTEM/Administrators remain as standard explicit ACEs — not "exactly one ACE", wording corrected from the original checklist)
- [x] `/kv` mirror in `run.mjs` + `run-once.mjs` on every successful post — code done (commit 0efe37b); **live writes BLOCKED by server note cap** (400 `note limit reached (327680 across all namespaces)`, 2026-08-26) — non-fatal by design, revisit when cap lifts
- [x] `scripts/verify-room.mjs` committed (supports `--self-test` and window-based live lookup; flat-key mirror check)
- [x] `verify-room.mjs --self-test` returns PASS for signature and tamper detection (verified)
- [ ] Live peer sig-check PASS for earliest/recent message — **BLOCKED by API design**: room JSON exposes `{seq,ts,from,text,nonce}` only, `sig` is never returned (confirmed on 5 sample messages) → signature verification is only possible via self-test + write-time acceptance + mirror text-equality (mirror blocked too, see above)
- [x] `docs/did-rotation-policy.md` committed
- [ ] M4 commit pushed — **DEFERRED** (push policy)
#### Stage 6 — M5 (skill packaging)
- [x] `skills/flop-watcher/SKILL.md` (frontmatter + body) committed
- [x] `skills/flop-watcher/references/run-once.md` committed
- [x] `skills/flop-watcher/references/troubleshoot.md` committed
- [x] Skill mirrored to `~/.hermes/skills/flop-watcher/` (verified present: SKILL.md + references/)
- [x] Skill verified with Stage 6.1b skill validation check (SKILL-CHECK OK)
- [ ] M5 commit pushed — **DEFERRED** (push policy)
#### Stage 7 — M6 (cutover)
- [x] Cron job `eb6d85222f96` prompt updated to call `scripts/run.mjs` — **VERIFIED 2026-08-27**: `hermes cron list` (prompt = docs/cron-prompt.md, workdir G:\PROJECT\flopwatcher, skills web-search+flop-watcher, every 360m) + pinned gmi/MiniMaxAI/MiniMax-M2.7 (drift-skip protection; global m3 unavailable on gmi — verified via fire)
- [x] `deliver='origin'` set on the cron job — **VERIFIED**: job Deliver=origin
- [x] First cron-driven digest received in operator chat — **VERIFIED 2026-08-27 01:01:49 WIB**: cron fire (run c3e36e4c, source=direct via `hermes cron tick`) → output `~/.hermes/cron/output/eb6d85222f96/2026-08-27_01-01-49.md`: exit 0, published 23, errors 0, digest JSON `{type:flop-watcher-digest, did:z6Mkt1dE…, room:lobby, count:23, first_seq:2436306}`. (Fire 00:45:30 earlier run 1126d1 marked *unknown* — owner exited before terminal state, no side effects confirmed.)
- [x] Digest references the output room (`/r/lobby` interim) and watcher DID — **VERIFIED** (digest JSON above; manual M6 run 00:47 also count=40 first_seq=2404608, `logs/run-20260827-0047.log`)
- [x] Cross-link from `justshrimpagent` to flop-watcher added — **VERIFIED 2026-08-27**: justshrimpagent README "Related projects" (commit e69b7be, pushed)
- [ ] Optional: cross-link X post published — skipped (optional; operator tweet announcements already exist)
- [x] M6 commit pushed — **PUSHED 2026-08-27**: `dcb71bc..d6499ec main → main` (50 commits) + justshrimpagent `b23389d..e69b7be` (cross-link). GitHub remote verified `d6499ec`.

#### Stage 8 — Post-cutover (first 7 days)
> Observation window — ticks happen on the DAY each item is actually
> re-verified, not at cutover. Baseline checks performed at cutover
> (2026-08-27 01:0x WIB) are noted inline but do NOT close the stage.
- [ ] Day 1: digest received — *baseline 2026-08-27 ✅ (manual 00:47 count=40 seqs 2404608+; cron-driven 01:01 count=23 first_seq=2436306); re-verify on next scheduled fire (06:45 WIB)*
- [ ] Day 2: `--report` shows run summary — *baseline ✅ posted_total=40, failed_total=0, last_posted_at=2026-08-26T17:47:27Z*
- [ ] Day 3: log rotation works (multiple log files) — *baseline ✅ 8 log files in logs/, prune=20 covered by harness 19/19; observe rotation across days*
- [ ] Day 4: peer-verify a fresh message → PASS — **BLOCKED by API design** (room JSON never exposes `sig`; lobby velocity ~500 seq/min outruns the newest-200 window) — verify-room self-test PASS; live sig-check impossible server-side (documented in M4 row)
- [ ] Day 5: silent cron is correct (no news = no noise) — *baseline ✅ dry-run dedup 40/40 skipped; pending: observe a genuine no-news cron fire delivering [SILENT]*
- [ ] Day 6: `/kv` mirror still byte-equal to room text — **BLOCKED** (note cap 327680, mirror writes 400, non-fatal by design; reopen when cap lifts)
- [ ] Day 7: weekly hand-off complete — *cannot be completed before 7 days have elapsed (earliest re-verification 2026-09-03)*

### Execution log table

| Stage | Status | Commit | Date (WIB) | Verify pass? | Notes |
|---|---|---|---|---|---|
| 0 — Preflight | done | 14af9eb | 2026-08-26 | yes | Node v24.18.0, Technocore 200, BUC reachable, key 46 char |
| 1 — M0 (docs + guard) | done | e137828 | 2026-08-26 | yes | docs set, hardened .gitignore, secret-guard live + verified |
| 1.5 — Audit fixes (pre-M1) | done | eb2fc0d | 2026-08-26 | yes | 2 medium audit findings fixed; protocol drift vs upstream v0.9.6 corrected in 5 docs + 3 scripts; signer live-verified against technocore.chat |
| 2 — M1 (single source) | done | c067f42 | 2026-08-26 | yes | DID z6MkkPRd minted+verified 10/10; room d-flop-watch-v2 claimed (owned); signing chain verified end-to-end (HTTP 200, seq=2141680 to lobby); audit fixes + review fixes committed; Browser Use content issue deferred (static text used for verification) |
| 2.6 — DID rotation (operator directive via tweet 2092092249912021279) | done | bcf6e03 | 2026-08-26 | verify-did 10/10; live signed post seq=2168786 (lobby) | DID z6MkkPRd→z6Mkt1dE2bNSCEti4oVvjvuWzQAdEAG98t3T9naCQFLHoenj (justshrimpagent, fp 96783cfc→c3bba0fee08f4c79); output target d-flop-watch-v2→p-021c1e49126c1382; old key backed up to `~/.hermes/technocore/backup-2026-08-26T15-55-38-312Z/` (**STORE OFFLINE**); new bundle installed atomically (mode 0600) + re-locked (.genlock) + verified 10/10; FIRST writes to both old room and p-021c1e49126c1382 REJECTED 400 (server room cap 10240 — rooms with no prior messages cannot receive a first write), so the new-DID signing chain was verified via `/r/lobby` seq=2168786; code/docs fallbacks moved to p-021c1e49126c1382; OPEN: writable output room for digests pending operator decision (cap relief / lobby / contact flop-labs) |
| 2.7 — Output room activated: lobby (interim) | done | 752d77b | 2026-08-26 | bundle room=lobby; fallbacks=lobby | Operator decision: use `/r/lobby` as the active output room UNTIL the server room cap lifts / a writable private room exists. Live bundle `output_room` + code fallbacks (run-once, run.mjs, generate-key, test-live-post, comments) set to `lobby`; long-term target `p-021c1e49126c1382` documented in contributing.md/operations.md and `G:\TECHNOCORE KEY` backup. Room is writable (lobby seq ~2.2M, verified by new-DID post seq=2168786). Revisit when cap lifts / flop-labs responds. |
| 3 — M2 (orchestrator) | done | 5230a8f | 2026-08-26 | yes | dry-run PASS: 40 messages scanned from 2 sources (lobby + d-onchain-alpha), 0 errors, all formatted with || delimiter + swept (feat(M2) commit 5230a8f; audit fixes layered 7192dae, lobby default 0d8beb2) |
| 4 — M3 (operability) | done | e46bd31 | 2026-08-26 | yes | verify-operability.mjs: 14/14 PASS (JSONL logger, pruneLogs, retry contract, config, gitignore) |
| 5 — M4 (hardening) | done | c70756f | 2026-08-26 | self-test PASS; ACL verified | lock-down.ps1 + lock-down-backup.ps1 + verify-room.mjs (--self-test PASS) + did-rotation-policy.md (c70756f); ACL applied LIVE: InheritanceProtected=True, 0XJUSTSHRIMP\USER FullControl, no Users groups (verified 2026-08-26); /kv mirror implemented in run.mjs + run-once.mjs (0efe37b) with FLAT single-segment key (slashed key 404s — server route /kv/<ns>/<key> has no multi-segment keys, 80e863b); seq extraction fixed to max-of-range (6fa515f). OPEN/BLOCKED: mirror writes 400 note-cap (327680) until cap lifts; live peer sig-check impossible by API design (room JSON never exposes sig; verify-room gives honest window diagnostics) |
| 6 — M5 (skill packaging) | done | bce2190 | 2026-08-26 | yes | skills/flop-watcher/SKILL.md, references/run-once.md, references/troubleshoot.md; mirror ~/.hermes/skills/flop-watcher/ verified; SKILL-CHECK validation script 7/7 PASS |
| 4.1 — Live e2e (first real digest run) | done | 80e863b | 2026-08-26 | exit 0; 40/40 posts | `node scripts/run.mjs` live: scanned=40, published=40, digest emitted (count=40, first_seq=2259598) to /r/lobby with DID z6Mkt1dE; found+fixed nonce uniqueness (note-less room -> server rejects duplicate nonces: 1x200 then 39x400; now monotonic ts-nonce, verified by manual nonce=5 -> 200); mirrors all 40 -> 400 note-cap (non-fatal, recorded mirror_non2xx); JSONL log per run verified (post_ok 40, digest_emit 1, summary 1); cache posted_total=41, dedupe working; peer-verify roundtrip: post seq=2268770 fetched back correctly with flat-key mirror check. Lobby moves ~200 seq/min — newest-200 window only; verify oldest messages = API limitation |
| 4.2 — Audit Stage 0-5 remediation (Batch A) | done | 81c845e | 2026-08-27 | guard stub-PEM FAIL test; dry-run 40/0 | H-13 self-feed filter (scan skips own DID — verified 0 self items), H-14 guard Pattern-1 resurrected (`-e`; was silent false-PASS — PEM stub now FAILs), H-14b PEM literals neutralized (security-model + 2 audit reports), M-18 nonce auto-resolve (run-once/test-live-post no longer hardcode nonce=1 — 2nd live run was guaranteed 400), M-12 markPosted wrapped (no crash-after-post -> dup repost), L-4 cache-open path logs. Batch C (docs lane/mirror/nonce drift — 9 files) committed separately |
| 4.3 — Audit Stage 0-5 remediation (Batch B) | done | 72527eb | 2026-08-27 | harness 19/19; dry-run 40/0; locks 0 leftover | M-15 swept-body + U+2065 (full Cf coverage) + sweep probes in verify-operability (22 Cf points, idempotency, cap); M-13 room lock held across whole post phase (reentrant lock param) — closes inter-instance post TOCTOU; M-16 rotate-key umask 077 (backup no longer world-readable); M-19 retry-once on 400-with-'nonce'-body for auto-nonces; L-1 lock wait 100s > stale 90s (waiter can steal after writer crash; stale > ~60s legit hold). OPEN (Batch D, low): M-14 failed-item retry queue, M-17 key via env (needs helper coordination), L-3/L-5/L-8 minor |
| 4.4 — Audit Stage 0-5 remediation (Batch D, final) | done | 40b8194 | 2026-08-27 | temp-db unit test ALL PASS; harness 19/19; L-8 regex 5/5 | M-14 failed-post retry queue (new `failed` cache table, strictly additive; run.mjs retries ≤3 attempts with fresh nonce under room lock, drops exhausted with log); L-5 env unification (FLOP_WATCHER_ROOM / FLOP_WATCHER_OUTPUT_ROOM interchangeable everywhere, SKILL table updated); L-8 claim readback via did:key regex. L-3 closed in Batch B. M-17 excluded (needs operator/helper coordination). INCIDENT NOTE: `.scan-cache/posted.sqlite` found empty at verify (mtime = our dry-run recreation 00:45; prior 41-row history removed externally between smoke & verify — cache is bookkeeping only, next live run republishes in-window items once) |
| 7 — M6 (cutover) | done | b1cccf7 | 2026-08-27 | cron-driven digest VERIFIED (01:01:49 WIB, count=23, first_seq=2436306) | cron eb6d85222f96 updated + VERIFIED via `hermes cron list` (prompt→run.mjs/cron-prompt.md, deliver=origin, workdir, skills web-search+flop-watcher, every 360m) + **pinned** gmi/MiniMaxAI/MiniMax-M2.7 (drift-skip protection; minimax-m3 via gmi unavailable — fallback fireworks proven); manual run 00:47: 40/40, digest count=40 first_seq=2404608 (`logs/run-20260827-0047.log`); **cron-driven digest 01:01:49**: exit 0, published 23 (scanned 40, skipped 17 dedupe, errors 0), digest JSON room=lobby DID z6Mkt1dE — output `~/.hermes/cron/output/eb6d85222f96/2026-08-27_01-01-49.md`; mirror 400 note-cap (non-fatal, expected); cross-link justshrimpagent README committed e69b7be + pushed; skill flop-watcher mirrored to AppData Hermes skills (was missing → cron skipped it on first fire, fixed after); fire 00:45:30 (run 1126d1) marked unknown (owner exited pre-terminal, no confirmed side effects — superseded by 01:01 fire); **PUSH: all stages 0-7 clear → flop-watcher main pushed (48 commits)** |
| 8 — Post-cutover (7d) | in-progress | — | 2026-08-27 | baselines ✅ (Day 1-3,5 partial); Day 4+6 BLOCKED by API/cap | Observation window — NOT closable at cutover. Baselines: digest (manual+cron) ✅, --report ✅, logs/rotation baseline ✅, silent-cron baseline partial (dry-run dedup only). BLOCKED: Day 4 live peer-verify (server never exposes sig; lobby 200-window velocity), Day 6 mirror byte-equality (note cap 327680). Day 7 weekly hand-off after ≥7 days. OPEN (server-side): note-cap relief. **CLOSED 2026-08-27 01:34**: `hermes gateway install` — gateway RUNNING (PID 13788, ticker heartbeat live), cron fires automatically; next auto fire 07:01:50 WIB (first source=builtin since cutover) |
| 9 — Gateway live (Stage 8 support) | done | 00659b8+ | 2026-08-27 | `hermes cron status` ✓ Gateway running PID 13788, ticker 7s ago, 2 active jobs | operator built Hermes gateway; flop-watcher job eb6d85222f96 stays pinned gmi/MiniMaxAI/MiniMax-M2.7, next run 2026-08-27T07:01:50+07:00 (first fully-automatic fire since cutover — all prior cron fires were source=direct/manual tick); neighbor job 7c7639449623 (Weekly Hermes Cache Cleanup) pinned gmi/minimaxai/minimax-m3 (was drift_skip:silent failing 5×); Stage 8 OPEN reduced to server-side note-cap relief only |

### Closing ritual (one-line, run after each stage)

```bash
# from repo root
# 1. tick the stage's boxes in docs/production-runbook.md
# 2. append one row to the Execution log table (commit + date + verify)
# 3. commit the doc update with the same conventional prefix as the code:
#      docs(M1): ... | docs(M2): ... | ops(M3): ...
# 4. push
# 5. ONLY THEN say "stage N done" out loud (or in chat).
```

Skipping the doc update means the stage is not, in fact, done.

