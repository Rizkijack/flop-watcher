// format.mjs — single-line summary formatter.
//
// Field delimiter is `||` (double pipe).
//   - Printable ASCII: never in any swept Unicode category
//     ({Cc, Cf, Cs, Co, Zl, Zp} only — see lib/post-signed.mjs isSwept()),
//     so the server's clean_text leaves the delimiter untouched.
//   - Extremely rare in tweet text; if it does appear in a field value,
//     the per-field scrub below replaces it with ` | ` before joining.
//   - Trivial to split: `line.split("||")` yields exactly 4 fields.
//
// Outer shape:
//   [SRC:<source>] <author>: <text>||url=<url>||ts=<iso8601>||src_id=<item_id>
//
// All field values are pre-scrubbed of newlines, control chars, and the
// delimiter itself, then `swept()` is applied so the output is byte-
// identical to what the server stores after its own sweep — required
// for the signature payload to verify.

import { swept, MAX_TEXT_CHARS } from "./post-signed.mjs";

const DELIM = "||";
const TEXT_SLICE = 160;

/**
 * @typedef {import("./scan-ctx.mjs").RawItem} RawItem
 */

/**
 * Scrub a field value: strip newlines, control chars, the field delimiter,
 * collapse runs of whitespace. Trims ends. Result is sweep-safe (no char
 * the server would replace with a space).
 *
 * @param {string} s
 * @returns {string}
 */
function scrub(s) {
  if (s == null) return "";
  return String(s)
    .replace(/[\r\n\t\x00-\x1f\x7f-\x9f]/g, " ")  // control chars
    .replace(/\|\|/g, " | ")                          // field delimiter
    .replace(/\s+/g, " ")                            // collapse whitespace
    .trim();
}

/**
 * Format a RawItem into a single-line summary suitable for Technocore
 * signed-write. Result is ≤ MAX_TEXT_CHARS, swept (server-clean), and
 * uses `||` as the inner field delimiter.
 *
 * @param {RawItem} item
 * @returns {string}
 */
export function formatSummary(item) {
  if (!item || !item.source || !item.item_id) {
    throw new Error("formatSummary: item missing source/item_id");
  }
  const author = scrub(item.author) || "unknown";
  const text = scrub(item.text).slice(0, TEXT_SLICE);
  const url = scrub(item.url);
  const ts = scrub(item.ts) || new Date().toISOString();

  const line =
    `[SRC:${scrub(item.source)}] ${author}: ${text}` +
    `${DELIM}url=${url}` +
    `${DELIM}ts=${ts}` +
    `${DELIM}src_id=${scrub(item.item_id)}`;

  // Apply the server's single-line sweep so our input is byte-identical
  // to what the server stores. This is the invariant required for the
  // signature payload to verify: the signed bytes must match the stored
  // bytes. Then hard-truncate to the server limit. Sweep with an
  // effectively unbounded limit so a long line never throws; the slice
  // below enforces the cap unconditionally.
  const cleaned = swept(line, Infinity);
  return cleaned.slice(0, MAX_TEXT_CHARS);
}

/**
 * Parse a single-line summary back into its 4 fields. Returns null if the
 * line doesn't match the expected shape. Used by the M4 peer-verify script
 * and by anything that needs to read the structured data.
 *
 * @param {string} line
 * @returns {{source: string, author: string, text: string, url: string, ts: string, src_id: string} | null}
 */
export function parseSummary(line) {
  if (typeof line !== "string" || !line) return null;
  const parts = line.split(DELIM);
  if (parts.length !== 4) return null;

  // Field 0: [SRC:<source>] <author>: <text>
  // M-1 audit fix: authors can be DIDs ("did:key:z6Mk…"), which contain
  // colons — `([^:]+)` would truncate them to "did". Split at the FIRST
  // ": " after the [SRC:...] prefix instead; authors never contain ": ".
  const head = parts[0];
  const srcMatch = head.match(/^\[SRC:([^\]]+)\]\s+(.*)$/);
  if (!srcMatch) return null;
  const [, source, authorText] = srcMatch;
  const sep = authorText.indexOf(": ");
  if (sep === -1) return null;
  const author = authorText.slice(0, sep).trim();
  if (author === "") return null; // "[SRC:x] : text" is malformed, not a valid line
  const text = authorText.slice(sep + 2).trim();

  // Fields 1–3: key=value
  const urlMatch = parts[1].match(/^url=(.*)$/);
  const tsMatch = parts[2].match(/^ts=(.*)$/);
  const idMatch = parts[3].match(/^src_id=(.*)$/);
  if (!urlMatch || !tsMatch || !idMatch) return null;

  return {
    source,
    author: author.trim(),
    text: text.trim(),
    url: urlMatch[1],
    ts: tsMatch[1],
    src_id: idMatch[1],
  };
}

export const FIELD_DELIMITER = DELIM;
