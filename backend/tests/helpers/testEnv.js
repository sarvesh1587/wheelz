// Runs before every test file, before any app code loads (jest "setupFiles").
//
// app.js loads backend/.env with dotenv, so without this the tests would pick
// up real credentials from a developer's .env and send real emails, call
// Gemini or upload to Cloudinary. dotenv never overrides a variable that is
// already set, so setting these to "" keeps the .env values out.
process.env.NODE_ENV = "test";

const EXTERNAL = [
  // Email (Gmail API and SMTP)
  "GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN",
  "EMAIL_HOST", "EMAIL_PORT", "EMAIL_USER", "EMAIL_PASS", "EMAIL_FROM",
  // AI
  "GEMINI_API_KEY",
  // File uploads
  "CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET",
  // The real database: tests use their own (in-memory or MONGO_TEST_URI)
  "MONGO_URI",
];
for (const key of EXTERNAL) process.env[key] = "";

// Razorpay is faked in tests/helpers/fakeRazorpay.js; these test values keep
// the real keys from .env out of signature checks.
process.env.RAZORPAY_KEY_ID = "rzp_test_key";
process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test";
