// digest.mjs — operator chat digest formatter.
//
// Per docs/workflow.md § 8 and docs/operations.md § "Run modes":
//   - Run produces 0..N published items.
//   - If N >= 1, emit a single-line JSON to stdout (cron contract) with
//     published count + first item id + the watcher's DID. The cron layer
//     forwards this as a chat message via deliver='origin'.
//   - If N == 0, emit nothing (silent cron = no news = no noise).
//
// The digest must fit on ONE line (multi-line breaks Hermes' cron parser).

/**
 * @typedef {Object} DigestItem
 * @property {string} source
 * @property {string} item_id
 * @property {string} author
 * @property {number} seq
 * @property {string} url
 */

/**
 * @typedef {Object} DigestInput
 * @property {string} did         Watcher DID (public).
 * @property {string} room        Output room.
 * @property {DigestItem[]} items  Published items in this run.
 */

/**
 * @typedef {Object} DigestOutput
 * @property {string|null} chatLine  Single-line JSON for cron stdout, or null
 *                                   if nothing was published (silent run).
 * @property {string} humanSummary   Multi-line human-readable summary for
 *                                   stderr / log files.
 */

/**
 * Format the operator chat digest + human-readable summary.
 *
 * @param {DigestInput} input
 * @returns {DigestOutput}
 */
export function formatDigest(input) {
  const { did, room, items } = input;
  if (!Array.isArray(items)) {
    throw new Error("formatDigest: items must be an array");
  }

  if (items.length === 0) {
    return { chatLine: null, humanSummary: "(no items published)" };
  }

  const first = items[0];
  const humanSummary =
    `flop-watcher published ${items.length} item(s) to ${room}\n` +
    items
      .map(
        (it) =>
          `  - [${it.source}] seq=${it.seq} ${it.author} ${it.item_id}` +
          (it.url ? ` ${it.url}` : "")
      )
      .join("\n") +
    `\ndid: ${did}`;

  // Single-line JSON. The cron layer parses this and forwards as a chat
  // message. Keep it short and ASCII-clean.
  const chatLine = JSON.stringify({
    type: "flop-watcher-digest",
    did,
    room,
    count: items.length,
    first: {
      source: first.source,
      item_id: first.item_id,
      seq: first.seq,
    },
  });

  return { chatLine, humanSummary };
}
