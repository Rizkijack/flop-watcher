// run.mjs — M2 orchestrator: full loop per docs/workflow.md.
//
// Flow per run:
//   1. Load watcher DID key (lib/key.mjs).
//   2. Open SQLite cache (lib/cache.mjs).
//   3. Iterate the source registry:
//        x-com, technocore-room (lobby + d-onchain-alpha), technocore-events
//      Each source yields RawItems.
//   4. For each new item (cache.hasPosted is false):
//        a. format.summary(item) → single-line text
//        b. technocore.postSigned({ key, room, text }) → PostResult
//        c. cache.markPosted(item, seq) on success
//        d. accumulate into the published list
//   5. If published > 0: digest.format(...) → emit chat-line JSON to stdout
//                         + human summary to stderr.
//      If published == 0: silent exit (cron contract).
//
// Flags:
//   --dry-run       do scan + format only; skip postSigned
//   --report        print cache.summary() to stdout; no network
//   --quiet         suppress chat-line output (operator gets nothing on success;
//                   only errors land in chat)
//   --paused        honor FLOP_WATCHER_PAUSED=1 (no-op, exit 0)
//
// Env:
//   FLOP_WATCHER_KEY_PATH / FLOP_WATCHER_KEY_DIR
//   FLOP_WATCHER_PAUSED=1
//   FLOP_WATCHER_OUTPUT_ROOM=<room>     (default: key.output_room)
//   BROWSER_USE_API_KEY                 (required for x-com source)
//
// Out of scope for M2 (M3+):
//   - structured JSONL logs (logs/run-YYYYMMDD-HHMM.log)
//   - /kv mirror (M4: per-post mirror to /kv/did-<fp>/log/<seq>)
//   - peer verify script (M4)
//   - room-claim / cron cutover (M4 / M6)

import { loadKey } from "./lib/key.mjs";
import { openCache } from "./lib/cache.mjs";
import { formatSummary } from "./lib/format.mjs";
import { formatDigest } from "./lib/digest.mjs";
import { postSigned } from "./lib/technocore.mjs";

import * as xCom from "./lib/sources/x-com.mjs";
import * as tcRoom from "./lib/sources/technocore-room.mjs";
import * as tcEvents from "./lib/sources/technocore-events.mjs";

// --- Source registry. Each entry: { module, configs: [...] }
//     `cfg` is forwarded to the adapter's scan(ctx, cfg) generator.
const SOURCE_REGISTRY = [
  { module: xCom, configs: [{ handle: "CryptoHayes" }] },
  { module: xCom, configs: [{ handle: "flop_labs" }] },
  {
    module: tcRoom,
    configs: [
      { room: "lobby", since: 0, limit: 20 },
      { room: "d-onchain-alpha", since: 0, limit: 20 },
    ],
  },
  {
    module: tcEvents,
    configs: [{ prefix: "d-" }, { prefix: "p-" }],
  },
];

// --- CLI parsing ---
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const positional = args.filter((a) => !a.startsWith("--"));
const dryRun = flags.has("--dry-run");
const reportOnly = flags.has("--report");
const quiet = flags.has("--quiet");

// --- 0. Paused? ---
if (process.env.FLOP_WATCHER_PAUSED === "1" || flags.has("--paused")) {
  process.stderr.write("# flop-watcher: paused (FLOP_WATCHER_PAUSED=1); exiting 0\n");
  process.exit(0);
}

// --- 1. Load key ---
let key;
try {
  key = loadKey();
} catch (e) {
  process.stderr.write(`# key load failed: ${e.message}\n`);
  process.exit(2);
}
const cache = openCache();

// --- --report short-circuit ---
if (reportOnly) {
  const s = cache.summary();
  process.stdout.write(JSON.stringify(s, null, 2) + "\n");
  cache.close();
  process.exit(0);
}

const room = process.env.FLOP_WATCHER_OUTPUT_ROOM || key.output_room || "d-flop-watch";
const now = new Date().toISOString();

/**
 * @typedef {import("./lib/scan-ctx.mjs").RawItem} RawItem
 * @typedef {import("./lib/scan-ctx.mjs").PostResult} PostResult
 */

/**
 * Iterate the registry, yielding RawItems. Soft-fails on per-source errors
 * (logs to stderr, continues).
 */
async function* iterateSources() {
  const ctx = { key, cache, room, http: null, now };
  for (const entry of SOURCE_REGISTRY) {
    for (const cfg of entry.configs) {
      try {
        for await (const item of entry.module.scan(ctx, cfg)) {
          yield item;
        }
      } catch (e) {
        process.stderr.write(
          `# source ${entry.module.name} (${JSON.stringify(cfg)}) failed: ${e.message}\n`
        );
      }
    }
  }
}

/**
 * Main loop.
 */
const published = [];
let scanned = 0;
let skipped = 0;
let errors = 0;

for await (const item of iterateSources()) {
  scanned++;
  if (cache.hasPosted(item.source, item.item_id)) {
    skipped++;
    continue;
  }

  let text;
  try {
    text = formatSummary(item);
  } catch (e) {
    process.stderr.write(`# format failed for ${item.source}/${item.item_id}: ${e.message}\n`);
    errors++;
    continue;
  }

  if (dryRun) {
    process.stdout.write(
      `[dry-run] would post [${item.source}] ${item.item_id}: ${text}\n`
    );
    skipped++;
    continue;
  }

  /** @type {PostResult} */
  let result;
  try {
    result = await postSigned({ key, room, text });
  } catch (e) {
    process.stderr.write(`# postSigned threw for ${item.item_id}: ${e.message}\n`);
    errors++;
    continue;
  }

  if (!result.ok) {
    process.stderr.write(
      `# post failed for ${item.item_id}: HTTP ${result.status} ${result.error || ""}\n`
    );
    errors++;
    continue;
  }

  cache.markPosted({
    source: item.source,
    item_id: item.item_id,
    posted_seq: result.seq,
    room,
    posted_at: now,
  });

  published.push({
    source: item.source,
    item_id: item.item_id,
    author: item.author,
    seq: result.seq,
    url: item.url,
  });
}

// --- 3. Emit digest (if anything was published and not --quiet) ---
const { chatLine, humanSummary } = formatDigest({ did: key.did, room, items: published });

process.stderr.write(
  `# run complete: scanned=${scanned} published=${published.length} ` +
    `skipped=${skipped} errors=${errors}\n` +
    (published.length > 0 ? humanSummary + "\n" : "")
);

if (chatLine && !quiet) {
  // Single-line JSON to stdout (cron contract).
  process.stdout.write(chatLine + "\n");
}

cache.close();
process.exit(errors > 0 ? 1 : 0);
