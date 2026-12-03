const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { OAuth2Client } = require("google-auth-library");
const User = require("../models/User");
const sendEmail = require("../services/emailService");
const notify = require("../services/notify");
const { siteUrl } = require("../utils/siteUrl");
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const sendTokenResponse = (user, statusCode, res) => {
  const token = user.getSignedJwtToken();
  user.password = undefined;
  res.status(statusCode).json({
    success: true,
    token,
    user: {
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      avatar: user.avatar,
      phone: user.phone,
      preferences: user.preferences,
      wishlist: user.wishlist,
    },
  });
};

exports.register = async (req, res) => {
  try {
    const { name, email, phone, password } = req.body;
    if (!name || !email || !password) {
      return res
        .status(400)
        .json({
          success: false,
          message: "Name, email and password are required",
        });
    }
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res
        .status(400)
        .json({ success: false, message: "User already exists" });
    }
    const user = await User.create({
      name,
      email,
      phone: phone || "",
      password,
      role: "customer",
    });

    notify.welcome(user);

    sendTokenResponse(user, 201, res);
  } catch (error) {
    if (error.code === 11000)
      return res
        .status(400)
        .json({ success: false, message: "Email already registered" });
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password)
      return res
        .status(400)
        .json({ success: false, message: "Email and password required" });
    const user = await User.findOne({ email: String(email).toLowerCase().trim() }).select("+password");
    if (!user)
      return res.status(401).json({ success: false, message: "Invalid email or password" });
    // 5 wrong passwords lock the account for 15 minutes (User.recordFailedLogin).
    if (user.isLocked()) {
      const minutes = Math.ceil((new Date(user.lockedUntil) - Date.now()) / 60000);
      return res.status(423).json({ success: false, message: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}, or reset your password.` });
    }
    if (!(await user.matchPassword(password))) {
      await user.recordFailedLogin();
      const left = Math.max(0, 5 - user.failedLoginAttempts);
      return res.status(401).json({
        success: false,
        message: user.isLocked()
          ? "Too many wrong passwords. Your account is locked for 15 minutes."
          : `Invalid email or password${left <= 2 ? ` (${left} attempt${left === 1 ? "" : "s"} left)` : ""}`,
      });
    }
    if (!user.isActive)
      return res
        .status(403)
        .json({ success: false, message: "Account deactivated" });
    user.lastLoginIp = req.ip;
    await user.resetLoginAttempts(); // also sets lastLogin
    sendTokenResponse(user, 200, res);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Finds or creates the account for a verified Google sign-in.
async function googleUser({ email, name, picture }) {
  let user = await User.findOne({ email });
  if (!user) {
    user = await User.create({
      name: name || email.split("@")[0],
      email,
      password: crypto.randomBytes(24).toString("hex"),
      role: "customer",
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      avatar: picture || "",
    });
    notify.welcome(user);
  }
  return user;
}

exports.googleLogin = async (req, res) => {
  try {
    const { credential } = req.body;
    if (!credential)
      return res
        .status(400)
        .json({ success: false, message: "Google credential required" });
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const user = await googleUser(ticket.getPayload());
    if (!user.isActive)
      return res.status(403).json({ success: false, message: "Account deactivated" });
    user.lastLogin = new Date();
    await user.save({ validateBeforeSave: false });
    sendTokenResponse(user, 200, res);
  } catch (error) {
    res.status(500).json({ success: false, message: "Google login failed" });
  }
};

// ─── Google sign-in for the mobile app ──────────────────────────────────────
// The app can't show Google's web button, so it opens this flow in the
// phone's browser:
//   1. GET  /auth/google/app?return=<app link>&challenge=<sha256(verifier)>
//      → redirects to Google (same web client as the website).
//   2. Google POSTs the ID token to /auth/google/app/callback. We verify it,
//      make a one-time code (2 minutes) and send the browser back to the app.
//   3. The app POSTs { code, verifier } to /auth/google/app/exchange and gets
//      the usual { token, user }. Only the app that started the flow knows
//      the verifier, so another app catching the link can't use the code.
const APP_RETURN = /^(exp|exps|wheelz):\/\/[^\s<>"']+$/;
const DEV_RETURN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s<>"']*$/;
const appCodes = new Map(); // code -> { userId, challenge, exp }
const appCodeByChallenge = new Map(); // challenge -> code, for an app whose browser never came back
const sign = (data) => crypto.createHmac("sha256", process.env.JWT_SECRET || "dev").update(data).digest("base64url");
const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const serverBase = (req) => (process.env.API_PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
const dropCode = (code) => {
  const entry = code && appCodes.get(code);
  if (entry) appCodeByChallenge.delete(entry.challenge);
  appCodes.delete(code);
};
const okReturn = (r) => APP_RETURN.test(r) || (process.env.NODE_ENV !== "production" && DEV_RETURN.test(r));

// Chrome on Android hands a link to an app only as intent://…#Intent;scheme=…;end.
// No package= on purpose: with one, a phone where the app can't take the link
// gets sent to the Play Store ("Item not found") instead of staying here.
function androidIntent(url) {
  const m = /^(exp|exps|wheelz):\/\/(.*)$/.exec(url);
  return m ? `intent://${m[2]}#Intent;scheme=${m[1]};end` : url;
}

function backToApp(req, res, returnUrl, params, reason = "") {
  const url = `${returnUrl}${returnUrl.includes("?") ? "&" : "?"}${new URLSearchParams(params)}`;
  const android = /Android/i.test(req.get("user-agent") || "");
  const link = android ? androidIntent(url) : url;
  const nonce = crypto.randomBytes(12).toString("base64");
  const safe = link.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const ok = !params.error;
  const message = ok
    ? "You're signed in. Close this page (tap ✕ at the top) and the Wheelz app will open logged in."
    : "Google sign-in didn't finish. Close this page and try again in the app.";
  res
    .set("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'`)
    .set("Cache-Control", "no-store")
    .type("html")
    .send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wheelz</title></head>
<body style="margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;background:#0b0b0c;color:#f2efe8;font-family:system-ui,sans-serif;text-align:center;padding:24px">
<div style="font-size:26px;font-weight:800">Wheelz<span style="color:#f59e0b">.</span></div>
${ok ? '<div style="width:56px;height:56px;border-radius:50%;background:#f59e0b;color:#0b0b0c;font-size:30px;line-height:56px;font-weight:800">✓</div>' : ""}
<p style="margin:0;max-width:320px;line-height:1.6;font-size:17px">${message}</p>
<a href="${safe}" style="color:#f2efe8;opacity:.6;font-size:14px;text-decoration:underline">Open Wheelz app</a>
${reason ? `<p style="margin:0;max-width:320px;opacity:.45;font-size:12px;font-family:monospace">Details: ${reason.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>` : ""}
<script nonce="${nonce}">location.replace(${JSON.stringify(url)});</script></body></html>`);
}

exports.googleAppStart = (req, res) => {
  const ret = String(req.query.return || "");
  const challenge = String(req.query.challenge || "");
  if (!process.env.GOOGLE_CLIENT_ID) return res.status(503).send("Google sign-in is not set up on the server.");
  if (!okReturn(ret) || !/^[a-f0-9]{64}$/.test(challenge)) return res.status(400).send("Invalid sign-in link. Go back to the app and try again.");
  const nonce = crypto.randomBytes(16).toString("hex");
  const payload = Buffer.from(JSON.stringify({ r: ret, c: challenge, n: nonce, t: Date.now() })).toString("base64url");
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${serverBase(req)}/api/auth/google/app/callback`,
    response_type: "id_token",
    response_mode: "form_post",
    scope: "openid email profile",
    nonce,
    state: `${payload}.${sign(payload)}`,
    prompt: "select_account",
  });
  res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${q}`);
};

exports.googleAppCallback = async (req, res) => {
  const [payload, mac] = String(req.body?.state || "").split(".");
  let state;
  try {
    if (!payload || !mac || sign(payload) !== mac) throw new Error("bad state");
    state = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (Date.now() - state.t > 10 * 60 * 1000 || !okReturn(state.r)) throw new Error("expired");
  } catch {
    return res.status(400).send("This sign-in link has expired. Go back to the app and try again.");
  }
  // Each failure carries a short reason that the page shows in small print,
  // so a screenshot tells us what went wrong.
  const fail = (error, reason) => {
    console.log("Google app sign-in failed:", reason);
    return backToApp(req, res, state.r, { error }, reason);
  };
  try {
    if (req.body.error) return fail(req.body.error === "access_denied" ? "cancelled" : "google", `google said ${String(req.body.error).slice(0, 60)}`);
    if (!req.body.id_token) return fail("google", "no id_token in Google's answer");
    let info;
    try {
      const ticket = await googleClient.verifyIdToken({ idToken: req.body.id_token, audience: process.env.GOOGLE_CLIENT_ID });
      info = ticket.getPayload();
    } catch (err) {
      return fail("google", `token check: ${String(err.message).slice(0, 120)}`);
    }
    if (info.nonce !== state.n) return fail("google", "nonce mismatch");
    if (!info.email || info.email_verified === false) return fail("google", "email not verified");
    const user = await googleUser(info);
    if (!user.isActive) return fail("deactivated", "account deactivated");
    const now = Date.now();
    for (const [k, v] of appCodes) if (v.exp < now) dropCode(k);
    const code = crypto.randomBytes(24).toString("base64url");
    dropCode(appCodeByChallenge.get(state.c));
    appCodes.set(code, { userId: String(user._id), challenge: state.c, exp: now + 2 * 60 * 1000 });
    appCodeByChallenge.set(state.c, code);
    return backToApp(req, res, state.r, { code });
  } catch (err) {
    return fail("google", `server: ${String(err.message).slice(0, 120)}`);
  }
};

exports.googleAppExchange = async (req, res) => {
  try {
    const { verifier } = req.body || {};
    // Normally the browser hands the app a code. If the phone's browser
    // couldn't open the app, the app comes back with just its verifier.
    const code = String(req.body?.code || appCodeByChallenge.get(sha256(verifier || "")) || "");
    if (!req.body?.code && !appCodes.has(code))
      return res.status(404).json({ success: false, pending: true, message: "Google sign-in wasn't finished." });
    const entry = appCodes.get(code);
    dropCode(code); // one use only
    if (!entry || entry.exp < Date.now() || sha256(verifier || "") !== entry.challenge)
      return res.status(400).json({ success: false, message: "Google sign-in expired. Please try again." });
    const user = await User.findById(entry.userId);
    if (!user || !user.isActive) return res.status(403).json({ success: false, message: "Account deactivated" });
    user.lastLogin = new Date();
    await user.save({ validateBeforeSave: false });
    sendTokenResponse(user, 200, res);
  } catch (err) {
    res.status(500).json({ success: false, message: "Google login failed" });
  }
};

exports.getMe = async (req, res) => {
  const user = await User.findById(req.user._id).populate(
    "wishlist",
    "name images basePrice category",
  );
  res.json({ success: true, user });
};

exports.updateProfile = async (req, res) => {
  const allowed = [
    "name",
    "phone",
    "address",
    "preferences",
    "notifications",
    "avatar",
  ];
  const updates = {};
  allowed.forEach((f) => {
    if (req.body[f] !== undefined) updates[f] = req.body[f];
  });
  const user = await User.findByIdAndUpdate(req.user._id, updates, {
    new: true,
    runValidators: true,
  });
  res.json({ success: true, user });
};

exports.changePassword = async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const user = await User.findById(req.user._id).select("+password");
  if (!(await user.matchPassword(currentPassword)))
    return res
      .status(401)
      .json({ success: false, message: "Current password incorrect" });
  user.password = newPassword;
  user.passwordChangedAt = new Date();
  await user.save();
  // Older tokens (other devices, a stolen one) stop working; this device gets a new one.
  res.json({ success: true, message: "Password updated", token: user.getSignedJwtToken() });
};

exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email)
      return res
        .status(400)
        .json({ success: false, message: "Email required" });
    const user = await User.findOne({ email });
    if (!user)
      return res
        .status(200)
        .json({
          success: true,
          message: "If that email exists, a reset link has been sent.",
        });
    const resetToken = user.createPasswordResetToken();
    await user.save({ validateBeforeSave: false });
    const resetURL = `${siteUrl()}/reset-password/${resetToken}`;

    sendEmail({
      to: user.email,
      subject: "🔑 Wheelz Password Reset",
      html: `<h2>Reset Your Password</h2><p>Click below to reset:</p><a href="${resetURL}" style="background:#f59e0b;color:#000;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;">Reset Password</a><p>Link valid for 10 minutes.</p>`,
    }).catch((err) => console.log("Reset email failed:", err.message));

    res.json({
      success: true,
      message: "If that email exists, a reset link has been sent.",
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.resetPassword = async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;
    if (!password || password.length < 8)
      return res
        .status(400)
        .json({
          success: false,
          message: "Password must be at least 8 characters",
        });
    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");
    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: Date.now() },
    });
    if (!user)
      return res
        .status(400)
        .json({ success: false, message: "Invalid or expired token" });
    user.password = password;
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    user.passwordChangedAt = new Date(); // signs out every existing session
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    await user.save();
    res.json({ success: true, message: "Password reset successful!" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// DELETE /auth/me — the user deletes their own account (Google Play requires
// this in the app). Personal data and KYC documents are removed; bookings and
// payments stay, linked to an anonymous account, for tax and dispute records.
exports.deleteAccount = async (req, res) => {
  try {
    const { Booking } = require("../models/Booking");
    const KYC = require("../models/KYC");
    const { TripShare, TripRequest } = require("../models/TripShare");
    const Notification = require("../models/Notification");

    const user = await User.findById(req.user._id).select("+password");
    if (!user) return res.status(404).json({ success: false, message: "Account not found" });

    // Password check; accounts made with Google don't know theirs, so they confirm by typing DELETE.
    const { password, confirm } = req.body || {};
    const ok = password ? await user.matchPassword(String(password)) : Boolean(user.googleId) && confirm === "DELETE";
    if (!ok) return res.status(401).json({ success: false, message: password ? "Password is incorrect" : "Enter your password to confirm" });

    if (user.role !== "customer")
      return res.status(403).json({ success: false, message: "Vendor and admin accounts are closed by our team. Please contact support." });

    const openBooking = await Booking.exists({
      user: user._id,
      $or: [{ status: { $in: ["confirmed", "active"] } }, { status: "pending", paymentStatus: "paid" }],
    });
    if (openBooking)
      return res.status(409).json({ success: false, message: "You have an upcoming or active booking. Finish or cancel it first." });

    const [drivingTrip, paidSeat] = await Promise.all([
      TripShare.exists({ driver: user._id, status: { $in: ["active", "full"] } }),
      TripRequest.exists({ passenger: user._id, status: "approved", paymentStatus: { $in: ["paid", "held"] } }),
    ]);
    if (drivingTrip || paidSeat)
      return res.status(409).json({ success: false, message: "You have an upcoming shared ride. Complete or cancel it first." });

    // KYC photos are private Cloudinary files; remove them too (best effort).
    const kyc = await KYC.findOne({ user: user._id }).lean();
    if (kyc) {
      const cloudinary = require("cloudinary").v2;
      const files = ["drivingLicenseFront", "drivingLicenseBack", "aadhaarFront", "aadhaarBack"].map((f) => kyc[f]).filter(Boolean);
      await Promise.all(
        files.map((url) => {
          const m = /\/(wheelz-kyc\/[^/.]+)(?:\.\w+)?$/.exec(String(url));
          return m ? cloudinary.uploader.destroy(m[1], { type: "authenticated", invalidate: true }).catch(() => null) : null;
        }),
      );
      await KYC.deleteOne({ _id: kyc._id });
    }

    // Unpaid requests and pending bookings no longer make sense.
    await Promise.all([
      TripRequest.updateMany({ passenger: user._id, status: { $in: ["pending", "approved"] } }, { status: "cancelled", cancellationReason: "Account deleted" }),
      Booking.updateMany({ user: user._id, status: "pending", paymentStatus: { $ne: "paid" } }, { status: "cancelled", cancellationReason: "Account deleted", cancelledAt: new Date() }),
      Notification.deleteMany({ userId: user._id }),
    ]);

    const anon = `deleted-${user._id}@deleted.wheelz.invalid`;
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          name: "Deleted user",
          email: anon,
          password: await require("bcryptjs").hash(crypto.randomBytes(32).toString("hex"), 12),
          phone: "",
          avatar: "",
          address: {},
          wishlist: [],
          googleId: null,
          isActive: false,
          kycStatus: "not_submitted",
          isKycVerified: false,
          passwordChangedAt: new Date(), // signs out every device
          deletedAt: new Date(),
        },
      },
      { strict: false },
    );
    res.json({ success: true, message: "Your account has been deleted" });
  } catch (err) {
    console.error("Delete account error:", err);
    res.status(500).json({ success: false, message: "Could not delete the account" });
  }
};
