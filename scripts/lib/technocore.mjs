// technocore.mjs — signed-write wrapper for Technocore rooms.
//
// Wraps lib/post-signed.mjs's postSayJson (and the related room-nonce helper)
// into a higher-level postSigned() that:
//   1. Resolves the next nonce for the (did, room) pair (or accepts override).
//   2. Signs + POSTs the text via the JSON-body lane.
//   3. Returns a PostResult that the orchestrator can record in the cache.
//
// Out of scope for M2 (M4):
//   - /kv mirror (separate step; see run-once.mjs § 4 for reference).
//   - Cross-room discovery.
//   - Signature verification (lib/verify.mjs, M4).

import { mkdirSync, rmSync, renameSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { postSayJson, fetchLastRoomNonce } from "./post-signed.mjs";

const NONCE_OVERRIDE_KEYS = new Set(["", "0"]); // treat empty / "0" as "auto"

// --- Host-local per-room nonce lock (H-3: close the fetch-then-increment
// race). All harnesses share ONE DID; two concurrent writers resolving
// /kv/room-nonce/<room> get the same value and the second post is rejected
// with 409. mkdirSync is atomic on POSIX and Windows NTFS, so a lock
// directory is a reliable same-host mutex. Cross-host coordination stays
// the operator's 3-harness rule (all active harnesses run on this host).
const LOCK_DIR = join(import.meta.dirname, "..", "..", ".scan-cache", "locks");
const LOCK_POLL_MS = 150;
// L-1 tuning (audit 2026-08-27): stale must exceed the LONGEST legitimate
// hold — worst case = resolve (15s) + post (15s) + retry resolve (15s) +
// retry post (15s) ≈ 60s — so 90s with margin. The WAIT must exceed stale
// so a waiter can actually steal within its own window after a writer
// crash (previously wait 5s << stale 120s: every run failed ~2 min).
const LOCK_STALE_MS = 90_000;
const LOCK_MAX_WAIT_MS = 100_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Acquire the per-room write lock (mkdir-based, atomic). Stale locks older
 * than LOCK_STALE_MS are stolen (a crashed writer leaves a token file that
 * never gets cleaned up otherwise). Returns { lockPath, token }.
 */
export async function acquireRoomLock(room) {
  const hash = createHash("sha256").update(String(room)).digest("hex").slice(0, 16);
  const lockPath = join(LOCK_DIR, `nonce-${hash}.lock`);
  mkdirSync(LOCK_DIR, { recursive: true });
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const deadline = Date.now() + LOCK_MAX_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lockPath);
      writeFileSync(join(lockPath, "owner"), token, "utf8");
      return { lockPath, token };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        const age = Date.now() - statSync(lockPath).mtimeMs;
        if (age > LOCK_STALE_MS) {
          // Atomic steal (review finding 2): renameSync succeeds for exactly
          // ONE waiter even when several race on the same stale lock; the
          // losers get ENOENT here and keep polling. rmSync-then-mkdir would
          // let a delayed rmSync delete a FRESH lock another waiter just made.
          const stolen = `${lockPath}.stale-${process.pid}-${Date.now()}`;
          renameSync(lockPath, stolen);
          rmSync(stolen, { recursive: true, force: true });
          continue; // stolen; retry the mkdir
        }
      } catch {
        // Lock vanished between stat and now (or another waiter won the
        // rename) — retry the mkdir / keep polling.
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `nonce lock busy for room=${room} (waited ${LOCK_MAX_WAIT_MS}ms); ` +
            `another writer holds ${lockPath}`
        );
      }
      await sleep(LOCK_POLL_MS);
    }
  }
}

/** Release the lock only if we still own it (token match). */
export function releaseRoomLock(l) {
  try {
    const owner = readFileSync(join(l.lockPath, "owner"), "utf8");
    if (owner === l.token) rmSync(l.lockPath, { recursive: true, force: true });
  } catch {
    // Already gone (stolen after timeout, or rm raced) — nothing to do.
  }
}

