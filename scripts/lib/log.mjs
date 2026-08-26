// log.mjs — JSONL per-run logger.
//
// Per docs/operations.md § Logs and docs/production-runbook.md § 4.1:
//   - One log file per run: logs/run-YYYYMMDD-HHMM.log
//   - Format: {"ts":"...","level":"info|warn|error","source":"...","item_id":"...","action":"...","ok":true|false,"msg":"..."}
//   - Errors include HTTP status + body (truncated to 1 KiB)
//   - Logs directory is gitignored; on disk only
//
// The logger is async-flushed on each event (small file, low write volume —
// one run = at most a few dozen events). A single file descriptor is held
// for the run's lifetime; close() flushes + closes on shutdown.

import { mkdirSync, openSync, closeSync, writeSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const LOG_DIR = "logs";
const MAX_BODY_CHARS = 1024;

/**
 * @typedef {Object} LogEvent
 * @property {string} [level]    "info" | "warn" | "error" (default: "info")
 * @property {string} [source]   Adapter name (e.g. "x-com", "technocore-room").
 * @property {string} [item_id]  Source-native stable id.
 * @property {string} [action]   e.g. "scan", "format", "post", "mirror", "summary".
 * @property {boolean} [ok]      True iff the action succeeded.
 * @property {number} [took_ms]  Wall-clock duration of the action.
 * @property {string} [msg]      Human-readable message.
 * @property {object} [extra]    Any additional fields; merged into the JSON line.
 */

function ts() {
  return new Date().toISOString();
}

function truncate(s) {
  if (s == null) return null;
  const str = String(s);
  return str.length > MAX_BODY_CHARS ? str.slice(0, MAX_BODY_CHARS) + "...[truncated]" : str;
}

/**
 * Format a run timestamp suitable for a filename: YYYYMMDD-HHMM (local time).
 * @param {Date} [d]
 */
export function runTimestamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    "-" +
    pad(d.getHours()) +
    pad(d.getMinutes())
  );
}

/**
 * Prune the logs directory to the most recent N files. Default N=20.
 * Prevents unbounded disk growth over months of cron runs.
 *
 * @param {string} [dir="logs"]
 * @param {number} [keep=20]
 */
export function pruneLogs(dir = LOG_DIR, keep = 20) {
  if (!existsSync(dir)) return 0;
  let entries;
  try {
    entries = readdirSync(dir)
      .filter((f) => f.startsWith("run-") && f.endsWith(".log"))
      .sort();
  } catch {
    return 0;
  }
  if (entries.length <= keep) return 0;
  const toDelete = entries.slice(0, entries.length - keep);
  let n = 0;
  for (const f of toDelete) {
    try {
      unlinkSync(join(dir, f));
      n++;
    } catch {
      // ignore
    }
  }
  return n;
}

/**
 * @typedef {Object} Logger
 * @property {(ev: LogEvent) => void} event  Append one event.
 * @property {() => string} path            Absolute path to the log file.
 * @property {() => void} close             Flush + close the fd.
 */

/**
 * Open a new run log. One file per run.
 *
 * @param {object} [opts]
 * @param {string} [opts.dir="logs"]       Directory to write to (created if missing).
 * @param {string} [opts.runId]            Override the timestamp in the filename.
 * @param {number} [opts.prune=20]         After open, prune to keep this many files.
 * @returns {Logger}
 */
export function openRunLog(opts = {}) {
  const dir = opts.dir || LOG_DIR;
  mkdirSync(dir, { recursive: true });
  if (opts.prune && opts.prune > 0) {
    pruneLogs(dir, opts.prune);
  }
  const runId = opts.runId || runTimestamp();
  const path = join(dir, `run-${runId}.log`);
  const fd = openSync(path, "a");

  function writeLine(obj) {
    try {
      writeSync(fd, JSON.stringify(obj) + "\n");
    } catch {
      // best-effort; never let logging crash the run
    }
  }

  return {
    event(ev) {
      const line = {
        ts: ts(),
        level: ev.level || "info",
        source: ev.source || null,
        item_id: ev.item_id || null,
        action: ev.action || null,
        ok: ev.ok !== false,
        took_ms: typeof ev.took_ms === "number" ? ev.took_ms : null,
        msg: truncate(ev.msg) || null,
        ...(ev.extra || {}),
      };
      // Drop null fields to keep log lines compact
      for (const k of Object.keys(line)) {
        if (line[k] === null) delete line[k];
      }
      writeLine(line);
    },
    path() {
      return path;
    },
    close() {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    },
  };
}
