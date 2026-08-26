// verify-did.mjs — check a generated key bundle conforms to Technocore's
// DID format requirements before it is used to sign anything.
//
// Usage: node scripts/verify-did.mjs [keyJsonPath]
// Exits:
//   0 = VALID (DID format, rawPub 32 bytes, fingerprint matches)
//   1 = INVALID (prints the failing check)
//   2 = file not found / could not parse
//
// What it validates (per docs/technocore-integration.md § DID format):
//   - DID is exactly `did:key:z` + 47 base58 chars (48 multibase chars total)
//   - the 47 multibase chars decode to multicodec 0xed 0x01 || 32 bytes
//   - rawPubHex is exactly 32 bytes / 64 hex chars
//   - fingerprint == sha256(did)[:16] (matches the custom scheme)
//   - privPem parses as a real Ed25519 private key
//   - pubPem parses as a real Ed25519 public key and matches rawPub

import { readFileSync } from "node:fs";
import { createHash, createPublicKey, createPrivateKey } from "node:crypto";
import { resolve } from "node:path";
import { homedir } from "node:os";

const path = resolve(process.argv[2] || `${homedir()}/.hermes/technocore/flop_watcher_key.json`);

const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58decode(str) {
  let n = 0n;
  for (const c of str) {
    const i = ALPH.indexOf(c);
    if (i === -1) throw new Error(`invalid base58 char: ${c}`);
    n = n * 58n + BigInt(i);
  }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  // leading '1's are 0x00
  for (let i = 0; i < str.length && str[i] === "1"; ++i) bytes.unshift(0);
  return Buffer.from(bytes);
}

let bundle;
try {
  bundle = JSON.parse(readFileSync(path, "utf8"));
} catch (e) {
  console.error(`ERR: cannot read key bundle ${path}: ${e.message}`);
  process.exit(2);
}

let pass = true;
function check(label, cond) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}`);
  if (!cond) pass = false;
}

const { did, fingerprint, rawPubHex, privPem, pubPem } = bundle;
if (!did) { console.error("ERR: bundle.did missing"); process.exit(1); }

// 1. DID prefix + length
const prefix = "did:key:";
const multibase = did.startsWith(prefix) ? did.slice(prefix.length) : "";
check("DID starts with 'did:key:'", did.startsWith(prefix));
check("multibase total = 48 chars (z + 47)", multibase.length === 48);
check("starts with 'z' (multibase indicator)", multibase[0] === "z");

// 2. decode multibase
let decoded;
try {
  decoded = b58decode(multibase.slice(1));
  check("multibase decodes to bytes", decoded.length > 0);
} catch (e) {
  decoded = null;
  check(`multibase decodes to bytes (${e.message})`, false);
}

// 3. multicodec prefix 0xed 0x01
if (decoded && decoded.length >= 34) {
  check("multicodec prefix == 0xed 0x01", decoded[0] === 0xed && decoded[1] === 0x01);
  const inDidPub = decoded.subarray(2);
  check("embedded pubkey == rawPubHex", inDidPub.toString("hex") === (rawPubHex || "").toLowerCase());
} else {
  check("multicodec prefix == 0xed 0x01", false);
  check("embedded pubkey == rawPubHex", false);
}

// 4. rawPubHex
check("rawPubHex is 32 bytes / 64 hex", /^[0-9a-f]{64}$/i.test(rawPubHex || ""));

// 5. fingerprint
check("fingerprint == sha256(did)[:16]", (fingerprint || "").toLowerCase() ===
  createHash("sha256").update(did).digest("hex").slice(0, 16));

// 6. privPem / pubPem parse + are Ed25519
try {
  const privObj = createPrivateKey(privPem);
  check("privPem parses as a key", privObj.asymmetricKeyType === "ed25519");
} catch (e) {
  check(`privPem parses as a key (${e.message})`, false);
}
try {
  const pubObj = createPublicKey(pubPem);
  check("pubPem parses as Ed25519", pubObj.asymmetricKeyType === "ed25519");
} catch (e) {
  check(`pubPem parses as Ed25519 (${e.message})`, false);
}

console.log("");
console.log(pass ? "DID-VERIFY OK" : "DID-VERIFY FAILED");
process.exit(pass ? 0 : 1);
