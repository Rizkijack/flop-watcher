// run.mjs — M2 orchestrator: full loop per docs/workflow.md, with M3
// structured JSONL logging via lib/log.mjs.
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
//        c. /kv mirror (M4): postSetUnsigned to did-<fp2>/<rest>-log-<seq>
//           (non-fatal)
//        d. cache.markPosted(item, seq) on success
//        e. accumulate into the published list
//   5. If published > 0: digest.format(...) → emit chat-line JSON to stdout
//                         + human summary to stderr.
//      If published == 0: silent exit (cron contract).
//   6. Log every step to logs/run-YYYYMMDD-HHMM.log (lib/log.mjs).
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
// Out of scope for M4 (M5+):
//   - peer verify script (M4 — done via scripts/verify-room.mjs)
//   - room-claim / cron cutover (M6)

import { loadKey } from "./lib/key.mjs";
import { openCache } from "./lib/cache.mjs";
import { formatSummary } from "./lib/format.mjs";
import { formatDigest } from "./lib/digest.mjs";
import { postSigned, acquireRoomLock, releaseRoomLock } from "./lib/technocore.mjs";
import { postSetUnsigned } from "./lib/post-signed.mjs";
import { openRunLog } from "./lib/log.mjs";
import { fetchJson, fetchText } from "./lib/http.mjs";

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

// Open the per-run log early so even early-exit paths (paused, report,
// key-load failure) leave a trace. Logs dir is gitignored.
const log = openRunLog({ dir: "logs" });
log.event({
  level: "info",
  action: "start",
  source: "orchestrator",
  ok: true,
  msg: `flags=${[...flags].join(",") || "(none)"} paused=${
    process.env.FLOP_WATCHER_PAUSED === "1"
  } dry_run=${dryRun} report_only=${reportOnly} quiet=${quiet}`,
});

// --- 0. Paused? ---
if (process.env.FLOP_WATCHER_PAUSED === "1" || flags.has("--paused")) {
  process.stderr.write("# flop-watcher: paused (FLOP_WATCHER_PAUSED=1); exiting 0\n");
  log.event({ level: "info", action: "exit", source: "orchestrator", ok: true, msg: "paused" });
  log.close();
  process.exit(0);
}

// --- 1. Load key ---
let key;
try {
  key = loadKey();
  log.event({
    level: "info",
    action: "key_load",
    source: "orchestrator",
    ok: true,
    msg: `did=${key.did} fp=${key.fingerprint}`,
  });
} catch (e) {
  process.stderr.write(`# key load failed: ${e.message}\n`);
  log.event({ level: "error", action: "key_load", source: "orchestrator", ok: false, msg: e.message });
  log.close();
  process.exit(2);
}

let cache;
try {
  cache = openCache();
} catch (e) {
  process.stderr.write(`# cache open failed: ${e.message}\n`);
  // L-4 (audit 2026-08-27): every early-exit path must leave a log trace.
  log.event({
    level: "error",
    action: "cache_open_fail",
    source: "orchestrator",
    ok: false,
    msg: e.message,
  });
  log.close();
  process.exit(2);
}

// --- --report short-circuit ---
if (reportOnly) {
  const s = cache.summary();
  process.stdout.write(JSON.stringify(s, null, 2) + "\n");
  log.event({ level: "info", action: "report", source: "orchestrator", ok: true, msg: JSON.stringify(s) });
  cache.close();
  log.close();
  process.exit(0);
}

const room = process.env.FLOP_WATCHER_OUTPUT_ROOM || process.env.FLOP_WATCHER_ROOM || key.output_room || "lobby";
const now = new Date().toISOString();

// M-13 (audit 2026-08-27): hold the OUTPUT-ROOM lock for the whole post
// phase and pass it to postSigned (reentrant — no re-acquire inside).
// Closes the hasPosted→post→markPosted TOCTOU: two overlapping run.mjs
// instances (cron + manual) can no longer both post the same item in the
// same room. Acquired only when we will actually post (not --dry-run).
let roomLock = null;
if (!dryRun) {
  try {
    roomLock = await acquireRoomLock(room);
    log.event({
      level: "info",
      action: "room_lock",
      source: "orchestrator",
      ok: true,
      msg: `held ${room}`,
    });
  } catch (e) {
    process.stderr.write(`# cannot lock output room ${room}: ${e.message}\n`);
    log.event({
      level: "error",
      action: "room_lock_fail",
      source: "orchestrator",
      ok: false,
      msg: e.message,
    });
    log.close();
    process.exit(1);
  }
}

/**
 * @typedef {import("./lib/scan-ctx.mjs").RawItem} RawItem
 * @typedef {import("./lib/scan-ctx.mjs").PostResult} PostResult
 */

/**
 * Iterate the registry, yielding RawItems. Soft-fails on per-source errors
 * (logs to stderr + JSONL, continues).
 */
