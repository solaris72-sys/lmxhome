import { loadHours, saveHours, keyMatches, punch } from "./lib/hours.js";

// The Siri Shortcut: POST /api/punch?key=... with { "text": "shop" } (or the words as plain text).
// Answers in plain text, which the Shortcut speaks back
const say = (text, status = 200) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

export default async (req) => {
  if (req.method !== "POST") return say("Send a POST with what you're working on.", 405);
  const data = await loadHours();
  const url = new URL(req.url);
  if (!keyMatches(data, url.searchParams.get("key") || req.headers.get("x-punch-key"))) {
    return say("LMX Home didn’t recognize this shortcut. Copy the link again from the Hours card.", 401);
  }

  const body = await req.text();
  let text = body;
  try {
    const parsed = JSON.parse(body);
    text = typeof parsed === "string" ? parsed : parsed?.text;
  } catch { /* plain text */ }
  text = String(text || url.searchParams.get("text") || "").slice(0, 200);

  const result = punch(data, text);
  if (result.ok) await saveHours(data);
  return say(result.reply);
};
