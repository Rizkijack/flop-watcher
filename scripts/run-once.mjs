// run-once.mjs — M1 single-source, single-room, one-shot.
//
// One invocation:
//   1. fetches a single Hayes tweet via Browser Use Cloud (read-only)
//   2. formats a single-line summary (U+001F-delimited, swept)
//   3. signs the summary with the watcher DID
//   4. POSTs to room `d-flop-watch` via the JSON-body lane
//   5. mirrors the same text to /kv/did-<fp2>/<fp-rest14>/log/<seq>
//      via the unsigned note lane (sharded namespace per upstream v0.8.0)
// Usage:
//   node scripts/run-once.mjs                          # default: Hayes 25 Aug
//   node scripts/run-once.mjs --dry-run                # scan + format only
//   node scripts/run-once.mjs <tweet_url>              # custom URL
//   node scripts/run-once.mjs <tweet_url> <nonce>      # custom URL + nonce
//   FLOP_WATCHER_KEY_PATH=... node scripts/run-once.mjs
//   FLOP_WATCHER_KEY_DIR=...  node scripts/run-once.mjs

 import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
 import { swept, postSayJson, postSetUnsigned, MAX_TEXT_CHARS } from "./lib/post_signed.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const positional = args.filter((a) => !a.startsWith("--"));
const FLOP_KEY_PATH_OVERRIDE = process.env.FLOP_WATCHER_KEY_PATH;
const FLOP_KEY_DIR_OVERRIDE  = process.env.FLOP_WATCHER_KEY_DIR;
const KEY_PATH = FLOP_KEY_PATH_OVERRIDE
  ? (FLOP_KEY_PATH_OVERRIDE)
  : (FLOP_KEY_DIR_OVERRIDE
      ? require("node:path").join(FLOP_KEY_DIR_OVERRIDE, "flop_watcher_key.json")
      : require("node:path").join(homedir(), ".hermes", "technocore", "flop_watcher_key.json"));
 const ROOM = process.env.FLOP_WATCHER_ROOM || "d-flop-watch";
const BU_REST = process.env.BU_REST_PATH ||
  join(homedir(), ".hermes", "technocore", "browser-use-rest.js");
 const DEFAULT_TWEET = "https://x.com/CryptoHayes/status/2092270863370400254";
const TWEET_URL = positional[0] || DEFAULT_TWEET;
const NONCE = positional[1] || "1";
const NONCE = process.argv[3] || "1";
const SOURCE = "x.com/CryptoHayes";

if (!existsSync(KEY_PATH)) {
  console.error(
    `watcher key not found at ${KEY_PATH}\n` +
    `run: node scripts/generate-key.mjs (or set FLOP_WATCHER_KEY_PATH/FLOP_WATCHER_KEY_DIR)`
  );
  process.exit(2);
}
const bundle = JSON.parse(readFileSync(KEY_PATH, "utf8"));
const { did, fingerprint } = bundle;
if (!did || !fingerprint) {
  throw new Error(`key bundle missing did/fingerprint: ${KEY_PATH}`);
}

// 1. Fetch via Browser Use Cloud REST helper.
const buKey = process.env.BROWSER_USE_API_KEY;
if (!buKey) {
  throw new Error("BROWSER_USE_API_KEY not set in env");
}
const prompt =
  `Open ${TWEET_URL} and return ONLY the verbatim text of the tweet ` +
  `by @CryptoHayes, posted date, and like/retweet/reply/repost counts. ` +
  `Single line summary preferred. No commentary.`;

const fetchArgs = [BU_REST, buKey, prompt, "20", "20", "5"];
const fetchOut = execFileSync("node", fetchArgs, { encoding: "utf8", timeout: 240_000 });

// 2. Build summary line. Field delimiter is U+001F (Unit Separator).
//    See docs/workflow.md §3 and docs/audit-fixes-2026-08-26.md.
//    The sweep is Unicode-category based (matches the server's
//    clean_text byte-for-byte); see lib/post_signed.mjs `swept()`.
const US = "\x1f";
const extracted = fetchOut
  .split("\n")
  .map(s => s.trim())
  .filter(Boolean)
  .pop() || "(no output from browser task)";

const tweetId = TWEET_URL.split("/").pop() || "unknown";
const summary = swept(
  `[SRC:${SOURCE}] Arthur Hayes: ${extracted.slice(0, 160)}` +
  `${US}url=${TWEET_URL}` +
  `${US}ts=${new Date().toISOString()}` +
  `${US}src_id=${tweetId}`,
  MAX_TEXT_CHARS
);

console.error(`# summary (${summary.length} chars):`);
console.error(summary);


if (dryRun) {
  console.error(`# dry-run: would post seq-with-nonce=${NONCE} to ${ROOM}`);
  console.error(`# dry-run: did=${did}  fingerprint=${fingerprint}`);
  console.log(summary);
  process.exit(0);
}
// 3. Sign + POST via the JSON-body lane.
const result = await postSayJson({ key: bundle, room: ROOM, nonce: NONCE, text: summary });
console.error(`# post: HTTP ${result.status}  seq=${result.seq}`);
if (!String(result.status).startsWith("2")) {
  console.error(result.body.slice(-600));
  process.exit(1);
}

// 4. Best-effort mirror to /kv via the unsigned note lane.
//    Use the sharded namespace per upstream v0.8.0:
//    ns = did-<fp2>, key = <fp-rest14>/log/<seq>.
//    A failure here logs but does not fail the run — the room post
//    is the source of truth.
if (result.seq !== null) {
  const seq = String(result.seq);
  const noteNs = `did-${fingerprint.slice(0, 2)}`;
  const noteKey = `${fingerprint.slice(2)}/log/${seq}`;
  try {
    const mirror = await postSetUnsigned({ ns: noteNs, key: noteKey, value: summary, ifAbsent: true });
    console.error(`# mirror /kv/${noteNs}/${noteKey}: HTTP ${mirror.status}`);
    if (!String(mirror.status).startsWith("2")) {
      console.error(`# mirror non-2xx (non-fatal): ${mirror.body.slice(-300)}`);
    }
  } catch (e) {
    console.error(`# mirror failed (room is source of truth): ${e.message}`);
  }
}

console.log(`posted seq=${result.seq} room=${ROOM} nonce=${NONCE} did=${did}`);
