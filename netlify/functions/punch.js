import { loadHours, saveHours, keyMatches, punch } from "./lib/hours.js";

// The Siri Shortcut: POST /api/punch?key=... with { "text": "shop" } (or the words as plain text or a form).
// Answers in plain text, which the Shortcut speaks back
const say = (text, status = 200) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

// The words, however the Shortcut sent them: a JSON field named text (any capitalization, or the only
// field there is), a form, plain text, or ?text= in the link
export function wordsFrom(body, url) {
  const fromObject = (o) => {
    if (typeof o === "string") return o;
    if (!o || typeof o !== "object") return "";
    const key = Object.keys(o).find((k) => k.trim().toLowerCase() === "text");
    if (key && typeof o[key] === "string") return o[key];
    const strings = Object.values(o).filter((v) => typeof v === "string" && v.trim());
    return strings.length === 1 ? strings[0] : "";
  };
  let words = "";
  try {
    words = fromObject(JSON.parse(body));
  } catch {
    words = /^[^=\s]+=/.test(body) ? fromObject(Object.fromEntries(new URLSearchParams(body))) : body;
  }
  return String(words || url.searchParams.get("text") || "").trim().slice(0, 200);
}

export default async (req) => {
  if (req.method !== "POST") return say("The shortcut has to use Method POST. Tap the arrow on Get Contents of URL and set Method to POST.", 405);
  const data = await loadHours();
  const url = new URL(req.url);
  if (!keyMatches(data, url.searchParams.get("key") || req.headers.get("x-punch-key"))) {
    return say("LMX Home didn’t recognize this shortcut. Copy the link again from the Hours card.", 401);
  }

  const text = wordsFrom(await req.text(), url);
  if (!text) {
    return say("LMX Home got the request but no words. In the shortcut, Request Body should be JSON with a Text field named text, set to Provided Input.");
  }

  const result = punch(data, text);
  if (result.ok) await saveHours(data);
  return say(result.reply);
};
