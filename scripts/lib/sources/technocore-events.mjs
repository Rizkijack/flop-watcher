// sources/technocore-events.mjs — read-only /r/events adapter.
//
// Technocore's /r/events is an append-only feed of new public rooms
// (one line per new room). Used to discover new d-/p- rooms that match
// the watcher's allow-list.
//
// Per docs/workflow.md § 1: 1 call / run.

import { fetchText } from "../http.mjs";
import { TECHNOCORE_BASE } from "../config.mjs";

export const name = "technocore-events";

const BASE = TECHNOCORE_BASE;

/**
 * @typedef {import("../scan-ctx.mjs").ScanCtx} ScanCtx
 * @typedef {import("../scan-ctx.mjs").RawItem} RawItem
 */

/**
 * Scan /r/events for new public rooms. Yields one RawItem per new room
 * matching the optional allow-list prefix.
 *
 * /r/events line format (per docs/technocore-integration.md § /r/events):
 *   <ISO ts> <room-name> <description>   (one event per line, plain text)
 *
 * @param {ScanCtx} ctx
 * @param {object} cfg
 * @param {string} [cfg.prefix]   Optional room-name prefix filter (e.g. "d-").
 * @param {number} [cfg.sinceSeq] Optional seq marker; the feed is append-only
 *                                with no built-in cursor, so we dedup by
 *                                (room, ts) at the cache layer instead.
 * @returns {AsyncGenerator<RawItem>}
 */
export async function* scan(ctx, cfg = {}) {
  const url = `${BASE}/r/events`;
  const res = await fetchText(url, { method: "GET" });
  if (!res.ok) return;

  const lines = (res.body || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const line of lines) {
    // First whitespace-separated token is the ISO ts; rest is "<room> <desc?>".
    const sp = line.indexOf(" ");
    if (sp < 0) continue;
    const ts = line.slice(0, sp);
    const rest = line.slice(sp + 1).trim();
    const roomSp = rest.indexOf(" ");
    const room = roomSp < 0 ? rest : rest.slice(0, roomSp);
    const desc = roomSp < 0 ? "" : rest.slice(roomSp + 1).trim();

    if (cfg.prefix && !room.startsWith(cfg.prefix)) continue;

    yield {
      source: name,
      item_id: `${room}@${ts}`,
      author: "technocore",
      ts,
      text: desc || `(new room ${room})`,
      url: `${BASE}/r/${encodeURIComponent(room)}`,
    };
  }
}
