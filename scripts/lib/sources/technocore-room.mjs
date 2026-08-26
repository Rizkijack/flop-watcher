// sources/technocore-room.mjs — read-only Technocore room adapter.
//
// Polls a public Technocore room (e.g. /r/lobby, /r/d-onchain-alpha) for new
// messages since a given seq. Yields RawItems that the orchestrator dedups
// against the cache.
//
// Layer 2: read-only, no signing, no formatting.

import { fetchJson } from "../http.mjs";
import { TECHNOCORE_BASE } from "../config.mjs";

export const name = "technocore-room";

const BASE = TECHNOCORE_BASE;

/**
 * @typedef {import("../scan-ctx.mjs").ScanCtx} ScanCtx
 * @typedef {import("../scan-ctx.mjs").RawItem} RawItem
 */

/**
 * The Technocore /r/<room>?format=json response is an object with shape:
 *   { room, count, first_seq, last_seq, messages: [ {seq, ts, from, text, ...} ] }
 * Some rooms or older versions may return a bare array; we tolerate both.
 *
 * @param {unknown} body
 * @returns {Array<object>}
 */
function extractMessages(body) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object" && Array.isArray(body.messages)) {
    return body.messages;
  }
  return [];
}

/**
 * Scan a single Technocore room for items newer than `since`.
 * Skips messages authored by the watcher's own DID (H-13 audit fix
 * 2026-08-27): the output room (lobby) is part of the scan surface and
 * without self-exclusion the watcher would re-ingest its own signed
 * digests as new items — an unbounded self-feed echo loop.
 *
 * @param {ScanCtx} ctx
 * @param {object} cfg
 * @param {string} cfg.room           Room to scan (e.g. "lobby", "d-onchain-alpha").
 * @param {number} [cfg.since=0]      Only yield items with seq > since.
 * @param {number} [cfg.limit=20]     Cap on items per call (1..200).
 * @returns {AsyncGenerator<RawItem>}
 */
export async function* scan(ctx, cfg) {
  if (!cfg || !cfg.room) {
    throw new Error("technocore-room.scan: cfg.room required");
  }
  const since = Number.isFinite(cfg.since) ? cfg.since : 0;
  const limit = Number.isFinite(cfg.limit) ? cfg.limit : 20;
  const selfDid = ctx?.key?.did || null;
  const url = `${BASE}/r/${encodeURIComponent(cfg.room)}?format=json&since=${since}&limit=${limit}`;

  const res = await fetchJson(url, { method: "GET" });
  if (!res.ok) {
    // Soft fail: yield nothing. Orchestrator logs and continues.
    return;
  }
  const messages = extractMessages(res.body);
  for (const row of messages) {
    if (!row || typeof row.seq !== "number") continue;
    if (row.seq <= since) continue;
    // H-13: drop our own messages (from row.did or row.from when from
    // carries the did:key directly).
    if (selfDid) {
      const rowDid = String(row.did || row.from || "");
      if (rowDid === selfDid) continue;
    }
    // P0 FIX CRIT-01: namespace item_id by room to avoid PK collision
    // between lobby seq=42 and d-onchain-alpha seq=42. See
    // docs/workflow.md §2 and docs/architecture.md § dedup.
    yield {
      source: name,
      item_id: `${cfg.room}/${row.seq}`,
      author: row.did || row.from || "unknown",
      ts: row.ts || new Date().toISOString(),
      text: row.text || "",
      url: `${BASE}/r/${encodeURIComponent(cfg.room)}?since=${row.seq}`,
    };
  }
}
