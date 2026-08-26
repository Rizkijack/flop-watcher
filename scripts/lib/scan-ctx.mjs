// scan-ctx.mjs — cross-slice contract for M2 adapters and orchestrator.
//
// Type-only module (JSDoc typedefs). Zero runtime cost when imported.
//
// All M2 source adapters (scripts/lib/sources/*.mjs) accept a ScanCtx and
// yield RawItem. All formatters consume RawItem. The orchestrator wires
// adapters → cache.hasPosted → format.summary → technocore.postSigned →
// cache.markPosted → digest.format.

/**
 * @typedef {Object} RawItem
 * @property {string} source    Adapter name (e.g. "x-com", "technocore-room").
 * @property {string} item_id   Source-native stable ID (tweet id, room seq, event id).
 * @property {string} author    Author handle or DID (no leading @).
 * @property {string} ts        ISO 8601 timestamp of the source item.
 * @property {string} text      The item body (already single-line, ≤4096 char).
 * @property {string} [url]     Optional canonical URL.
 */

/**
 * @typedef {Object} ScanCtx
 * @property {object} key       Watcher DID bundle (from lib/key.mjs loadKey()).
 * @property {object} cache     Cache instance (from lib/cache.mjs openCache()).
 * @property {string} room      Output room name (e.g. "lobby"; long-term target p-021c1e49126c1382).
 * @property {object} http      HTTP helper (from lib/http.mjs).
 * @property {string} now       ISO 8601 timestamp at scan start.
 * @property {AbortSignal} [signal]  Optional abort signal for cancellation.
 */

/**
 * @typedef {Object} PostResult
 * @property {number|null} seq  Server-assigned seq; null on failure.
 * @property {number} status    HTTP status from the POST.
 * @property {string} body      Response body (truncated to 1 KiB in logs).
 * @property {boolean} ok       True iff 2xx.
 * @property {string} [error]   Optional error message.
 */

export {}; // ESM module marker — no runtime exports.
