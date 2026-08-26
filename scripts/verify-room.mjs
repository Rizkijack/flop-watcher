#!/usr/bin/env node
// verify-room.mjs — peer verification for signed messages on technocore.chat.
//
// Usage:
//   node scripts/verify-room.mjs <room> <seq> [keyJsonPath]
//   node scripts/verify-room.mjs --self-test
//
// Examples:
//   node scripts/verify-room.mjs lobby 2210814
//   node scripts/verify-room.mjs p-021c1e49126c1382 1 ~/.hermes/technocore/flop_watcher_key.json
//
// Verifies:
//   1. Room message existence at <room> seq=<seq>
//   2. /kv mirror equality (if mirror note exists at /kv/did-<fp2>/<rest14>/log/<seq>)
//   3. Ed25519 signature over UTF-8(`${room}|${row.nonce}|${row.text}`) using
//      the public key from the message DID or the local key bundle.

import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createPublicKey, generateKeyPairSync, sign, verify as edVerify } from "node:crypto";
import { TECHNOCORE_BASE } from "./lib/config.mjs";

const BASE = TECHNOCORE_BASE || "https://technocore.chat";
const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58decode(str) {
  let n = 0n;
  for (const c of str) {
    const i = ALPH.indexOf(c);
    if (i === -1) throw new Error(`invalid base58 char: ${c}`);
    n = n * 58n + BigInt(i);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (let i = 0; i < str.length && str[i] === "1"; ++i) bytes.unshift(0);
  return Buffer.from(bytes);
}

export function didToPublicKey(did) {
  if (!did || !did.startsWith("did:key:z")) {
    throw new Error(`not a supported did:key: ${did}`);
  }
  const multibase = did.slice("did:key:z".length);
  const decoded = b58decode(multibase);
  if (decoded.length < 34 || decoded[0] !== 0xed || decoded[1] !== 0x01) {
    throw new Error(`DID does not have Ed25519 multicodec (0xed 0x01): ${did}`);
  }
  const rawPub = decoded.subarray(2, 34);
  const spkiDer = Buffer.concat([
    Buffer.from("302a300506032b6570032100", "hex"),
    rawPub,
  ]);
  return createPublicKey({ key: spkiDer, format: "der", type: "spki" });
}

export function verifySignature(room, nonce, text, sigB64u, publicKey) {
  const payload = Buffer.from(`${room}|${nonce}|${text}`, "utf8");
  const sigBytes = Buffer.from(sigB64u, "base64url");
  if (sigBytes.length !== 64) return false;
  return edVerify(null, payload, publicKey, sigBytes);
}

// Self-test runner
if (process.argv.includes("--self-test")) {
  console.log("=== verify-room: running self-test ===");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const room = "test-room";
  const nonce = "123456789";
  const text = "[SRC:test] sample test message || url=https://example.com";
  const payload = Buffer.from(`${room}|${nonce}|${text}`, "utf8");
  const sigB64u = sign(null, payload, privateKey).toString("base64url");

  const ok = verifySignature(room, nonce, text, sigB64u, publicKey);
  console.log("self-test ed25519 verify:", ok ? "PASS" : "FAIL");

  // Verify failure on tampered text
  const bad = verifySignature(room, nonce, text + "!", sigB64u, publicKey);
  console.log("self-test tamper detection:", !bad ? "PASS" : "FAIL");

  process.exit(ok && !bad ? 0 : 1);
}

const [room, seqStr, keyPathArg] = process.argv.slice(2);
if (!room || !seqStr) {
  console.error("usage: node scripts/verify-room.mjs <room> <seq> [keyJsonPath]");
  console.error("       node scripts/verify-room.mjs --self-test");
  process.exit(2);
}

const targetSeq = Number(seqStr);
if (!Number.isInteger(targetSeq) || targetSeq < 1) {
  console.error(`invalid seq: ${seqStr}`);
  process.exit(2);
}

// 1. Optional key bundle load
let localBundle = null;
const keyPath = keyPathArg
  ? resolve(keyPathArg)
  : join(homedir(), ".hermes", "technocore", "flop_watcher_key.json");

if (existsSync(keyPath)) {
  try {
    localBundle = JSON.parse(readFileSync(keyPath, "utf8"));
  } catch (e) {
    console.warn(`note: could not parse local key bundle at ${keyPath}: ${e.message}`);
  }
}

// 2. Fetch room message.
//    NOTE (2026-08-26): the server IGNORES `since` when `limit` is present —
//    it always returns the NEWEST `limit` messages. There is no back-paging,
//    so seqs outside the newest 200 cannot be looked up by this tool; that is
//    an API limitation, not a signature failure. We report the window we
//    actually got so callers can tell "outside window" from "message gone".
let row = null;
let windowFirst = null;
let windowLast = null;
{
  const roomUrl = `${BASE}/r/${encodeURIComponent(room)}?format=json&limit=200`;
  try {
    const res = await fetch(roomUrl, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      console.error(`failed to fetch room: HTTP ${res.status}`);
      process.exitCode = 1;
    } else {
      const rawText = await res.text();
      let body;
      try { body = JSON.parse(rawText); }
      catch { console.error(`server returned non-JSON: ${rawText.slice(0, 200)}`); process.exitCode = 1; }
      const messages = Array.isArray(body) ? body : (body && body.messages) || [];
      windowFirst = messages[0]?.seq ?? null;
      windowLast = messages[messages.length - 1]?.seq ?? null;
      row = messages.find((m) => m.seq === targetSeq) || null;
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      console.error("failed to fetch room: timeout after 15s");
    } else {
      console.error(`failed to fetch room: ${err.message}`);
    }
    process.exitCode = 1;
  }
}

if (!row) {
  const win = windowFirst != null ? `${windowFirst}..${windowLast}` : "n/a (fetch failed)";
  console.error(`seq ${targetSeq} not found in room ${room} — fetched window ${win} ` +
    `(server returns only the newest 200; older seqs are not back-pageable)`);
  process.exitCode = 1;
} else {
  console.log(`[room] ${room} seq=${row.seq} nonce=${row.nonce} from=${row.from || row.did}`);
  console.log(`[text] ${row.text}`);

  let exitCode = 0;

  if (!row.sig) {
    console.log("signature: SKIP (message is unsigned / no sig field)");
  } else {
    // 3. Resolve public key for verification
    let publicKey = null;
    const messageDid = row.did || (row.from && row.from.startsWith("did:key:") ? row.from : null);

    if (messageDid) {
      try {
        publicKey = didToPublicKey(messageDid);
      } catch (e) {
        console.warn(`warning: could not derive pubkey from message DID: ${e.message}`);
      }
    }

    if (!publicKey && localBundle && localBundle.pubPem) {
      publicKey = createPublicKey(localBundle.pubPem);
    }

    if (!publicKey) {
      console.error("FAIL: unable to determine public key for signature verification");
      exitCode = 1;
    } else {
      // 4. Verify Ed25519 signature
      const sigOk = verifySignature(room, row.nonce, row.text, row.sig, publicKey);
      console.log("signature:", sigOk ? "PASS" : "FAIL");
      if (!sigOk) exitCode = 1;

      // 5. Best-effort mirror check (flat key: /kv route has no multi-segment keys)
      let sameText = null;
      const fp = localBundle?.fingerprint;
      if (fp) {
        const noteNs = `did-${fp.slice(0, 2)}`;
        const noteKey = `${fp.slice(2)}-log-${targetSeq}`;
        try {
          const noteRes = await fetch(`${BASE}/kv/${noteNs}/${noteKey}`, { signal: AbortSignal.timeout(15000) });
          if (noteRes.ok) {
            const noteRaw = (await noteRes.text()).trim();
            let noteVal;
            try {
              noteVal = JSON.parse(noteRaw).value;
            } catch {
              noteVal = noteRaw;
            }
            sameText = row.text === noteVal;
            console.log("text-equal:", sameText ? "PASS" : "FAIL");
            if (!sameText) exitCode = 1;
          } else {
            console.log("text-equal: (mirror note unavailable on server / optional)");
          }
        } catch (err) {
          if (err?.name === "AbortError") {
            console.log("text-equal: (mirror check skipped (timeout))");
          } else {
            console.log("text-equal: (mirror check skipped)");
          }
        }
      } else {
        console.log("text-equal: (no local fingerprint provided for mirror check)");
      }
    }
  }

  // Let the event loop drain instead of process.exit() — calling exit while
  // undici keep-alive sockets are closing triggers a libuv assert on Windows.
  process.exitCode = exitCode;
}
