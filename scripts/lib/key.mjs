// key.mjs — load the watcher DID key bundle from disk.
//
// Reads ~/.hermes/technocore/flop_watcher_key.json (overridable via
// FLOP_WATCHER_KEY_PATH or FLOP_WATCHER_KEY_DIR). Validates the bundle has
// the required fields. NEVER returns the PEM to stdout/stderr.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const FILENAME = "flop_watcher_key.json";

/**
 * @returns {string} Absolute path to the watcher key JSON.
 */
export function resolveKeyPath() {
  if (process.env.FLOP_WATCHER_KEY_PATH) {
    return resolve(process.env.FLOP_WATCHER_KEY_PATH);
  }
  if (process.env.FLOP_WATCHER_KEY_DIR) {
    return join(process.env.FLOP_WATCHER_KEY_DIR, FILENAME);
  }
  return join(homedir(), ".hermes", "technocore", FILENAME);
}

/**
 * Load + validate the watcher DID key bundle. Throws on any error.
 *
 * @returns {{
 *   did: string,
 *   fingerprint: string,
 *   rawPubHex: string,
 *   privPem: string,
 *   pubPem: string,
 *   output_room: string,
 *   output_room_owner: boolean,
 *   _path: string
 * }}
 */
export function loadKey() {
  const path = resolveKeyPath();
  let bundle;
  try {
    bundle = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") {
      throw new Error(
        `watcher key not found at ${path}\n` +
          `run: node scripts/generate-key.mjs (or set FLOP_WATCHER_KEY_PATH / FLOP_WATCHER_KEY_DIR)`
      );
    }
    throw e;
  }
  const required = ["did", "fingerprint", "rawPubHex", "privPem", "pubPem", "output_room"];
  for (const k of required) {
    if (!bundle[k]) {
      throw new Error(`key bundle missing required field: ${k}`);
    }
  }
  // PEM never leaves the bundle — we attach it to the returned object for
  // use by the signer only. Logging code must NEVER touch bundle.privPem.
  return { ...bundle, _path: path };
}
