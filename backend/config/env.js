// Environment checks, run once at boot (server.js). In production a missing
// secret stops the server instead of silently falling back to a value that
// is written in this public repo. In development and tests, throwaway local
// values are filled in with a warning.
const REQUIRED_IN_PRODUCTION = ["MONGO_URI", "JWT_SECRET", "ENCRYPTION_KEY"];

// Features that switch themselves off (with a warning) when these are unset.
const OPTIONAL = {
  RAZORPAY_KEY_ID: "online payments",
  RAZORPAY_KEY_SECRET: "online payments",
  RAZORPAY_WEBHOOK_SECRET: "payment confirmation when the customer closes the tab",
  GOOGLE_CLIENT_ID: "Google sign-in",
  GEMINI_API_KEY: "AI answers (falls back to canned replies)",
  CLOUDINARY_CLOUD_NAME: "KYC and handover photo uploads",
  CLOUDINARY_API_KEY: "KYC and handover photo uploads",
  CLOUDINARY_API_SECRET: "KYC and handover photo uploads",
  CORS_ORIGINS: "locking the API to your frontend's domain (all origins allowed until set)",
};

// Values that were hard-coded in older versions of the code. Using one of
// them in production is as good as having no secret.
const KNOWN_PUBLIC_VALUES = ["wheelz_secret", "wheelz_super_secret_change_in_production", "wheelz_encrypt_key_change_in_prod", "your_super_secret_jwt_key"];

const isProduction = () => process.env.NODE_ENV === "production";

function checkEnv({ exitOnError = true } = {}) {
  const problems = [];
  if (isProduction()) {
    for (const key of REQUIRED_IN_PRODUCTION) {
      const value = process.env[key];
      if (!value) problems.push(`${key} is not set`);
      else if (KNOWN_PUBLIC_VALUES.includes(value)) problems.push(`${key} uses a value that is published in the repo`);
    }
    for (const key of ["JWT_SECRET", "ENCRYPTION_KEY"]) {
      const value = process.env[key];
      if (value && value.length < 32) problems.push(`${key} must be at least 32 characters`);
    }
  } else {
    for (const key of ["JWT_SECRET", "ENCRYPTION_KEY"]) {
      if (!process.env[key]) {
        process.env[key] = `dev-only-${key.toLowerCase()}-not-for-production`;
        if (process.env.NODE_ENV !== "test") console.warn(`⚠️ ${key} not set; using a development-only value`);
      }
    }
  }

  const missing = Object.entries(OPTIONAL).filter(([k]) => !process.env[k]);
  if (missing.length && process.env.NODE_ENV !== "test") {
    const byFeature = {};
    missing.forEach(([k, feature]) => (byFeature[feature] = [...(byFeature[feature] || []), k]));
    Object.entries(byFeature).forEach(([feature, keys]) => console.warn(`⚠️ ${keys.join(", ")} not set: ${feature} is off`));
  }

  if (problems.length) {
    const msg = `❌ Refusing to start:\n  - ${problems.join("\n  - ")}\nSee backend/.env.example.`;
    if (exitOnError) {
      console.error(msg);
      process.exit(1);
    }
    throw new Error(msg);
  }
}

function jwtSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error("JWT_SECRET is not set");
  return s;
}

module.exports = { checkEnv, jwtSecret, isProduction, REQUIRED_IN_PRODUCTION, OPTIONAL };
