import { getStore } from "@netlify/blobs";
import { loadHours, saveHours, keyMatches, punch } from "./lib/hours.js";

// The Siri Shortcut: POST /api/punch?key=... with { "text": "shop" } (or the words as plain text or a form).
// Answers in plain text, which the Shortcut speaks back
const say = (text, status = 200) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

// Any value to words: strings as they are, lists joined, numbers written out
const asWords = (v) => (Array.isArray(v) ? v.map(asWords).join(" ") : typeof v === "string" || typeof v === "number" ? String(v) : "");

// The words, however the Shortcut sent them: a field named text (any capitalization, or the only
// field there is), JSON, a form, plain text, or ?text= in the link. ?text= wins, so a
// one-step shortcut (the clock-out link) works whatever its Request Body holds
export function wordsFrom(body, url) {
  const fixed = (url.searchParams.get("text") || "").trim();
  if (fixed) return fixed.slice(0, 200);
  const fromObject = (o) => {
    if (typeof o === "string") return o;
    if (!o || typeof o !== "object" || Array.isArray(o)) return asWords(o);
    const key = Object.keys(o).find((k) => k.trim().toLowerCase() === "text");
    if (key) return asWords(o[key]) || (o[key] && typeof o[key] === "object" ? fromObject(o[key]) : "");
    const values = Object.values(o).map((v) => (v && typeof v === "object" && !Array.isArray(v) ? fromObject(v) : asWords(v))).filter((v) => v.trim());
    return values.length === 1 ? values[0] : "";
  };
  let words = "";
  try {
    words = fromObject(JSON.parse(body));
  } catch {
    words = /^[^=\s]+=/.test(body) ? fromObject(Object.fromEntries(new URLSearchParams(body))) : body;
  }
  return String(words || "").trim().slice(0, 200);
}

// What arrived, spoken back when no words could be found, so the shortcut can be fixed
function describe(contentType, body) {
  if (!body.trim()) return "The request was empty.";
  const shown = body.replace(/\s+/g, " ").slice(0, 120);
  return `It received ${contentType ? contentType.split(";")[0] : "no content type"}: ${shown}`;
}

// The last few requests (type and body, never the key), to check what the Shortcut really sends
async function remember(contentType, body, words) {
  try {
    const store = getStore({ name: "home", consistency: "strong" });
    const log = (await store.get("punch-log.json", { type: "json" })) || [];
    log.push({ at: new Date().toISOString(), contentType, body: body.slice(0, 500), words });
    await store.setJSON("punch-log.json", log.slice(-15));
  } catch { /* the log is only a help */ }
}

export default async (req) => {
  if (req.method !== "POST") return say("The shortcut has to use Method POST. Tap the arrow on Get Contents of URL and set Method to POST.", 405);
  const data = await loadHours();
  const url = new URL(req.url);
  if (!keyMatches(data, url.searchParams.get("key") || req.headers.get("x-punch-key"))) {
    return say("LMX Home didn’t recognize this shortcut. Copy the link again from the Hours card.", 401);
  }

  const contentType = req.headers.get("content-type") || "";
  let body = await req.text();
  // Request Body set to Form sends multipart: turn it into name=value pairs
  if (/multipart\/form-data/i.test(contentType)) {
    try {
      const form = await new Response(body, { headers: { "content-type": contentType } }).formData();
      body = JSON.stringify(Object.fromEntries([...form.entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""])));
    } catch { /* leave it as it came */ }
  }
  const text = wordsFrom(body, url);
  await remember(contentType, body, text);
  if (!text) {
    return say(`LMX Home got the request but no words. ${describe(contentType, body)}`);
  }

  const result = punch(data, text);
  if (result.ok) await saveHours(data);
  return say(result.reply);
};
