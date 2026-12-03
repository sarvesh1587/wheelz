// Mobile Google sign-in: start → Google callback → one-time code → exchange.
const crypto = require("crypto");
const request = require("supertest");

let mockNonce = null;
let mockEmail = "gina@example.com";
jest.mock("google-auth-library", () => ({
  OAuth2Client: class {
    async verifyIdToken({ idToken }) {
      if (idToken !== "good-token") throw new Error("bad token");
      return { getPayload: () => ({ email: mockEmail, email_verified: true, name: "Gina", nonce: mockNonce }) };
    }
  },
}));

process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
const { connect, clear, disconnect } = require("./helpers/setup");

let app;
beforeAll(async () => {
  await connect();
  app = require("../app");
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(clear);
afterAll(disconnect);

const verifier = "v".repeat(43);
const challenge = crypto.createHash("sha256").update(verifier).digest("hex");
const RETURN = "exp://192.168.1.5:8081/--/google-auth";

async function start(ret = RETURN, ch = challenge) {
  const res = await request(app).get("/api/auth/google/app").query({ return: ret, challenge: ch });
  if (res.status !== 302) return res;
  const q = new URL(res.headers.location).searchParams;
  mockNonce = q.get("nonce");
  return { res, state: q.get("state"), redirectUri: q.get("redirect_uri") };
}
const codeFrom = (html) => /[?&]code=([\w-]+)/.exec(html)?.[1];

describe("Google sign-in for the app", () => {
  it("rejects links that don't go back to the app", async () => {
    const res = await request(app).get("/api/auth/google/app").query({ return: "https://evil.example/steal", challenge });
    expect(res.status).toBe(400);
  });

  it("signs in a new Google user end to end", async () => {
    const { state, redirectUri } = await start();
    expect(redirectUri).toMatch(/\/api\/auth\/google\/app\/callback$/);
    const cb = await request(app).post("/api/auth/google/app/callback").type("form").send({ id_token: "good-token", state });
    expect(cb.status).toBe(200);
    expect(cb.text).toContain(RETURN);
    const code = codeFrom(cb.text);
    expect(code).toBeTruthy();

    const bad = await request(app).post("/api/auth/google/app/exchange").send({ code, verifier: "wrong" });
    expect(bad.status).toBe(400);
    // A failed try burns the code too.
    const reuse = await request(app).post("/api/auth/google/app/exchange").send({ code, verifier });
    expect(reuse.status).toBe(400);
  });

  it("exchanges a code once for a token", async () => {
    const { state } = await start();
    const cb = await request(app).post("/api/auth/google/app/callback").type("form").send({ id_token: "good-token", state });
    const code = codeFrom(cb.text);
    const ok = await request(app).post("/api/auth/google/app/exchange").send({ code, verifier });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();
    expect(ok.body.user.email).toBe(mockEmail);
    const again = await request(app).post("/api/auth/google/app/exchange").send({ code, verifier });
    expect(again.status).toBe(400);
  });

  it("refuses a tampered state", async () => {
    const { state } = await start();
    const res = await request(app).post("/api/auth/google/app/callback").type("form").send({ id_token: "good-token", state: state.replace(/.$/, (c) => (c === "A" ? "B" : "A")) });
    expect(res.status).toBe(400);
  });

  it("sends an error back to the app when Google says no", async () => {
    const { state } = await start();
    const res = await request(app).post("/api/auth/google/app/callback").type("form").send({ error: "access_denied", state });
    expect(res.text).toContain("error=cancelled");
  });

  it("gives Android phones an intent link that opens the app", async () => {
    const { state } = await start();
    const res = await request(app)
      .post("/api/auth/google/app/callback")
      .set("User-Agent", "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131 Mobile Safari/537.36")
      .type("form")
      .send({ id_token: "good-token", state });
    expect(res.text).toMatch(/href="intent:\/\/192\.168\.1\.5:8081\/--\/google-auth\?code=[\w-]+#Intent;scheme=exp;package=host\.exp\.exponent;end"/);
  });

  it("lets the app claim the sign-in with its verifier when the browser never came back", async () => {
    const own = "w".repeat(43);
    const early = await request(app).post("/api/auth/google/app/exchange").send({ verifier: own });
    expect(early.status).toBe(404);
    const { state } = await start(RETURN, crypto.createHash("sha256").update(own).digest("hex"));
    await request(app).post("/api/auth/google/app/callback").type("form").send({ id_token: "good-token", state });
    const ok = await request(app).post("/api/auth/google/app/exchange").send({ verifier: own });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();
    const again = await request(app).post("/api/auth/google/app/exchange").send({ verifier: own });
    expect(again.status).toBe(404);
  });
});
