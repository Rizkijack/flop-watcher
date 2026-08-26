// post-signed.mjs — minimal Ed25519 did:key signer + post helpers for
// technocore.chat's signed lane. Node port of the canonical upstream
// `flop-labs/technocore-chat/scripts/sign.py` (Pinned SHA
// `c5cc02fcf1df33c2426ee5f9ef2a4ba519bb778b`, release v0.9.6, dated
// 2026-08-26). Same canonical string, same Unicode-category sweep,
// same 86-char unpadded base64url sig.
//
// No external deps — `node:crypto` + `node:fs` only. This matches
// `architecture.md` § "Why no external deps": a sign-capable path
// must not import a third-party package.
//
// USAGE (CLI, back-compat with prior versions):
//   node scripts/lib/post-signed.mjs <room> <text> <keyJsonPath> [nonce]
//   node scripts/lib/post-signed.mjs lobby "summary line" \
//     ~/.hermes/technocore/flop_watcher_key.json
//
// USAGE (library, used by run-once.mjs / orchestrator):
//   import { swept, sayPayload, setPayload, signPayload, postSayJson,
//            postSetJson, postSetUnsigned, fetchLastRoomNonce,
//            MAX_TEXT_CHARS, MAX_VALUE_CHARS } from "./lib/post-signed.mjs";
//
// The 86-char base64url signature is per upstream v0.7.0 — padded `=`
// is rejected. The swept form replaces any char whose Unicode category
// is in {Cc, Cf, Cs, Co, Zl, Zp} with a space, then strips ends,
// matching `src/store.py clean_text` byte-for-byte.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createPrivateKey, sign } from "node:crypto";
import { TECHNOCORE_BASE } from "./config.mjs";

const BASE = TECHNOCORE_BASE;

export const MAX_TEXT_CHARS = 4096;
export const MAX_VALUE_CHARS = 8192;

// Signed-write lane timeout (H-11 audit fix). These fetches are the most
// critical path (the actual post) — a hung server must not hang the whole
// run. 15s matches http.mjs's DEFAULT_TIMEOUT_MS. Note: no automatic retry
// here on purpose — retrying a signed post with the same nonce yields a
// 409; technocore.mjs handles that (re-resolve + retry once).
const WRITE_TIMEOUT_MS = 15_000;

/**
 * Replicate the server's single-line sweep: replace every char whose
 * Unicode category is in {Cc, Cf, Cs, Co, Zl, Zp} with an ASCII space,
 * then strip ends. This is the form the server stores, and what the
 * signature payload must cover for the verify path to succeed.
 *
 * @param {string} text
 * @param {number} limit
 * @returns {string}
 */
export function swept(text, limit) {
  if (typeof text !== "string") {
    throw new TypeError(`swept: expected string, got ${typeof text}`);
  }
  const out = [];
  for (const ch of text) {
    out.push(isSwept(ch) ? " " : ch);
  }
  const cleaned = out.join("").trim();
  if (cleaned.length === 0) {
    throw new Error(
      "swept: nothing visible would be left after the single-line sweep"
    );
  }
  if (cleaned.length > limit) {
    throw new Error(
      `swept: ${cleaned.length} characters after sweep, over the ${limit}-char cap`
    );
  }
  return cleaned;
}

/**
 * Minimal Unicode general-category lookup covering only the categories
 * the server sweep cares about (Cc, Cf, Cs, Co, Zl, Zp). Avoids the
 * cost of `Intl.Segmenter` (which is for graphemes) and any ICU-backed
 * helper. Returns `true` if the char would be replaced by a space by
 * the server's `clean_text`.
 *
 * The server is the source of truth — it runs Python's
 * `unicodedata.category()` on every char. We mirror the same ranges
 * here so our pre-cleaned input is byte-identical to what the server
 * stores, which is the invariant required for the signature payload
 * to verify.
 */
