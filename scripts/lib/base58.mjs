// base58.mjs — base58btc encoder for did:key multibase form.
// Pure function; no I/O, no deps. Node 18+ ESM.
//
// Usage:
//   import { b58encode } from "./base58.mjs";
//   b58encode(Buffer.from([0x00, 0x01]))   // => "12"

const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * Encode a byte buffer as base58btc (Bitcoin alphabet).
 * Preserves leading zero-bytes: each 0x00 maps to a leading '1'.
 * Empty input returns "".
 *
 * @param {Buffer | Uint8Array} buf
 * @returns {string}
 */
export function b58encode(buf) {
  if (buf.length === 0) return "";
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) {
    s = ALPH[Number(n % 58n)] + s;
    n = n / 58n;
  }
  for (const b of buf) {
    if (b === 0) s = "1" + s;
    else break;
  }
  return s;
}
