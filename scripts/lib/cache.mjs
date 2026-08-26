// cache.mjs — SQLite-backed dedup + post history.
//
// Schema (per docs/architecture.md § File tree and implementation-plan.md M2 §5):
//
//   CREATE TABLE IF NOT EXISTS posted (
//     source      TEXT NOT NULL,
//     item_id     TEXT NOT NULL,
//     posted_seq  INTEGER,
//     room        TEXT NOT NULL,
//     posted_at   TEXT NOT NULL,
//     PRIMARY KEY (source, item_id)
//   );
//   CREATE INDEX IF NOT EXISTS idx_posted_at ON posted(posted_at);
//
// Layer 1 foundation: zero knowledge of FLOP / Technocore / X. Just (source,
// item_id) → posted_at bookkeeping. Used by the orchestrator to dedup items
// between runs.

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

// Lazy-load node:sqlite. Node 22+ has it as a stable built-in.
// We avoid top-level import to keep --check fast and to surface
// a clear error if the runtime is too old.
let DatabaseSync;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch (e) {
  throw new Error(
    "lib/cache.mjs requires node:sqlite (Node 22.5+ stable, 21+ experimental).\n" +
      `Runtime error: ${e.message}`
  );
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS posted (
  source      TEXT NOT NULL,
  item_id     TEXT NOT NULL,
  posted_seq  INTEGER,
  room        TEXT NOT NULL,
  posted_at   TEXT NOT NULL,
  PRIMARY KEY (source, item_id)
);
CREATE INDEX IF NOT EXISTS idx_posted_at ON posted(posted_at);
-- M-14 (audit 2026-08-27): retry queue for failed posts. Strictly
-- additive — nothing about the posted table changes; rows here are
-- per-item post attempts that did not land, preserved so the next run
-- can retry them with a fresh nonce instead of losing the item forever.
CREATE TABLE IF NOT EXISTS failed (
  source     TEXT NOT NULL,
  item_id    TEXT NOT NULL,
  text       TEXT NOT NULL,          -- pre-formatted single line (retry-safe)
  room       TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  failed_at  TEXT NOT NULL,
  PRIMARY KEY (source, item_id)
);
`;

/**
 * @typedef {Object} PostedRow
 * @property {string} source
 * @property {string} item_id
 * @property {number|null} posted_seq
 * @property {string} room
 * @property {string} posted_at
 */

/**
 * @typedef {Object} FailedRow
 * @property {string} source
 * @property {string} item_id
 * @property {string} text
 * @property {string} room
 * @property {number} attempts
 * @property {string|null} last_error
 * @property {string} failed_at
 */

/**
 * @typedef {Object} Cache
 * @property {(source: string, item_id: string) => boolean} hasPosted
 * @property {(row: { source: string, item_id: string, posted_seq: number|null, room: string, posted_at: string }) => boolean} markPosted
 * @property {(row: { source: string, item_id: string, text: string, room: string, error: string }) => number} markFailed
 * @property {() => FailedRow[]} listFailed
 * @property {(source: string, item_id: string) => void} clearFailed
 * @property {() => { posted_total: number, failed_total: number, last_posted_at: string|null }} summary
 * @property {() => void} close
 * @property {() => void} vacuum  Run VACUUM (M3+ housekeeping).
 */

const DEFAULT_DB_PATH = join(import.meta.dirname, "..", "..", ".scan-cache", "posted.sqlite");

/**
 * Open (or create) the SQLite cache.
 *
 * @param {string} [dbPath]  Path to posted.sqlite. Defaults to ./.scan-cache/posted.sqlite.
 *                            The parent dir is created if missing.
 * @returns {Cache}
 */
export function openCache(dbPath = DEFAULT_DB_PATH) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(SCHEMA);

  const stmtHas = db.prepare(
    "SELECT 1 FROM posted WHERE source = ? AND item_id = ? LIMIT 1"
  );
  const stmtInsert = db.prepare(
    "INSERT OR IGNORE INTO posted(source, item_id, posted_seq, room, posted_at) VALUES (?, ?, ?, ?, ?)"
  );
  const stmtCount = db.prepare("SELECT COUNT(*) AS n FROM posted");
  const stmtLastAt = db.prepare(
    "SELECT posted_at FROM posted ORDER BY posted_at DESC LIMIT 1"
  );
  // --- M-14 failed-retry queue ---
  const stmtFailUpsert = db.prepare(
    `INSERT INTO failed(source, item_id, text, room, attempts, last_error, failed_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(source, item_id) DO UPDATE SET
       attempts   = failed.attempts + 1,
       last_error = excluded.last_error,
       failed_at  = excluded.failed_at`
  );
  const stmtListFailed = db.prepare(
    `SELECT source, item_id, text, room, attempts, last_error, failed_at
     FROM failed ORDER BY failed_at ASC LIMIT 50`
  );
  const stmtClearFailed = db.prepare(
    "DELETE FROM failed WHERE source = ? AND item_id = ?"
  );
  const stmtFailedCount = db.prepare("SELECT COUNT(*) AS n FROM failed");

  return {
    hasPosted(source, item_id) {
      const row = stmtHas.get(source, item_id);
      return !!row;
    },
    markPosted({ source, item_id, posted_seq, room, posted_at }) {
      const info = stmtInsert.run(source, item_id, posted_seq, room, posted_at);
      return info.changes > 0;
    },
    // M-14: record a failed post attempt (idempotent upsert, increments
    // `attempts`). Returns the new attempt count.
    markFailed({ source, item_id, text, room, error }) {
      const now = new Date().toISOString();
      const info = stmtFailUpsert.run(source, item_id, text, room, error ?? "", now);
      return Number(info.changes > 0 ? 1 : 0);
    },
    listFailed() {
      return stmtListFailed.all() ?? [];
    },
    clearFailed(source, item_id) {
      stmtClearFailed.run(source, item_id);
    },
    summary() {
      const { n } = stmtCount.get();
      const { n: f } = stmtFailedCount.get();
      const last = stmtLastAt.get();
      return { posted_total: n, failed_total: f, last_posted_at: last?.posted_at ?? null };
    },
    close() {
      db.close();
    },
    vacuum() {
      db.exec("VACUUM");
    },
  };
}
