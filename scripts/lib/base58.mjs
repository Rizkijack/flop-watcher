// base58.mjs — base58btc encoder/decoder for did:key multibase form.
// Pure functions; no I/O, no deps. Node 18+ ESM.
//
// Usage:
//   import { b58encode, b58decode } from "./base58.mjs";
//   b58encode(Buffer.from([0x00, 0x01]))   // => "12"
//   b58decode("12")                        // => Buffer [0x00, 0x01]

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

/**
 * Decode a base58btc string back to bytes.
 * Throws on invalid characters. Preserves leading zero-bytes.
 *
 * @param {string} str
 * @returns {Buffer}
 */
export function b58decode(str) {
  let n = 0n;
  for (const c of str) {
    const i = ALPH.indexOf(c);
    if (i === -1) throw new Error(`invalid base58 char: ${c}`);
    n = n * 58n + BigInt(i);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (let i = 0; i < str.length && str[i] === "1"; ++i) bytes.unshift(0);
  return Buffer.from(bytes);
}
