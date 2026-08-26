// generate-key.mjs — one-shot Ed25519 keypair mint for the watcher DID.
//
// USAGE:
//   node scripts/generate-key.mjs
//   FLOP_WATCHER_KEY_PATH=... node scripts/generate-key.mjs
//   FLOP_WATCHER_KEY_DIR=...  node scripts/generate-key.mjs
//
// Output: ~/.hermes/technocore/flop_watcher_key.json (or the override dir).
// Refuses to overwrite an existing key (re-init = permanent identity loss).
// Prints only did + fingerprint + path to stdout. NEVER prints the PEM.
//
// Reuses scripts/lib/base58.mjs (same encoder as the watcher's other tools)
// and the key-path resolution scheme shared with lib/key.mjs.

import { generateKeyPairSync, createHash } from "node:crypto";
import { writeFileSync, mkdirSync, openSync, closeSync, existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { b58encode } from "./lib/base58.mjs";

const FILENAME = "flop_watcher_key.json";

function outPath() {
  if (process.env.FLOP_WATCHER_KEY_PATH) {
    return resolve(process.env.FLOP_WATCHER_KEY_PATH);
  }
  const dir =
    process.env.FLOP_WATCHER_KEY_DIR || join(homedir(), ".hermes", "technocore");
  return join(dir, FILENAME);
}

const target = outPath();

// CO-OWNER GUARD (3-harness policy). Refuse to run unless the operator
// has placed a `.genlock` marker in the same directory as the key file.
// Sub-agent / co-harness regenerations are denied by default to prevent
// silent identity churn (the 2026-08-26 incident: 3 harnesses raced on
// the same shared key file, lost the first watcher DID).
//
// Bypass: set FLOP_WATCHER_ALLOW_GENERATE=1 in env. Operator-only.
const dir = resolve(target, "..");
const lockPath = join(dir, ".genlock");
if (!existsSync(lockPath) && !process.env.FLOP_WATCHER_ALLOW_GENERATE) {
  console.error(
    `refusing to run without operator lock: ${lockPath}\n` +
    `a sub-agent / co-harness may not regenerate the watcher key.\n` +
    `operator path:\n` +
    `  bash scripts/lock-key.sh                 # create .genlock in the key dir\n` +
    `or one-off:\n` +
    `  FLOP_WATCHER_ALLOW_GENERATE=1 node scripts/generate-key.mjs`
  );
  process.exit(4);
}

// Create the key directory BEFORE acquiring the wx fd. Doing this after
// openSync('wx') broke fresh-host bootstrap: when the key dir does not yet
// exist, openSync throws ENOENT which the catch below mis-reports as
// "refusing to overwrite existing key". (Audit finding — generate-key ENOENT.)
mkdirSync(resolve(target, ".."), { recursive: true });

// ATOMIC guard: the 'wx' flag makes openSync fail if target already exists.
// Closes the TOCTOU race that lost the first watcher DID on 2026-08-26.
// Mode 0o600 (owner rw only): the bundle contains privPem — without an
// explicit mode, openSync uses 0666&~umask, i.e. world-readable on POSIX
// until lock-key.sh runs. H-10 audit fix.
let fd;
try {
  fd = openSync(target, "wx", 0o600);
} catch (e) {
  console.error(
    `refusing to overwrite existing key: ${target}\n` +
      `(${e.code}) re-init is a permanent identity loss; see docs/security-model.md.`
  );
  process.exit(3);
}

// Guard the keypair generation so a throw cannot leave a leaked fd + an
// empty key file that would block every subsequent 'wx' run.
let bundle;
let did, fp;   // hoisted: referenced below for the public stdout block
try {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pubDer = publicKey.export({ type: "spki", format: "der" });
  // SPKI wraps the 32-byte raw pubkey with a 12-byte ASN.1 header. Strip it.
  const rawPub = pubDer.subarray(pubDer.length - 32);

  // did:key:z<base58btc(multicodec 0xed 0x01 || raw32)>
  did =
    "did:key:z" + b58encode(Buffer.concat([Buffer.from([0xed, 0x01]), rawPub]));
  fp = createHash("sha256").update(did).digest("hex").slice(0, 16);

  bundle = {
    did,
    fingerprint: fp,
    rawPubHex: rawPub.toString("hex"),
    privPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    pubPem: publicKey.export({ type: "spki", format: "pem" }),
    output_room: "lobby", // interim writable room; long-term target p-021c1e49126c1382 (blocked by server room cap)
    output_room_owner: true,
    created_at: new Date().toISOString(),
  };
} catch (e) {
  // Clean up the half-written empty file + close the fd so the next run
  // can actually mint a fresh key instead of seeing a phantom "exists".
  if (fd) { try { closeSync(fd); } catch (_) {} }
  try { unlinkSync(target); } catch (_) {}
  console.error(`keypair generation failed: ${e.message}`);
  process.exit(4);
}

// fd was acquired with O_EXCL earlier (wx); write + close atomically.
writeFileSync(fd, JSON.stringify(bundle, null, 2));
fd && closeSync(fd);

// Stdout: 3 lines. did + fp are PUBLIC. Never include PEM.
process.stdout.write(`wrote ${target}\n`);
process.stdout.write(`did: ${did}\n`);
process.stdout.write(`fp:  ${fp}\n`);
