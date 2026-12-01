// Tests must never reach real services, even when backend/.env has real keys.
describe("test environment", () => {
  it("keeps real email, AI, upload and database settings out", () => {
    require("../app"); // loads .env through dotenv
    for (const key of ["EMAIL_USER", "EMAIL_PASS", "GMAIL_REFRESH_TOKEN", "GEMINI_API_KEY", "CLOUDINARY_API_SECRET", "MONGO_URI"])
      expect(process.env[key]).toBe("");
    expect(process.env.NODE_ENV).toBe("test");
  });

  it("does not send email", async () => {
    const { sendEmail } = require("../services/emailService");
    await expect(sendEmail({ to: "someone@example.com", subject: "hi", html: "<p>hi</p>" })).resolves.toBeNull();
  });
});