async function* iterateSources() {
  const ctx = { key, cache, room, http: { fetchJson, fetchText }, now };
  for (const entry of SOURCE_REGISTRY) {
    for (const cfg of entry.configs) {
      try {
        for await (const item of entry.module.scan(ctx, cfg)) {
          yield item;
        }
      } catch (e) {
        log.event({
          level: "warn",
          action: "source_fail",
          source: entry.module.name,
          ok: false,
          msg: `${e.message} cfg=${JSON.stringify(cfg)}`,
        });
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

// --- M-14: retry pass for previously failed posts (audit 2026-08-27) ---
// Items that failed to post in an earlier run are preserved (pre-formatted
// text) and retried here with a FRESH nonce while we already hold the room
// lock. Bounded: MAX_RETRY_ATTEMPTS, then dropped with a log — never retry
// a genuinely bad item forever.
if (!dryRun && roomLock) {
  const MAX_RETRY_ATTEMPTS = 3;
  for (const row of cache.listFailed()) {
    if (cache.hasPosted(row.source, row.item_id)) {
      cache.clearFailed(row.source, row.item_id); // another instance posted it
      continue;
    }
    if (row.attempts >= MAX_RETRY_ATTEMPTS) {
      log.event({
        level: "warn",
        action: "failed_drop",
        source: row.source,
        item_id: row.item_id,
        ok: false,
        msg: `attempts=${row.attempts} ${row.last_error || ""}`,
      });
      process.stderr.write(
        `# dropping ${row.source}/${row.item_id} after ${row.attempts} failed attempts\n`
      );
      cache.clearFailed(row.source, row.item_id);
      continue;
    }
    let r2;
    try {
      r2 = await postSigned({ key, room: row.room || room, text: row.text, lock: roomLock });
    } catch (e) {
      r2 = { ok: false, status: 0, error: e.message };
    }
    if (r2.ok) {
      published.push({
        source: row.source,
        item_id: row.item_id,
        author: "(retry)",
        seq: r2.seq,
        url: null,
      });
      cache.markPosted({
        source: row.source,
        item_id: row.item_id,
        posted_seq: r2.seq,
        room: row.room || room,
        posted_at: now,
      });
      cache.clearFailed(row.source, row.item_id);
      log.event({
        level: "info",
        action: "retry_ok",
        source: row.source,
        item_id: row.item_id,
        ok: true,
        msg: `seq=${r2.seq} room=${row.room || room}`,
      });
      process.stderr.write(`# retried ${row.source}/${row.item_id} -> seq=${r2.seq}\n`);
    } else {
      const err = `HTTP ${r2.status} ${r2.error || ""}`;
      try {
        cache.markFailed({
          source: row.source,
          item_id: row.item_id,
          text: row.text,
          room: row.room || room,
          error: err,
        });
      } catch (e2) {
        log.event({ level: "warn", action: "cache_failed_write", source: row.source, item_id: row.item_id, ok: false, msg: e2.message });
      }
      log.event({
        level: "error",
        action: "retry_fail",
        source: row.source,
        item_id: row.item_id,
        ok: false,
        msg: `attempt=${row.attempts + 1} ${err}`,
      });
      process.stderr.write(`# retry failed for ${row.source}/${row.item_id}: ${err}\n`);
      errors++;
    }
  }
}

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
    log.event({
      level: "warn",
      action: "format_fail",
      source: item.source,
      item_id: item.item_id,
      ok: false,
      msg: e.message,
    });
    process.stderr.write(`# format failed for ${item.source}/${item.item_id}: ${e.message}\n`);
    errors++;
    continue;
  }

  if (dryRun) {
    log.event({
      level: "info",
      action: "dry_run_post",
      source: item.source,
      item_id: item.item_id,
      ok: true,
      msg: `would post seq-with-nonce=1 to ${room}`,
    });
    process.stdout.write(
      `[dry-run] would post [${item.source}] ${item.item_id}: ${text}\n`
    );
    skipped++;
    continue;
  }

  /** @type {PostResult} */
  let result;
  try {
    result = await postSigned({ key, room, text, lock: roomLock });
  } catch (e) {
    log.event({
      level: "error",
      action: "post_throw",
      source: item.source,
      item_id: item.item_id,
      ok: false,
      msg: e.message,
    });
    process.stderr.write(`# postSigned threw for ${item.item_id}: ${e.message}\n`);
    // M-14: preserve the item so the next run can retry it (fresh nonce).
    try {
      cache.markFailed({ source: item.source, item_id: item.item_id, text, room, error: e.message });
    } catch (e2) {
      log.event({ level: "warn", action: "cache_failed_write", source: item.source, item_id: item.item_id, ok: false, msg: e2.message });
    }
    errors++;
    continue;
  }

  if (!result.ok) {
    log.event({
      level: "error",
      action: "post_fail",
      source: item.source,
      item_id: item.item_id,
      ok: false,
      msg: `HTTP ${result.status} ${result.error || ""}`,
    });
    process.stderr.write(
      `# post failed for ${item.item_id}: HTTP ${result.status} ${result.error || ""}\n`
    );
    // M-14: preserve the item for a bounded retry on the next run.
    try {
      cache.markFailed({
        source: item.source,
        item_id: item.item_id,
        text,
        room,
        error: `HTTP ${result.status} ${result.error || ""}`,
      });
    } catch (e2) {
      log.event({ level: "warn", action: "cache_failed_write", source: item.source, item_id: item.item_id, ok: false, msg: e2.message });
    }
    errors++;
    continue;
  }

  // M-12 (audit 2026-08-27): markPosted is the only DB call in the loop
  // that could throw (disk full / I/O) — an unwrapped throw would crash
  // the run AFTER the post landed, leaving the item uncached → duplicate
  // repost on the next run. Log loudly and continue.
  try {
    cache.markPosted({
      source: item.source,
      item_id: item.item_id,
      posted_seq: result.seq,
      room,
      posted_at: now,
    });
  } catch (e) {
    log.event({
      level: "error",
      action: "cache_mark_fail",
      source: item.source,
      item_id: item.item_id,
      ok: false,
      msg: e.message,
    });
    process.stderr.write(
      `# cache.markPosted failed for ${item.item_id}: ${e.message} ` +
        `(item IS posted — next run may reprocess it)\n`
    );
  }

  log.event({
    level: "info",
    action: "post_ok",
    source: item.source,
    item_id: item.item_id,
    ok: true,
    msg: `seq=${result.seq} room=${room}`,
  });

  // M4: mirror every successful post to /kv/did-<fp2>/<fp-rest14>-log-<seq>.
  // The key MUST be a single path segment — the server's /kv/<ns>/<key>
  // route has no multi-segment keys (a slashed key 404s at route level,
  // observed 2026-08-26). 'log' is flattened into the key name.
  // NON-FATAL by design: the room post is the source of truth; a mirror
  // failure must not fail or retry the run.
  if (result.seq !== null) {
    const seq = String(result.seq);
    const noteNs = `did-${key.fingerprint.slice(0, 2)}`;
    const noteKey = `${key.fingerprint.slice(2)}-log-${seq}`;
    try {
      const mirror = await postSetUnsigned({
        ns: noteNs,
        key: noteKey,
        value: text,
        ifAbsent: true,
      });
      const ok = String(mirror.status).startsWith("2");
      log.event({
        level: ok ? "info" : "warn",
        action: ok ? "mirror_ok" : "mirror_non2xx",
        source: item.source,
        item_id: item.item_id,
        ok,
        msg: `HTTP ${mirror.status} /kv/${noteNs}/${noteKey}`,
      });
      if (!ok) {
        process.stderr.write(
          `# mirror non-2xx (non-fatal): HTTP ${mirror.status} ` +
            `${String(mirror.body).slice(-150)}\n`
        );
      }
    } catch (e) {
      log.event({
        level: "warn",
        action: "mirror_fail",
        source: item.source,
        item_id: item.item_id,
        ok: false,
        msg: e.message,
      });
      process.stderr.write(
        `# mirror failed (room is source of truth): ${e.message}\n`
      );
    }
  }

  published.push({
    source: item.source,
    item_id: item.item_id,
    author: item.author,
    seq: result.seq,
    url: item.url,
  });
}

// --- 3. Emit digest (if anything was published and not --quiet) ---
let chatLine = null;
let humanSummary = "";
try {
  ({ chatLine, humanSummary } = formatDigest({ did: key.did, room, items: published }));
} catch (e) {
  process.stderr.write(`# formatDigest failed: ${e.message}\n`);
}

const summaryMsg = `scanned=${scanned} published=${published.length} skipped=${skipped} errors=${errors}`;
process.stderr.write(
  `# run complete: ${summaryMsg}\n` +
    (published.length > 0 ? humanSummary + "\n" : "")
);
log.event({
  level: errors > 0 ? "warn" : "info",
  action: "summary",
  source: "orchestrator",
  ok: errors === 0,
  msg: summaryMsg,
});

if (chatLine && !quiet) {
  // Single-line JSON to stdout (cron contract).
  process.stdout.write(chatLine + "\n");
  log.event({
    level: "info",
    action: "digest_emit",
    source: "orchestrator",
    ok: true,
    msg: `count=${published.length} first_seq=${published[0]?.seq ?? null}`,
  });
}

cache.close();
if (roomLock) releaseRoomLock(roomLock);
log.close();
process.exit(errors > 0 ? 1 : 0);
