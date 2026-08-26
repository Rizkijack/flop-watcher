// sources/x-com.mjs — X (Twitter) source adapter via Browser Use Cloud.
//
// M2 target: read recent public posts from allow-listed X handles
// (e.g. @flop_labs, @CryptoHayes). Yields RawItems. Read-only; never writes
// to X. Cost: ~$0.006/step (Browser Use Cloud). Capped at 3 calls / run.
//
// The adapter spawns `node ~/.hermes/technocore/browser-use-rest.js` per item
// batch (the same helper used in scripts/run-once.mjs). Output parsing is
// tolerant: the helper echoes intermediate steps, so we take the last
// non-empty line of its stdout as the "verbatim tweet text" payload.

import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, relative, isAbsolute } from "node:path";

export const name = "x-com";
export const kind = "read-only";

/**
 * @typedef {import("../scan-ctx.mjs").ScanCtx} ScanCtx
 * @typedef {import("../scan-ctx.mjs").RawItem} RawItem
 */

// H-12 audit fix: honor BU_REST_PATH like run-once.mjs does, with the same
// allowed-directory constraint. The operator's default install path was
// EPERM-blocked by a prior ACL lockdown and needs the env override.
const ALLOWED_BU_DIR = join(homedir(), ".hermes", "technocore");
const BU_REST = process.env.BU_REST_PATH || join(ALLOWED_BU_DIR, "browser-use-rest.js");
// Path-relative guard (M-2): startsWith would accept a sibling directory
// like ".../technocore-evil/..." — relative() must stay inside ALLOWED_BU_DIR.
const BU_REL = relative(ALLOWED_BU_DIR, BU_REST);
const BU_PATH_OK = BU_REL === "" || (!BU_REL.startsWith("..") && !isAbsolute(BU_REL));
const MAX_BROWSER_STEPS = 20;
const STEP_TIMEOUT_S = 20;
const PAGE_TIMEOUT_S = 5;

/**
 * @param {string} buKey   Browser Use Cloud API key.
 * @param {string} prompt  The natural-language task for the agent.
 * @returns {string|null}  Last non-empty line of agent stdout, or null on failure.
 */
function runBrowserTask(buKey, prompt) {
  if (!buKey) return null;
  const r = spawnSync(
    "node",
    [
      BU_REST,
      buKey,
      prompt,
      String(MAX_BROWSER_STEPS),
      String(STEP_TIMEOUT_S),
      String(PAGE_TIMEOUT_S),
    ],
    { encoding: "utf8", timeout: 240_000 }
  );
  if (r.status !== 0 && (!r.stdout || r.stdout.trim() === "")) {
    return null;
  }
  const lines = (r.stdout || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  return lines[lines.length - 1] || null;
}

/**
 * @param {string} text
 * @param {string} handle
 * @returns {string|null}  Tweet id (numeric) extracted from a tweet URL, or null.
 */
function extractTweetId(text, handle) {
  // Common forms in Browser Use output:
  //   "https://x.com/<handle>/status/1234567890123456789"
  //   "<handle>/status/1234567890123456789"
  //   "1234567890123456789"
  const m = String(text || "").match(/status\/(\d{5,25})/);
  if (m) return m[1];
  // M-9 audit fix: the bare-number fallback must be the WHOLE field, not a
  // substring — `\b(\d{15,25})\b` could match a random 15+ digit number
  // embedded in malformed agent output and fabricate a tweet id.
  const bare = String(text || "").match(/^(\d{15,25})$/);
  if (bare) return bare[1];
  return null;
}

/**
 * Scan a single X handle for the most recent public post.
 *
 * @param {ScanCtx} ctx
 * @param {object} cfg
 * @param {string} cfg.handle        X handle without leading @.
 * @param {number} [cfg.maxItems=1]  Cap on items yielded per call.
 * @returns {AsyncGenerator<RawItem>}
 */
export async function* scan(ctx, cfg) {
  if (!cfg || !cfg.handle) {
    throw new Error("x-com.scan: cfg.handle required");
  }
  // H-12: reject BU_REST_PATH outside the allowed dir (same policy as
  // run-once.mjs). Throws so the orchestrator soft-fails this source and
  // logs it — the other sources keep running.
  if (!BU_PATH_OK) {
    throw new Error(
      `BU_REST_PATH must be under ${ALLOWED_BU_DIR} (got: ${BU_REST})`
    );
  }
  const maxItems = Number.isFinite(cfg.maxItems) ? cfg.maxItems : 1;
  const buKey = process.env.BROWSER_USE_API_KEY;
  if (!buKey) {
    // Soft fail: no API key → no items. Orchestrator continues.
    return;
  }
  const prompt =
    `Open https://x.com/${cfg.handle} and return the most recent public post ` +
    `by @${cfg.handle}. Respond with a single line of the form: ` +
    `"<tweet_id>|<ISO 8601 timestamp>|<verbatim text>". ` +
    `If the page is a Cloudflare or login wall, return "(blocked)" on its own line.`;

  const raw = runBrowserTask(buKey, prompt);
  if (!raw || raw === "(blocked)") return;

  const parts = raw.split("|");
  if (parts.length < 3) return;
  const [tweetId, ts, ...textParts] = parts;
  const text = textParts.join("|").trim();
  if (!tweetId || !text) return;

  // Build a synthetic stable id from the handle + tweet id.
  const itemId = extractTweetId(tweetId, cfg.handle) || tweetId;
  yield {
    source: name,
    item_id: `${cfg.handle}/${itemId}`,
    author: cfg.handle,
    ts: ts || new Date().toISOString(),
    text,
    url: `https://x.com/${cfg.handle}/status/${itemId}`,
  };
  if (maxItems > 1) {
    // Future: paginate. For M2 we cap at 1 to bound Browser Use Cloud cost.
    return;
  }
}
