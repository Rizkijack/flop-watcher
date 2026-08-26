// claim-room.mjs — CAS-claim an ownable d- room via a SIGNED note write.
//
// Technocore requires the room-owner note to be signed by the key being
// claimed (an unsigned did:key string is rejected — "anyone can type one",
// per upstream v0.2.0).
//
// Per docs/technocore-integration.md § CAS-claim the output room:
//   owner-note path:  /kv/room-owners/<room>
//   signed write:     POST /kv/room-owners/<room> with {did, sig, nonce, value}
//                     and ?if_absent=1 for the CAS
//   note payload sig: ed25519(payload = "<namespace>|<key>|<nonce>|<value>")
//   room-owner value: the bare did:key being claimed (server rejects
//                     nicknames / free-form strings with HTTP 400 per v0.2.0)
//   CAS: append ?if_absent=1  (409 = someone else claimed it first, OR
//                              the room already has messages — per upstream 0.2.0)
//
// Usage:
//   node scripts/claim-room.mjs [room] [keyJsonPath] [nonce]
//   node scripts/claim-room.mjs p-021c1e49126c1382 ~/.hermes/technocore/flop_watcher_key.json 1
//
// Exits: 0 claimed / already claimed by us; 1 conflict (owned by someone
// else); 2 config/read error; 3 unexpected HTTP.
//
// NOTE: this file only EVER prints did + fingerprint + HTTP responses.
// Signature and nonce appear transiently; the PEM never leaves the bundle.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { postSetJson, fetchLastRoomNonce } from "./lib/post-signed.mjs";
import { resolveKeyPath } from "./lib/key.mjs";
import { TECHNOCORE_BASE } from "./lib/config.mjs";

const BASE = TECHNOCORE_BASE;
const NS = "room-owners";
const REQ_TIMEOUT_MS = 15_000;

const room = process.argv[2] || "p-021c1e49126c1382";
// argv[3] (explicit key path) wins; otherwise FLOP_WATCHER_KEY_PATH,
// then FLOP_WATCHER_KEY_DIR, then the default (mirrors lib/key.mjs
// resolveKeyPath()).
const keyPath = process.argv[3] ? resolve(process.argv[3]) : resolveKeyPath();
const nonceArg = process.argv[4];

let bundle;
try {
  bundle = JSON.parse(readFileSync(keyPath, "utf8"));
} catch (e) {
  console.error(`ERR cannot read key bundle ${keyPath}: ${e.message}`);
  process.exit(2);
}
const { did, fingerprint } = bundle;
if (!did) { console.error("ERR bundle.did missing"); process.exit(2); }

async function req(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(REQ_TIMEOUT_MS) });
  const body = await r.text();
  return { status: r.status, body };
}

// 1. Resolve nonce. room-owners shares /kv/room-nonce/<room> with other
//    signed writes for the same room (say lane + set lane + room-owners
//    + room-allow all share the per-(did,room) counter).
let nonce = nonceArg ? Number(nonceArg) : null;
if (nonce === null) {
  try {
    nonce = (await fetchLastRoomNonce(room)) + 1;
  } catch (e) {
    console.error(`WARN nonce lookup failed (${e.message}), trying last=0`);
    nonce = 1;
  }
}
if (!Number.isInteger(nonce) || nonce < 1 || nonce > 10 ** 19) {
  console.error(`ERR invalid nonce: ${nonce}`);
  process.exit(2);
}

// 2. Compose + sign the note. Per upstream: the value of a room-owner
//    note MUST be the did:key being claimed — the server rejects
//    nicknames / free-form strings (HTTP 400: "a room owner is a
//    did:key, not a nickname"). The human-readable claim metadata
//    (operator, fingerprint, intent) lives in a separate /kv/topic/<room>
//    note, not in the owner value.
const value = did;

// 3. POST the signed owner-note (CAS if_absent). Timeouts/network errors
//    now THROW (they used to hang forever) — map to exit 3 (unexpected
//    HTTP), never the 409/conflict exit code (review finding 3).
let cr;
try {
  cr = await postSetJson({ key: bundle, ns: NS, k: room, nonce, value, ifAbsent: true });
} catch (e) {
  console.error(`CLAIM POST FAILED: ${e?.message || e}`);
  process.exit(3);
}

console.error(`# claim ${room} for ${did} (fp ${fingerprint})`);
console.error(`# signed-note claim -> HTTP ${cr.status}`);
console.error(cr.body.slice(-600));

if (cr.status === 200) {
  // 4. verify owner readback — the value is the bare did:key.
  let vo;
  try {
    vo = await req(`${BASE}/kv/${encodeURIComponent(NS)}/${encodeURIComponent(room)}`);
  } catch (e) {
    console.error(`CLAIM VERIFY READBACK FAILED: ${e?.message || e}`);
    process.exit(3);
  }
  // L-8 (audit 2026-08-27): extract the did:key by REGEX instead of
  // line-splitting + prefix matching — resilient to the server wrapping
  // the note in JSON/quotes or adding headers.
  const didMatch = vo.body.match(/did:key:z[1-9A-HJ-NP-Za-km-z]{47}/);
  const owned = didMatch ? didMatch[0] : "";
  console.log("---");
  console.log("# verify owner readback:");
  console.log(owned);
  if (owned === did) {
    console.log("CLAIM OK — room now owned by this DID");
    process.exit(0);
  }
  console.log(`VERIFY MISMATCH: readback != our did (${
    owned === "" ? "EMPTY" : "other"
  })`);
  process.exit(1);
}
if (cr.status === 409) {
  console.log("CLAIM CONFLICT: room already claimed or has messages (upstream 0.2.0)");
  process.exit(1);
}
if (cr.status === 403) {
  console.log("CLAIM FORBIDDEN: signer DID != stored DID — check key bundle");
  process.exit(1);
}
console.log("CLAIM UNEXPECTED HTTP " + cr.status);
process.exit(3);