// Monotonic in-process guard so rapid successive posts never reuse a nonce,
// even when the /kv room-nonce note is missing (see nextRoomNonce).
let lastNonceIssued = 0;

/**
 * Resolve the next nonce for a (did, room) pair.
 *
 * Per docs/technocore-integration.md § /kv/room-nonce/<room>:
 *   - 200 + decimal body: prior nonce (we send prior+1)
 *   - 404 (note missing / idle-reclaimed, e.g. /r/lobby): the server does
 *     NOT require nonce=1 here — it rejects DUPLICATE nonces (observed
 *     2026-08-26: 40 rapid posts with nonce=1 → 1×200 then 39×400) and
 *     accepts arbitrary higher values (other agents use ms timestamps,
 *     e.g. nonce=1787761349571; manual repro with nonce=5 → 200). So we
 *     fall back to a monotonic millisecond timestamp.
 *
 * @param {string} room
 * @param {string} did    Unused on the server side today, but kept in the
 *                        signature for forward-compat (per-did counters).
 * @returns {Promise<number>}
 */
export async function nextRoomNonce(room, did) {
  let next;
  const last = await fetchLastRoomNonce(room);
  if (last === null || Number(last) <= 0) {
    next = Date.now();
  } else {
    next = Number(last) + 1;
  }
  // Never go backwards within this process (multi-item runs post rapidly).
  if (next <= lastNonceIssued) next = lastNonceIssued + 1;
  lastNonceIssued = next;
  return next;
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
export async function postSigned({ key, room, text, nonce, lock }) {
  if (!key || !key.did) {
    return { seq: null, status: 0, body: "missing key bundle", ok: false, error: "no key" };
  }
  if (!room) {
    return { seq: null, status: 0, body: "missing room", ok: false, error: "no room" };
  }
  // M-13 (audit 2026-08-27): the orchestrator may pass in a lock it already
  // holds for the WHOLE run (closes the hasPosted→post→markPosted TOCTOU:
  // two overlapping instances can no longer both post the same item).
  // When a lock is supplied we are reentrant and must not re-acquire.
  let acquired = null;
  if (lock) {
    acquired = lock;
  } else {
    try {
      acquired = await acquireRoomLock(room);
    } catch (e) {
      return {
        seq: null,
        status: 0,
        body: `nonce lock failed: ${e.message}`,
        ok: false,
        error: e.message,
      };
    }
  }
  try {
    return await postSignedLocked({ key, room, text, nonce });
  } finally {
    if (!lock) releaseRoomLock(acquired);
  }
}

/**
 * Resolve+post while already holding the room lock. On a 409 (nonce
 * collision — another writer got in between resolve and post, e.g. from
 * another host) AND on 400 whose body mentions the nonce (M-19: a
 * cross-process ms-timestamp collision surfaces as 400, not 409), and
 * only for auto-resolved nonces, re-resolve once and retry. Explicit
 * nonce overrides are never retried (the caller asked for an exact value).
 */
async function postSignedLocked({ key, room, text, nonce }) {
  const autoNonce = nonce == null || NONCE_OVERRIDE_KEYS.has(String(nonce));
  for (let attempt = 1; ; attempt++) {
    let n = nonce;
    if (autoNonce) {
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
    let res;
    try {
      res = await postSayJson({ key, room, nonce: String(n), text });
    } catch (e) {
      return {
        seq: null,
        status: 0,
        body: String(e?.message || e),
        ok: false,
        error: e.message,
      };
    }
    const ok = String(res.status).startsWith("2");
    const nonceCollision =
      res.status === 409 ||
      (res.status === 400 && /nonce/i.test(String(res.body ?? "")));
    if (!ok && nonceCollision && autoNonce && attempt < 2) {
      continue; // nonce clashed (cross-host/process writer); re-resolve once
    }
    return {
      seq: res.seq ?? null,
      status: res.status,
      body: res.body ?? "",
      ok,
      error: ok ? undefined : `HTTP ${res.status}`,
    };
  }
}
