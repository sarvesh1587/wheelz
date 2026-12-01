/**
 * One-off: secure data written before the security fixes.
 *
 *   1. Re-encrypts vendors' Aadhaar / PAN / bank account numbers with the new
 *      ENCRYPTION_KEY (older values could be read with a key that was public
 *      in this repo, or were stored in plain text).
 *   2. Encrypts Aadhaar numbers in the KYC collection (stored in plain text).
 *   3. Makes KYC photos on Cloudinary private ("authenticated"), so the old
 *      public URLs stop working.
 *
 * Run it once, after setting ENCRYPTION_KEY (and the Cloudinary keys):
 *   node scripts/secure-existing-data.js            # dry run: counts only
 *   node scripts/secure-existing-data.js --apply    # writes the changes
 *
 * Safe to run more than once: anything already secured is skipped.
 */
require("dotenv").config();
const mongoose = require("mongoose");
const cloudinary = require("cloudinary").v2;
const { encrypt, decrypt, isCurrentFormat, isEncrypted } = require("../utils/piiCrypto");

const APPLY = process.argv.includes("--apply");
const USER_PATHS = [
  "individualDetails.aadharNumber",
  "individualDetails.panNumber",
  "businessDetails.panNumber",
  "bankDetails.accountNumber",
  "vendorDetails.panNumber",
  "vendorDetails.bankAccountNumber",
];
const KYC_FILES = ["drivingLicenseFront", "drivingLicenseBack", "aadhaarFront", "aadhaarBack"];
const get = (o, p) => p.split(".").reduce((x, k) => (x ? x[k] : undefined), o);

// Plain text, or the old format: turn into the current v2 format.
function reencrypt(value) {
  if (!value || isCurrentFormat(value)) return null;
  const plain = isEncrypted(value) ? decrypt(value) : value;
  if (!plain) return { error: "could not decrypt (unknown key)" };
  return { value: encrypt(plain) };
}

async function main() {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set");
  if (!process.env.ENCRYPTION_KEY) throw new Error("Set the new ENCRYPTION_KEY first");
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;
  console.log(APPLY ? "Applying changes…" : "Dry run (add --apply to write):");

  // 1. Users
  let users = 0, fields = 0, failed = 0;
  for await (const u of db.collection("users").find({}, { projection: Object.fromEntries(USER_PATHS.map((p) => [p, 1])) })) {
    const $set = {};
    for (const p of USER_PATHS) {
      const r = reencrypt(get(u, p));
      if (!r) continue;
      if (r.error) { failed++; console.warn(`  user ${u._id} ${p}: ${r.error}`); continue; }
      $set[p] = r.value;
    }
    if (Object.keys($set).length) {
      users++; fields += Object.keys($set).length;
      if (APPLY) await db.collection("users").updateOne({ _id: u._id }, { $set });
    }
  }
  console.log(`Users: ${fields} field(s) on ${users} user(s) ${APPLY ? "re-encrypted" : "to re-encrypt"}; ${failed} unreadable`);

  // 2 + 3. KYC
  const canCloud = process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET;
  if (canCloud) cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
  else console.warn("Cloudinary keys not set: skipping making KYC photos private");

  let numbers = 0, files = 0, fileErrors = 0;
  for await (const k of db.collection("kycs").find({})) {
    const $set = {};
    const r = reencrypt(k.aadhaarNumber);
    if (r && r.value) { $set.aadhaarNumber = r.value; numbers++; }

    if (canCloud) {
      for (const f of KYC_FILES) {
        const m = /res\.cloudinary\.com\/[^/]+\/(image|raw)\/upload\/(?:v\d+\/)?(.+?)(?:\.([a-z0-9]+))?$/i.exec(k[f] || "");
        if (!m) continue; // already private, or not on Cloudinary
        files++;
        if (!APPLY) continue;
        try {
          const res = await cloudinary.uploader.rename(m[2], m[2], { resource_type: m[1], type: "upload", to_type: "authenticated", overwrite: false });
          $set[f] = res.secure_url;
        } catch (err) {
          fileErrors++;
          console.warn(`  kyc ${k._id} ${f}: ${err.message || err.error?.message}`);
        }
      }
    }
    if (APPLY && Object.keys($set).length) await db.collection("kycs").updateOne({ _id: k._id }, { $set });
  }
  console.log(`KYC: ${numbers} Aadhaar number(s) ${APPLY ? "encrypted" : "to encrypt"}; ${files} public photo(s) ${APPLY ? "made private" : "to make private"}${fileErrors ? `, ${fileErrors} failed` : ""}`);

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error("❌", err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
