// One place that talks to Gemini, through Google's current SDK (@google/genai).
// The old @google/generative-ai package and the "gemini-pro" model are retired.
// Callers get plain text back, or null when Gemini is off or fails, and fall
// back to their own canned answers.
const { GoogleGenAI } = require("@google/genai");

const DEFAULT_MODEL = "gemini-2.5-flash";
const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS) || 15000;

let client = null;
function getClient() {
  if (!process.env.GEMINI_API_KEY) return null;
  if (!client) client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return client;
}

const isEnabled = () => Boolean(process.env.GEMINI_API_KEY);

async function generateText(prompt, { model, json = false } = {}) {
  const ai = getClient();
  if (!ai) return null;
  try {
    const call = ai.models.generateContent({
      model: model || process.env.GEMINI_MODEL || DEFAULT_MODEL,
      contents: prompt,
      config: json ? { responseMimeType: "application/json" } : undefined,
    });
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("Gemini timed out")), TIMEOUT_MS).unref?.());
    const res = await Promise.race([call, timeout]);
    const text = (res?.text || "").trim();
    return text || null;
  } catch (err) {
    console.error("❌ Gemini call failed:", err.message);
    return null;
  }
}

// Asks for JSON and parses it; null if Gemini is off or the reply isn't JSON.
async function generateJSON(prompt, opts = {}) {
  const text = await generateText(prompt, { ...opts, json: true });
  if (!text) return null;
  try {
    return JSON.parse(text.replace(/```json|```/g, "").trim());
  } catch {
    return null;
  }
}

// Tests swap the client.
function _setClient(c) {
  client = c;
}

module.exports = { DEFAULT_MODEL, isEnabled, generateText, generateJSON, _setClient };
