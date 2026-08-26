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
 * @typedef {Object} Cache
 * @property {(source: string, item_id: string) => boolean} hasPosted
 * @property {(row: { source: string, item_id: string, posted_seq: number|null, room: string, posted_at: string }) => boolean} markPosted
 * @property {() => { posted_total: number, last_posted_at: string|null }} summary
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

  return {
    hasPosted(source, item_id) {
      const row = stmtHas.get(source, item_id);
      return !!row;
    },
    markPosted({ source, item_id, posted_seq, room, posted_at }) {
      const info = stmtInsert.run(source, item_id, posted_seq, room, posted_at);
      return info.changes > 0;
    },
    summary() {
      const { n } = stmtCount.get();
      const last = stmtLastAt.get();
      return { posted_total: n, last_posted_at: last?.posted_at ?? null };
    },
    close() {
      db.close();
    },
    vacuum() {
      db.exec("VACUUM");
    },
  };
}
