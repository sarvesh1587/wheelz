const gemini = require("../services/gemini");

describe("gemini service", () => {
  const saved = process.env.GEMINI_API_KEY;
  afterEach(() => {
    if (saved === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved;
    gemini._setClient(null);
  });

  it("returns null without an API key so callers use their fallback", async () => {
    delete process.env.GEMINI_API_KEY;
    expect(gemini.isEnabled()).toBe(false);
    expect(await gemini.generateText("hi")).toBeNull();
  });

  it("calls the current SDK with a supported model and returns the text", async () => {
    process.env.GEMINI_API_KEY = "test";
    const generateContent = jest.fn(async () => ({ text: "  Namaste!  " }));
    gemini._setClient({ models: { generateContent } });
    expect(await gemini.generateText("hello")).toBe("Namaste!");
    const args = generateContent.mock.calls[0][0];
    expect(args.contents).toBe("hello");
    expect(args.model).not.toMatch(/gemini-pro$/);
  });

  it("parses JSON replies, even inside code fences", async () => {
    process.env.GEMINI_API_KEY = "test";
    gemini._setClient({ models: { generateContent: async () => ({ text: '```json\n{"from":"Pune","days":3}\n```' }) } });
    expect(await gemini.generateJSON("x")).toEqual({ from: "Pune", days: 3 });
  });

  it("returns null when the API errors", async () => {
    process.env.GEMINI_API_KEY = "test";
    jest.spyOn(console, "error").mockImplementation(() => {});
    gemini._setClient({ models: { generateContent: async () => { throw new Error("404 model not found"); } } });
    expect(await gemini.generateText("x")).toBeNull();
  });
});
