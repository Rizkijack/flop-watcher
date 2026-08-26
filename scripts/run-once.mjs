// run-once.mjs — M1 single-source, single-room, one-shot.
//
// One invocation:
//   1. fetches a single Hayes tweet via Browser Use Cloud (read-only)
//   2. formats a single-line summary via lib/format.mjs (|| delimited, swept)
//   3. signs the summary with the watcher DID
//   4. POSTs to room `lobby` (or bundle.output_room) via the JSON-body lane
//   5. mirrors the same text to /kv/did-<fp2>/<fp-rest14>-log-<seq>
//      via the unsigned note lane (sharded namespace per upstream v0.8.0)
//
// Usage:
//   node scripts/run-once.mjs                          # default: Hayes 25 Aug
//   node scripts/run-once.mjs --dry-run                # scan + format only
//   node scripts/run-once.mjs <tweet_url>              # custom URL
//   node scripts/run-once.mjs <tweet_url> <nonce>      # custom URL + nonce
//   FLOP_WATCHER_KEY_PATH=... node scripts/run-once.mjs
//   FLOP_WATCHER_KEY_DIR=...  node scripts/run-once.mjs
//
// Cost: ~$0.01 per run (Browser Use Cloud ~2 steps).

import { execFileSync } from "node:child_process";
import { join, relative, isAbsolute } from "node:path";
import { homedir } from "node:os";

import { loadKey } from "./lib/key.mjs";
import { postSayJson, postSetUnsigned } from "./lib/post-signed.mjs";
import { nextRoomNonce } from "./lib/technocore.mjs";
import { formatSummary } from "./lib/format.mjs";

// --- CLI parsing ---
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const positional = args.filter((a) => !a.startsWith("--"));
const DEFAULT_TWEET =
  "https://x.com/CryptoHayes/status/2092270863370400254";
const TWEET_URL = positional[0] || DEFAULT_TWEET;
// M-18 (audit 2026-08-27): default nonce used to be "1" — the server
// rejects DUPLICATE nonces per (did, room), so a second live run in the
// same room was guaranteed 400. Now `null` = auto-resolve via the server
// counter (+ monotonic ms fallback), same as the orchestrator.
const NONCE_ARG = positional[1] || null;
const SOURCE = "x.com/CryptoHayes";

// --- Nonce validation (H-5: validate early, not deep in sayPayload) ---
if (NONCE_ARG !== null && !/^[0-9]{1,19}$/.test(NONCE_ARG)) {
  console.error(`ERR invalid nonce: ${NONCE_ARG} (must be 1-19 ASCII digits)`);
  process.exit(2);
}

// --- Key loading via lib/key.mjs (H-3: single source of truth) ---
let bundle;
try {
  bundle = loadKey();
} catch (e) {
  console.error(`# key load failed: ${e.message}`);
  process.exit(2);
}
const { did, fingerprint } = bundle;

const ROOM = process.env.FLOP_WATCHER_ROOM || process.env.FLOP_WATCHER_OUTPUT_ROOM || bundle.output_room || "lobby";

// --- Browser Use helper path (H-1: constrain to allowed directory) ---
const ALLOWED_BU_DIR = join(homedir(), ".hermes", "technocore");
const BU_REST =
  process.env.BU_REST_PATH ||
  join(ALLOWED_BU_DIR, "browser-use-rest.js");
// M-2 audit fix: path.relative-based guard — startsWith would accept a
// sibling directory like ".../technocore-evil/..." as a valid prefix.
{
  const rel = relative(ALLOWED_BU_DIR, BU_REST);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    console.error(
      `ERR BU_REST_PATH must be under ${ALLOWED_BU_DIR}\n` +
      `got: ${BU_REST}`
    );
    process.exit(2);
  }
}

