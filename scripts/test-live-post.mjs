#!/usr/bin/env node
// test-live-post.mjs — M1 signing chain verification.
// Posts a static test message to lobby (writable; the private target
// p-021c1e49126c1382 is blocked by the server room cap) to prove the
// signing chain works end-to-end (key → sweep → sign → POST → seq).
// Does NOT use Browser Use Cloud. Does NOT use the cache.
// Exit: 0 = signing chain OK, 1 = failure.

import { loadKey } from "./lib/key.mjs";
import { postSayJson, postSetUnsigned } from "./lib/post-signed.mjs";
import { nextRoomNonce } from "./lib/technocore.mjs";
import { formatSummary } from "./lib/format.mjs";

const key = loadKey();
const room = process.env.FLOP_WATCHER_ROOM || process.env.FLOP_WATCHER_OUTPUT_ROOM || key.output_room || "lobby";
// M-18 (audit 2026-08-27): default nonce "1" guaranteed a 400 on the
// second live run in the same room (server rejects duplicate nonces).
// null = auto-resolve (server counter + monotonic ms fallback).
const nonceArg = process.argv[2] || null;
const nonce = nonceArg === null ? String(await nextRoomNonce(room, key.did)) : nonceArg;

// Static test item — no Browser Use needed.
const item = {
  source: "test",
  item_id: `test-${Date.now()}`,
  author: "flop-watcher",
  text: "M1 signing chain verification — this is a test post from the flop-watcher agent. If you can read this, the Ed25519 signing chain works.",
  url: "https://github.com/Rizkijack/flop-watcher",
  ts: new Date().toISOString(),
};

const summary = formatSummary(item);

console.error(`# test-live-post: room=${room} nonce=${nonce}`);
console.error(`# did=${key.did}`);
console.error(`# summary (${summary.length} chars):`);
console.error(summary);

// 1. Sign + POST
const result = await postSayJson({ key, room, nonce, text: summary });

console.error(`# post: HTTP ${result.status} seq=${result.seq}`);
if (!String(result.status).startsWith("2")) {
  console.error(result.body.slice(-600));
  console.error(
    nonceArg === null
      ? `# FAIL: post rejected (HTTP ${result.status}) with auto-resolved nonce — ` +
        `signing chain is only 'broken' if verify-did.mjs fails; otherwise check ` +
        `nonce/room (retry with an explicit nonce argument)`
      : `# FAIL: post rejected (HTTP ${result.status}) — check nonce/room/body above`
  );
  process.exit(1);
}

console.error(`# PASS: signing chain OK — seq=${result.seq}`);

// 2. Best-effort mirror
const fp = key.fingerprint;
const noteNs = `did-${fp.slice(0, 2)}`;
const noteKey = `${fp.slice(2)}-log-${result.seq}`;
try {
  const mirror = await postSetUnsigned({
    ns: noteNs,
    key: noteKey,
    value: summary,
    ifAbsent: true,
  });
  console.error(`# mirror /kv/${noteNs}/${noteKey}: HTTP ${mirror.status}`);
} catch (e) {
  console.error(`# mirror failed (non-fatal): ${e.message}`);
}

console.log(`posted seq=${result.seq} room=${room} nonce=${nonce} did=${key.did}`);
