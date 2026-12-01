// Encryption for ID numbers and bank details (Aadhaar, PAN, account number).
//
// Current format: "v2:<iv>:<tag>:<ciphertext>" (hex), AES-256-GCM with a key
// derived from ENCRYPTION_KEY. GCM also detects tampering.
//
// Older records were written as "<iv>:<ciphertext>" (AES-256-CBC) with a key
// that fell back to a value published in the repo. decrypt() still reads
// those (trying ENCRYPTION_KEY first, then the old public fallback) so nothing
// breaks before scripts/reencrypt-pii.js has rewritten them in v2.
//
// Unlike the old helpers, failures never fall back to storing or returning the
// plain number: encrypt() throws, decrypt() returns null.
const crypto = require("crypto");

const LEGACY_PUBLIC_KEY = "wheelz_encrypt_key_change_in_prod";
const SALT = "wheelz_salt";
const keyCache = new Map();

function keyFor(secret) {
  if (!keyCache.has(secret)) keyCache.set(secret, crypto.scryptSync(secret, SALT, 32));
  return keyCache.get(secret);
}

function currentSecret() {
  const s = process.env.ENCRYPTION_KEY;
  if (!s) throw new Error("ENCRYPTION_KEY is not set");
  return s;
}

const isEncrypted = (value) => typeof value === "string" && value.includes(":");
const isCurrentFormat = (value) => typeof value === "string" && value.startsWith("v2:");

function encrypt(text) {
  if (text === undefined || text === null || text === "") return text;
  if (isEncrypted(text)) return text; // already encrypted
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFor(currentSecret()), iv);
  const enc = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
  return `v2:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${enc.toString("hex")}`;
}

function decryptLegacy(value, secret) {
  const [ivHex, encHex] = value.split(":");
  const decipher = crypto.createDecipheriv("aes-256-cbc", keyFor(secret), Buffer.from(ivHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(encHex, "hex")), decipher.final()]).toString("utf8");
}

function decrypt(value) {
  if (!value) return value;
  if (!isEncrypted(value)) return null; // a stray plain value is never echoed back
  try {
    if (isCurrentFormat(value)) {
      const [, ivHex, tagHex, encHex] = value.split(":");
      const decipher = crypto.createDecipheriv("aes-256-gcm", keyFor(currentSecret()), Buffer.from(ivHex, "hex"));
      decipher.setAuthTag(Buffer.from(tagHex, "hex"));
      return Buffer.concat([decipher.update(Buffer.from(encHex, "hex")), decipher.final()]).toString("utf8");
    }
    for (const secret of [currentSecret(), LEGACY_PUBLIC_KEY]) {
      try {
        return decryptLegacy(value, secret);
      } catch {
        /* try the next key */
      }
    }
    return null;
  } catch {
    return null;
  }
}

const mask = (plain, visible = 4) => (plain ? `${"•".repeat(Math.max(0, plain.length - visible))}${plain.slice(-visible)}` : null);

module.exports = { encrypt, decrypt, mask, isEncrypted, isCurrentFormat, LEGACY_PUBLIC_KEY };