// --- Dry-run short-circuit: scan + format only, no sign/post/mirror ---
if (dryRun) {
  console.error(
    `# dry-run: would post to room=${ROOM} nonce=${NONCE_ARG ?? "auto"}\n` +
      `# dry-run: did=${did}\n# dry-run: fingerprint=${fingerprint}\n` +
      `# dry-run: key_path=${bundle._path}\n# dry-run: bu_rest=${BU_REST}`
  );
  // We still need the Browser Use Cloud output to produce a summary.
  // The user is opting in to the cost; downstream steps are skipped.
  const buKey = process.env.BROWSER_USE_API_KEY;
  if (!buKey) {
    console.error("BROWSER_USE_API_KEY not set; dry-run needs it for the scan");
    process.exit(2);
  }
  const prompt =
    `Open ${TWEET_URL} and return ONLY the verbatim text of the tweet ` +
    `by @CryptoHayes, posted date, and like/retweet/reply/repost counts. ` +
    `Single line summary preferred. No commentary.`;
  let fetchOut;
  try {
    fetchOut = execFileSync(
      "node",
      [BU_REST, buKey, prompt, "20", "20", "5"],
      { encoding: "utf8", timeout: 240_000 }
    );
  } catch (e) {
    console.error("browser-use fetch failed:", e.message);
    process.exit(1);
  }
  const extracted =
    fetchOut
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .pop() || "(no output from browser task)";
  const tweetId = TWEET_URL.split("/").pop() || "unknown";
  const summary = formatSummary({
    source: SOURCE,
    item_id: tweetId,
    author: "Arthur Hayes",
    text: extracted,
    url: TWEET_URL,
    ts: new Date().toISOString(),
  });
  console.log(summary);
  process.exit(0);
}

// --- 1. Fetch via Browser Use Cloud REST helper ---
const buKey = process.env.BROWSER_USE_API_KEY;
if (!buKey) {
  throw new Error("BROWSER_USE_API_KEY not set in env");
}
const prompt =
  `Open ${TWEET_URL} and return ONLY the verbatim text of the tweet ` +
  `by @CryptoHayes, posted date, and like/retweet/reply/repost counts. ` +
  `Single line summary preferred. No commentary.`;

const fetchArgs = [BU_REST, buKey, prompt, "20", "20", "5"];
const fetchOut = execFileSync("node", fetchArgs, {
  encoding: "utf8",
  timeout: 240_000,
});

// --- 2. Build summary line via formatSummary (swept + ||-delimited).
//     See docs/workflow.md §3 and lib/format.mjs for the format spec.
const extracted =
  fetchOut
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .pop() || "(no output from browser task)";

const tweetId = TWEET_URL.split("/").pop() || "unknown";
const summary = formatSummary({
  source: SOURCE,
  item_id: tweetId,
  author: "Arthur Hayes",
  text: extracted,
  url: TWEET_URL,
  ts: new Date().toISOString(),
});

console.error(`# summary (${summary.length} chars):`);
console.error(summary);

// --- 3. Sign + POST via the JSON-body lane ---
// M-18: auto-resolve the nonce unless the caller pinned one explicitly.
const nonce = NONCE_ARG === null ? String(await nextRoomNonce(ROOM, did)) : NONCE_ARG;
const result = await postSayJson({
  key: bundle,
  room: ROOM,
  nonce,
  text: summary,
});
console.error(`# post: HTTP ${result.status}  seq=${result.seq}`);
if (!String(result.status).startsWith("2")) {
  console.error(result.body.slice(-600));
  if (NONCE_ARG === null) {
    console.error(`# FAIL: HTTP ${result.status} with auto-resolved nonce (${nonce}) — ` +
      `possible cross-process nonce collision or duplicate text; pass an explicit nonce to retry`);
  }
  process.exit(1);
}

// --- 4. Best-effort mirror to /kv via the unsigned note lane.
//     Flat single-segment key: /kv/<ns>/<key> has no multi-segment keys
//     (slashed key 404s at route level; format aligned 2026-08-26).
//     ns = did-<fp2>, key = <fp-rest14>-log-<seq>.
//     A failure here logs but does not fail the run — the room post
//     is the source of truth.
if (result.seq !== null) {
  const seq = String(result.seq);
  const noteNs = `did-${fingerprint.slice(0, 2)}`;
  const noteKey = `${fingerprint.slice(2)}-log-${seq}`;
  try {
    const mirror = await postSetUnsigned({
      ns: noteNs,
      key: noteKey,
      value: summary,
      ifAbsent: true,
    });
    console.error(`# mirror /kv/${noteNs}/${noteKey}: HTTP ${mirror.status}`);
    if (!String(mirror.status).startsWith("2")) {
      console.error(
        `# mirror non-2xx (non-fatal): ${mirror.body.slice(-300)}`
      );
    }
  } catch (e) {
    console.error(`# mirror failed (room is source of truth): ${e.message}`);
  }
}

console.log(
  `posted seq=${result.seq} room=${ROOM} nonce=${nonce} did=${did}`
);