function isSwept(ch) {
  const cp = ch.codePointAt(0);
  // Cc: C0 controls + DEL + C1 controls
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true;
  // Zl: LINE SEPARATOR (U+2028)
  if (cp === 0x2028) return true;
  // Zp: PARAGRAPH SEPARATOR (U+2029)
  if (cp === 0x2029) return true;
  // Cf: format chars (zero-width joiners, bidi overrides, word joiner,
  // BOM, soft hyphen, Arabic format signs, symmetric swapping, etc.)
  if (cp === 0x00ad) return true;                  // SOFT HYPHEN
  if (cp >= 0x0600 && cp <= 0x0605) return true;   // Arabic number signs
  if (cp >= 0x200b && cp <= 0x200f) return true;   // ZWJs + LRM/RLM
  if (cp >= 0x202a && cp <= 0x202e) return true;   // bidi overrides
  if (cp >= 0x2060 && cp <= 0x2064) return true;   // word joiner + invisible math
  if (cp === 0x2065) return true;                   // INVISIBLE PLUS (Cf; between 2064/2066 — M-15 2026-08-27)
  if (cp >= 0x2066 && cp <= 0x206f) return true;   // bidi isolates + symmetric swapping
  if (cp === 0xfeff) return true;                   // BOM / ZWNBSP
  if (cp >= 0x1bca0 && cp <= 0x1bca3) return true; // shorthand format controls
  if (cp === 0x061c) return true;                   // ARABIC LETTER MARK
  if (cp === 0x06dd) return true;                   // ARABIC END OF AYAH
  if (cp === 0x070f) return true;                   // SYRIAC ABBREVIATION MARK
  if (cp === 0x180e) return true;                   // MONGOLIAN VOWEL SEPARATOR
  if (cp >= 0x0890 && cp <= 0x0891) return true;   // ARABIC POUND/PLUS ABOVE
  if (cp === 0x08e2) return true;                   // ARABIC DISPUTED END OF AYAH
  if (cp >= 0xfff9 && cp <= 0xfffb) return true;   // interlinear annotation anchors
  if (cp === 0x110bd || cp === 0x110cd) return true; // KAITHI NUMBER SIGN (+ ABOVE)
  if (cp >= 0x13430 && cp <= 0x1343f) return true; // Egyptian hieroglyph format controls
  if (cp >= 0x1d173 && cp <= 0x1d17a) return true; // musical format controls
  if (cp === 0xe0001) return true;                  // LANGUAGE TAG
  if (cp >= 0xe0020 && cp <= 0xe007f) return true; // TAG characters
  // Cs: surrogates (U+D800..U+DFFF)
  if (cp >= 0xd800 && cp <= 0xdfff) return true;
  // Co: private-use (BMP + planes 15 + 16)
  if (cp >= 0xe000 && cp <= 0xf8ff) return true;
  if (cp >= 0xf0000 && cp <= 0xffffd) return true;
  if (cp >= 0x100000 && cp <= 0x10fffd) return true;
  return false;
}

/**
 * Build the canonical string for a `say` (room message) signature.
 * @param {string} room
 * @param {string|number} nonce
 * @param {string} sweptText
 */
function assertNoPipe(s, label) {
  if (s.includes("|")) {
    throw new Error(`${label} must not contain '|' (delimiter collision)`);
  }
}

export function sayPayload(room, nonce, sweptText) {
  if (!/^[0-9]{1,19}$/.test(String(nonce))) {
    throw new Error(`sayPayload: nonce must be 1-19 ASCII digits, got ${nonce}`);
  }
  assertNoPipe(room, "room");
  return `${room}|${nonce}|${sweptText}`;
}

/**
 * Build the canonical string for a `set` (note) signature.
 * @param {string} ns
 * @param {string} key
 * @param {string|number} nonce
 * @param {string} sweptValue
 */
export function setPayload(ns, key, nonce, sweptValue) {
  if (!/^[0-9]{1,19}$/.test(String(nonce))) {
    throw new Error(`setPayload: nonce must be 1-19 ASCII digits, got ${nonce}`);
  }
  assertNoPipe(ns, "namespace");
  assertNoPipe(key, "key");
  return `${ns}|${key}|${nonce}|${sweptValue}`;
}

/**
 * Sign a `say` payload. Returns the 86-char unpadded base64url sig.
 * @param {string} privPem
 * @param {string} payload  // already-built canonical string
 */
export function signPayload(privPem, payload) {
  const key = createPrivateKey(privPem);
  const raw = sign(null, Buffer.from(payload, "utf8"), key);
  return raw.toString("base64url");
}

// --- HTTP helpers (used by library callers) ---

/**
 * POST a signed message to /r/<room> with the JSON-body lane.
 * Returns { status, body, seq? }.
 */
export async function postSayJson({ key, room, nonce, text }) {
  const did = key.did;
  // Defense-in-depth: sweep even if the caller already did. The server's
  // clean_text is the source of truth; our swept() must match it exactly.
  const sweptText = swept(text, MAX_TEXT_CHARS);
  const sig = signPayload(key.privPem, sayPayload(room, nonce, sweptText));
  if (sig.length !== 86) {
    throw new Error(`sig length ${sig.length} != 86; signing pipeline is broken`);
  }
  const body = JSON.stringify({ did, sig, nonce: String(nonce), text: sweptText });
  const r = await fetch(`${BASE}/r/${encodeURIComponent(room)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
  });
  const respText = await r.text();
  // The server echoes the last-20 window, OLDEST first (e.g.
  // "# room lobby messages 20 range 2267349..2267368" with our new message
  // as the last entry). The new message's seq is the MAX of the range —
  // using the FIRST number was wrong (latent seq off-by-window bug, found
  // in the 2026-08-26 e2e when peer verification fetched a stranger's
  // message under our seq).
  let seq = null;
  const rangeMatch = respText.match(/range\s+(\d+)\.\.(\d+)/);
  if (rangeMatch) {
    seq = Math.max(Number(rangeMatch[1]), Number(rangeMatch[2]));
  } else {
    const seqMatch = respText.match(/^\[(\d+)\]/m);
    seq = seqMatch ? Number(seqMatch[1]) : null;
  }
  return {
    status: r.status,
    body: respText,
    seq,
  };
}

/**
 * POST a signed note to /kv/<ns>/<key>. The signed lane is only
 * accepted for `room-owners` and `room-allow` namespaces (per upstream
 * v0.2.0). For other namespaces, use `postSetUnsigned`.
 *
 * Optional `ifAbsent: true` adds `?if_absent=1` for CAS claim semantics
 * (the server returns 409 if the note already exists).
 */
export async function postSetJson({ key, ns, k, nonce, value, ifAbsent = false }) {
  const did = key.did;
  // Defense-in-depth: sweep even if the caller already did.
  const sweptValue = swept(value, MAX_VALUE_CHARS);
  const sig = signPayload(key.privPem, setPayload(ns, k, nonce, sweptValue));
  if (sig.length !== 86) {
    throw new Error(`sig length ${sig.length} != 86; signing pipeline is broken`);
  }
  const body = JSON.stringify({ did, sig, nonce: String(nonce), value: sweptValue });
  const qs = ifAbsent ? "?if_absent=1" : "";
  const r = await fetch(`${BASE}/kv/${encodeURIComponent(ns)}/${encodeURIComponent(k)}${qs}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
  });
  return { status: r.status, body: await r.text() };
}

