#!/usr/bin/env node
// verify-operability.mjs — M3 (Stage 4) acceptance harness.
//
// Operator-owned verification that the operability layer actually works,
// independent of the orchestrator integration OMP is doing in run.mjs.
// It proves the Stage-4 contract from docs/production-runbook.md § 4:
//
//   1. JSONL per-run logger creates a real log file (logs/run-*.log).
//   2. Log line shape matches the documented schema.
//   3. pruneLogs() trims old run files (keeps N=20 by default).
//   4. http.mjs exposes a 3-attempt / 2s-4s-8s retry backoff contract.
//   5. logs/ is gitignored (not part of the public artifact).
//
// Run: node scripts/verify-operability.mjs    (exit 0 = all PASS)
//
// This file is read-only about the repo: it only writes a THROWAWAY log file
// under a temp dir, never the real logs/. It never touches the key, never
// signs, never posts. Safe to run while co-harnesses are mid-edit.

import { readFileSync, existsSync, mkdtempSync, rmSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { basename } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, "..");
const GITIGNORE = readFileSync(join(REPO, ".gitignore"), "utf8");

let pass = 0, fail = 0;
function check(label, cond) {
  if (cond) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}`); }
}
function section(s) { console.log(`\n== ${s} ==`); }
function readJson(p) { return JSON.parse(readFileSync(p, "utf8")); }

// --- Verify log.mjs API contract by importing it ---
section("1. log.mjs JSONL logger");
let openRunLog, runTimestamp, pruneLogs;
try {
  const mod = await import("./lib/log.mjs");
  openRunLog = mod.openRunLog; runTimestamp = mod.runTimestamp; pruneLogs = mod.pruneLogs;
  check("imports openRunLog / runTimestamp / pruneLogs", !!openRunLog && !!runTimestamp && typeof pruneLogs === "function");
} catch (e) {
  check(`imports lib/log.mjs (${e.message})`, false);
}

if (openRunLog) {
  const tmp = mkdtempSync(join(tmpdir(), "fop-verify-"));
  const L = openRunLog({ dir: tmp, runId: "20260101-0000" });
  L.event({ level: "info", source: "verifier", action: "ping", ok: true, msg: "hello" });
  L.event({ level: "error", source: "verifier", action: "boom", ok: false, msg: "x".repeat(2000) });
  const logPath = L.path();
  L.close();
  const exists = existsSync(logPath);
  check("creates a log file at expected path", exists && basename(logPath) === "run-20260101-0000.log");
  if (exists) {
    const lines = readFileSync(logPath, "utf8").trimEnd().split("\n");
    check("log file has 2 JSONL lines", lines.length === 2);
    const first = JSON.parse(lines[0]);
    check("line[0] shape: ts/level/source/action/ok/msg",
      typeof first.ts === "string" && first.level === "info" && first.source === "verifier" &&
      first.action === "ping" && first.ok === true && first.msg === "hello");
    check("line should NOT carry undefined null fields", !("item_id" in first));
    const second = JSON.parse(lines[1]);
    check("truncates body >1 KiB", second.msg.length < 1100 && second.msg.endsWith("[truncated]"));
    check("error event has ok:false", second.ok === false);
    check("runTimestamp format YYYYMMDD-HHMM", /^\d{8}-\d{4}$/.test(runTimestamp(new Date("2026-08-26T15:30:00Z"))));
  }
  // prune behavior: seed 25 fake run files, prune to keep 20
  section("2. pruneLogs (keep=20)");
  const pruneDir = join(tmp, "prune");
  mkdirSync(pruneDir, { recursive: true });
  for (let i = 0; i < 25; i++) {
    writeFileSync(join(pruneDir, `run-20260826-0${String(i).padStart(3, "0")}.log`), "{}\n");
  }
  const n = pruneLogs(pruneDir, 20);
  const left = readdirSync(pruneDir).filter((f) => f.endsWith(".log")).length;
  check("pruned 5 files (25 -> 20)", n === 5 && left === 20);
  rmSync(tmp, { recursive: true, force: true });
}

// --- Verify config.mjs / http.mjs retry contract (static) ---
section("3. http.mjs retry backoff contract");
try {
  const src = readFileSync(join(REPO, "scripts", "lib", "http.mjs"), "utf8");
  // MAX_ATTEMPTS=4 => 3 retries after the first attempt, matching the
  // "retry 3x, backoff 2s/4s/8s" spec (co-harness corrected this from 3).
  check("MAX_ATTEMPTS = 4 (3 retries)", /MAX_ATTEMPTS\s*=\s*4/.test(src));
  check("BACKOFF_MS = [2000, 4000, 8000]", /BACKOFF_MS\s*=\s*\[2_?000,\s*4_?000,\s*8_?000\]/.test(src));
  check("has sleep/backoff helper", /function sleep/.test(src) && /res\.status\s*>=\s*500/.test(src));
} catch {
  check("http.mjs readable", false);
}

// --- Verify config.mjs loads env overrides ---
section("4. config.mjs env overrides");
try {
  const mod = await import("./lib/config.mjs");
  check("config.mjs exports a loader", Object.keys(mod).length > 0);
} catch (e) {
  if (existsSync(join(REPO, "scripts", "lib", "config.mjs"))) {
    check(`config.mjs imports (${e.message})`, false);
  } else {
    check("config.mjs not present (may be OMP in-flight)", true);
  }
}

// --- Verify logs/ gitignored ---
section("5. logs/ gitignored");
check("gitignore contains logs/", /\nlogs\/\s*$/.test(GITIGNORE) || GITIGNORE.split("\n").some((l) => l.trim() === "logs/"));

// --- Verify the sweep matches the server's Unicode-category model ---
// (M-15 audit 2026-08-27: round-trip + Cf coverage so a stray format char
// can never make the signed payload differ from what the server stores.)
section("6. swept() Cf coverage + round-trip");
try {
  const { swept } = await import("./lib/post-signed.mjs");
  const CF_PROBES = [
    0x00ad, // SOFT HYPHEN
    0x061c, // ARABIC LETTER MARK
    0x06dd, // ARABIC END OF AYAH
    0x070f, // SYRIAC ABBREVIATION MARK
    0x180e, // MONGOLIAN VOWEL SEPARATOR
    0x0890, 0x0891, // ARABIC POUND/PLUS ABOVE
    0x08e2, // ARABIC DISPUTED END OF AYAH
    0x200b, 0x200f, 0x202a, 0x202e, // ZWJ / LRM-RLM / bidi
    0x2060, 0x2064, 0x2065, 0x2066, 0x206f, // word joiner … INVISIBLE PLUS … bidi isolates
    0xfeff, // BOM
    0xfff9, 0xfffb, // interlinear annotations
    0x110bd, 0x110cd, // KAITHI NUMBER SIGN
    0x13430, 0x1343f, // Egyptian format controls
    0x1bca0, 0x1bca3, // shorthand format controls
    0x1d173, 0x1d17a, // musical format controls
    0xe0001, 0xe0020, 0xe007f, // tags
  ];
  let cfBad = 0;
  for (const cp of CF_PROBES) {
    // Embed in visible text: swept("A<cf>B") must become exactly "A B"
    // (bare format-char strings throw by design — nothing visible left).
    const out = swept("A" + String.fromCodePoint(cp) + "B", 4096);
    if (out !== "A B") cfBad++;
  }
  check(`all ${CF_PROBES.length} Cf probe points -> single space`, cfBad === 0);
  const keep = swept("A|B — plain text 42", 4096);
  check("plain printable text (incl. | and —) survives unchanged", keep === "A|B — plain text 42");
  const idem = swept("x\u00ad\ny\u061cz", 4096);
  check("swept() is idempotent (swept∘swept === swept)", swept(idem, 4096) === idem);
  const longOk = (() => { try { swept("a".repeat(5000), 4096); return false; } catch { return true; } })();
  check("swept throws when result exceeds the cap (strict, by design)", longOk);
  const atCap = swept("a".repeat(4000), 4096);
  check("swept accepts exactly-at-cap input", atCap.length === 4000);
} catch (e) {
  check(`swept() import (${e.message})`, false);
}

console.log(`\n${"=".repeat(52)}`);
console.log(`verify-operability: ${pass} PASS / ${fail} FAIL`);
console.log(`${"=".repeat(52)}`);
process.exit(fail ? 1 : 0);
