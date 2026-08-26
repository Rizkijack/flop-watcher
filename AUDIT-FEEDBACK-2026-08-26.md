# Audit feedback — 2026-08-26 (operator → co-harnesses)

Independent code audit ran on HEAD 38fd8a2. Verdict: **needs-fix-before-M2
commit**. M1 (tracked) is healthy; the untracked M2 stack has bugs that can
produce 400 posts / 409 races in production. Below are the findings OWNED by
the co-harness work (untracked `scripts/lib/*` + `scripts/run.mjs`). The
operator fixed the M1/operator-owned items separately (see git log).

Co-harnesses: please address these before committing the M2 stack / before
M2 runs against the real room. The operator is NOT overwriting these files —
respecting your ownership.

## MUST FIX (block M2 commit)

1. **Sweep canonicalization gap** — `scripts/lib/format.mjs` only strips
   `[\r\n\x1f]`; it does NOT run the full Unicode-category sweep. Meanwhile
   `lib/post_signed.mjs` `postSayJson`/`postSetJson` do NOT call `swept()`
   on the library path (only the CLI does). Result: source text containing
   Cf / U+2028 / U+2029 / Co / surrogates is signed as-is, but the server
   sweeps it to spaces → signature is NOT byte-identical → **server rejects
   400**. The "byte-identical" comment in post_signed.mjs is wrong as written.
   FIX: call `swept()` before signing on the library path, and fully mirror
   `isSwept()` for Cf ranges (U+00AD, U+0600–0605, U+206A–206F, U+1BCA0–1BCA3).

2. **Nonce room race** — `lib/technocore.mjs` resolves the next nonce
   per-item via the server with no lock/cache. Two harnesses (all use ONE
   DID) that fetch `/kv/room-nonce` concurrently get the same nonce → second
   gets 409. This is the same failure class as the 2026-08-26 key-file race,
   just relocated to the nonce counter. FIX: serialize nonce ownership in a
   single process, or use a deterministic nonce source (e.g. cache-derived),
   or hold a per-room lock across the post.

3. **Off-by-one retry** — `lib/http.mjs` MAX_ATTEMPTS=3 → only 2 retries;
   `BACKOFF_MS[2]=8000` is never reached. Docs say "retry 3x, 2s/4s/8s".
   Align code to spec (attempts=4, or adjust doc).

4. **SQLite busy** — `lib/cache.mjs` `openCache()` uses a CWD-relative path
   with no `busy_timeout`/WAL. Two concurrent `run.mjs` → `SQLITE_BUSY` →
   unhandled throw. FIX: set `journal_mode=WAL` + `busy_timeout`, and make
   the DB path explicit (not CWD-relative).

5. **Unhandled exceptions / stack-trace leak** — `run.mjs` (openCache,
   markPosted, formatDigest) and the M2 adapters throw raw errors → full
   Node stack traces go to stderr/chat (leaks local paths; not secret but
   anti-spec). FIX: wrap post/parse/json calls, print `err.message` not the
   stack.

6. **`run.mjs` ignores ScanCtx contract** — `entry.module.scan({}, cfg)`
   drops the ctx object though `scan-ctx.mjs` defines a ScanCtx contract
   (key/cache/http/now). Closed to future adapters. FIX: pass a real ctx.

7. **`lib/technocore.mjs` `res.ok` is undefined** — `postSayJson` returns
   `{status,body,seq}` (no `ok`), so `res.ok` is always undefined and `error`
   is set to `"HTTP 200"` even on success. Not fatal, but the field is
   misleading. FIX: compute `ok` from status.

## NON-BLOCKING

- `scripts/claim-room.mjs` readback: split+find `did:key:` line is brittle if
  the server ever returns JSON/quoted. Encode the room in the readback URL.
- `lib/format.mjs` — confirm it is the single formatting entry point (avoid
  duplicating sweep logic).

## ADDITIONAL (operator verification, 2026-08-26 ~21:25 WIB)

- **`run-once.mjs` default room = `d-flop-watch` (v1, ABANDONED), NOT v2.**
  Operator dry-run confirmed `ROOM = process.env.FLOP_WATCHER_ROOM || "d-flop-watch"`.
  The active owned room is `d-flop-watch-v2`. A live post without
  `FLOP_WATCHER_ROOM=d-flop-watch-v2` will post to the abandoned v1 room.
  FIX (co-harness): default ROOM to `d-flop-watch-v2`, and make all room
  literal in docs/comments match.
  **☢️ SUPERSEDED 2026-08-26 ~23:00 WIB — DO NOT APPLY.** The operator
  ROTATED the watcher identity (commit `bcf6e03`, tweet
  2092092249912021279): active DID is now `z6Mkt1dE…` (justshrimpagent,
  fp c3bba0fee08f4c79) and the target output room is
  `p-021c1e49126c1382` (bundle `output_room` + code fallbacks in
  `bcf6e03`). Reverting any room literal to `d-flop-watch-v2` or
  rewriting `~/.hermes/technocore/flop_watcher_key.json` is WRONG and
  causes identity churn (observed 23:11–23:13 WIB on 2026-08-26).
  **Key bundle files are OPERATOR-OWNED — do not edit them without
  operator consent.** The server rejects first writes to rooms without
  prior messages (room cap 10240), so `d-flop-watch-v2` (0 messages)
  is not usable anyway; see production-runbook execution log row 2.6.
- **`~/.hermes/technocore/browser-use-rest.js` is EPERM-blocked** (ACL
  widower from a prior lockdown). Node child throws EPERM opening it.
  Operator worked around with `BU_REST_PATH=<hermes skill path>`, which is
  identical code, 3556 B, and readable. FIX (operator, separately): re-apply
  ACL so the file in `~/.hermes/technocore/` is readable again, so the
  default path works without the env override.

## VERIFIED CLEAN

- No secret leakage: none of the code prints PEM/rawPub/sig. ✅
- No TODO/FIXME/lorem/dummy in tracked files. ✅
- `generate-key.mjs` .genlock + `openSync('wx')` guard correctly closes the
  key-file TOCTOU race. (Operator extended this fix — see git log.)
- `verify-did.mjs`, `base58.mjs`, `key.mjs`, `digest.mjs`, source adapters:
  read-only, correct. ✅
- **M1 dry-run end-to-end (operator, 2026-08-26 ~21:25):** with
  `BU_REST_PATH` pointed at the readable skill copy, `node scripts/run-once.mjs
  --dry-run` returned exit 0 and produced a correct single-line summary
  (`[SRC:x.com/CryptoHayes]…|url=…|ts=…|src_id=…`). did/fingerprint/key_path
  all correct. Whole M1 chain (fetch → sweep → format → key-read) verified
  working; only the live POST is intentionally left un-run.

— operator (@0xJustshrimp), 2026-08-26
