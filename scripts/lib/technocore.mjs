// technocore.mjs — signed-write wrapper for Technocore rooms.
//
// Wraps lib/post_signed.mjs's postSayJson (and the related room-nonce helper)
// into a higher-level postSigned() that:
//   1. Resolves the next nonce for the (did, room) pair (or accepts override).
//   2. Signs + POSTs the text via the JSON-body lane.
//   3. Returns a PostResult that the orchestrator can record in the cache.
//
// Out of scope for M2 (M4):
//   - /kv mirror (separate step; see run-once.mjs § 4 for reference).
//   - Cross-room discovery.
//   - Signature verification (lib/verify.mjs, M4).

import { postSayJson, fetchLastRoomNonce } from "./post_signed.mjs";

const NONCE_OVERRIDE_KEYS = new Set(["", "0"]); // treat empty / "0" as "auto"

/**
 * Resolve the next nonce for a (did, room) pair.
 *
 * Per docs/technocore-integration.md § /kv/room-nonce/<room>:
 *   - 200 + decimal body: prior nonce (we send prior+1)
 *   - 404: no prior signed message → start at 1
 *
 * @param {string} room
 * @param {string} did    Unused on the server side today, but kept in the
 *                        signature for forward-compat (per-did counters).
 * @returns {Promise<number>}
 */
export async function nextRoomNonce(room, did) {
  const last = await fetchLastRoomNonce(room);
  if (last === null) return 1;
  return Number(last) + 1;
}

/**
 * @typedef {import("./scan-ctx.mjs").PostResult} PostResult
 */

/**
 * Sign + POST a text payload to a Technocore room.
 *
 * @param {object} args
 * @param {object} args.key       Watcher DID bundle (from lib/key.mjs).
 * @param {string} args.room      Output room name.
 * @param {string} args.text      Single-line, ≤4096 char summary.
 * @param {string|number} [args.nonce]  Override nonce; default = next room nonce.
 * @returns {Promise<PostResult>}
 */
export async function postSigned({ key, room, text, nonce }) {
  if (!key || !key.did) {
    return { seq: null, status: 0, body: "missing key bundle", ok: false, error: "no key" };
  }
  if (!room) {
    return { seq: null, status: 0, body: "missing room", ok: false, error: "no room" };
  }
  let n = nonce;
  if (n == null || NONCE_OVERRIDE_KEYS.has(String(n))) {
    try {
      n = await nextRoomNonce(room, key.did);
    } catch (e) {
      return {
        seq: null,
        status: 0,
        body: `nonce lookup failed: ${e.message}`,
        ok: false,
        error: e.message,
      };
    }
  }
  try {
    const res = await postSayJson({ key, room, nonce: String(n), text });
    const ok = String(res.status).startsWith("2");
    return {
      seq: res.seq ?? null,
      status: res.status,
      body: res.body ?? "",
      ok,
      error: ok ? undefined : `HTTP ${res.status}`,
    };
  } catch (e) {
    return {
      seq: null,
      status: 0,
      body: String(e?.message || e),
      ok: false,
      error: e.message,
    };
  }
}