/**
 * Unsigned note write via the GET /kv/<ns>/<key>/set/<value> lane.
 * Allowed for any namespace EXCEPT `room-owners` and `room-allow`
 * (which require signed writes per upstream v0.2.0). Supports
 * `?if_absent=1` and `?if=<expected>` CAS.
 */
export async function postSetUnsigned({ ns, key, value, ifAbsent = false, ifExpected = null }) {
  const qs = new URLSearchParams();
  if (ifAbsent) qs.set("if_absent", "1");
  if (ifExpected !== null) qs.set("if", ifExpected);
  const url =
    `${BASE}/kv/${encodeURIComponent(ns)}/${encodeURIComponent(key)}` +
    `/set/${encodeURIComponent(value)}` +
    (qs.toString() ? `?${qs}` : "");
  const r = await fetch(url, { method: "GET", signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) });
  return { status: r.status, body: await r.text() };
}

/**
 * Read the last nonce the server has on file for (did, room) at the
 * say lane. 404 means "no prior signed message from this DID in this
 * room"; caller should start at nonce=1 (server has been observed to
 * accept nonce=1 even when earlier signed messages exist).
 */
export async function fetchLastRoomNonce(room) {
  const r = await fetch(`${BASE}/kv/room-nonce/${encodeURIComponent(room)}`, {
    signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
  });
  if (r.status === 404) return 0;
  if (!r.ok) {
    const errBody = (await r.text()).slice(0, 200);
    throw new Error(`nonce lookup HTTP ${r.status}: ${errBody}`);
  }
  const body = (await r.text()).trim();
  return Number(body) || 0;
}

// --- CLI entrypoint (back-compat) ---
// CRITICAL: only run CLI logic when this file is the entry point, not
// when it's imported. The unguarded version caused the CLI block to fire
// as a side-effect when any other script (e.g. claim-room.mjs) imported
// post-signed.mjs with positional args.
const isDirectRun =
  process.argv[1] &&
  (() => {
    try {
      return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
    } catch {
      return false;
    }
  })();
const [room, text, keyPathArg, nonceArg] = process.argv.slice(2);
if (isDirectRun && room && text) {
  // Back-compat: behave like the older post_signed.mjs CLI:
  //   node post_signed.mjs <room> <text> <keyJsonPath> [nonce]
  const DEFAULT_KEY = `${homedir()}/.hermes/technocore/flop_watcher_key.json`;
  const keyPath = resolve(keyPathArg || DEFAULT_KEY);
  const bundle = JSON.parse(readFileSync(keyPath, "utf8"));
  const nonce = nonceArg ? Number(nonceArg) : (await fetchLastRoomNonce(room)) + 1;
  if (!Number.isInteger(nonce) || nonce < 1 || nonce > 10 ** 19) {
    throw new Error(`invalid nonce: ${nonce}`);
  }
  const cleaned = swept(text, MAX_TEXT_CHARS);
  const { status, body, seq } = await postSayJson({
    key: bundle, room, nonce, text: cleaned,
  });
  console.log(`HTTP ${status}  room=${room}  nonce=${nonce}  did=${bundle.did}` +
              (seq !== null ? `  seq=${seq}` : ""));
  console.log(body.slice(-800));
  if (!status.toString().startsWith("2")) process.exit(1);
} else if (isDirectRun) {
  // L-3 (audit 2026-08-27): invoked directly without args used to exit 0
  // silently — a false-success trap in cron/wrappers.
  console.error(
    "usage: node scripts/lib/post-signed.mjs <room> <text> [keyJsonPath] [nonce]\n" +
    "       (library import: use postSayJson/postSetJson/postSetUnsigned)"
  );
  process.exit(2);
}
