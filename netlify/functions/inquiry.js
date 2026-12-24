import { loadHours, keyMatches } from "./lib/hours.js";
import { loadMarketing, saveMarketing, parseInquiry, sourceFromReferrer, newId } from "./lib/marketing.js";

// Inquiries arriving on their own:
// - The lmxfurniture.com contact form, when it's sent: { page, referrer, landing, utm } (no names or messages)
// - The "New inquiry" Siri Shortcut: POST ?key=... (the same key as the hours clock) with { text: "google, restaurant tables" }
const SITE_ORIGINS = ["https://lmxfurniture.com", "https://www.lmxfurniture.com"];
const cors = (origin) => (SITE_ORIGINS.includes(origin) ? { "access-control-allow-origin": origin, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" } : {});
const say = (text, status = 200, headers = {}) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });

const NAMES = { google: "Google", bing: "Bing", chatgpt: "ChatGPT or another AI", instagram: "Instagram", facebook: "Facebook", bvm: "the BVM magazine or its ads", yelp: "Yelp", nextdoor: "Nextdoor", marketplace: "a marketplace listing", flyer: "a flyer", referral: "word of mouth", website: "the website", other: "another site", unknown: "somewhere not said" };
const CHANNEL_NAMES = { call: "call", text: "text", email: "email", dm: "message", visit: "visit", form: "website form" };

function thisMonth(inquiries) {
  const now = new Date();
  return inquiries.filter((i) => { const d = new Date(i.at); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); }).length;
}

export default async (req) => {
  const origin = req.headers.get("origin") || "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return say("Send a POST.", 405);
  const url = new URL(req.url);
  const body = await req.text();
  let parsed = {};
  try { parsed = JSON.parse(body); } catch { parsed = { text: body }; }

  // From the website form (sent with sendBeacon as text, so no preflight)
  if (url.searchParams.get("from") === "site") {
    const referer = req.headers.get("referer") || "";
    if (!SITE_ORIGINS.some((o) => origin === o || referer.startsWith(o))) return say("Not from the site.", 403);
    const data = await loadMarketing();
    // A form sent twice by mistake within 2 minutes from the same page counts once
    const recent = data.inquiries.filter((i) => i.channel === "form" && Date.now() - Date.parse(i.at) < 120e3 && i.page === parsed.page);
    if (recent.length) return say("ok", 200, cors(origin));
    // Keep the site from filling the list if something loops: at most 30 form inquiries a day
    if (data.inquiries.filter((i) => i.channel === "form" && Date.now() - Date.parse(i.at) < 864e5).length >= 30) return say("ok", 200, cors(origin));
    const s = (v, n = 200) => String(v || "").slice(0, n);
    data.inquiries.push({
      id: newId(), at: new Date().toISOString(), channel: "form", by: "site",
      source: sourceFromReferrer(s(parsed.referrer), s(parsed.utm)),
      page: s(parsed.page, 120), landing: s(parsed.landing, 120), referrer: s(parsed.referrer).replace(/[?#].*$/, ""), utm: s(parsed.utm, 120),
      about: s(parsed.about, 80),
    });
    await saveMarketing(data);
    return say("ok", 200, cors(origin));
  }

  // From Siri
  const hours = await loadHours();
  if (!keyMatches(hours, url.searchParams.get("key"))) return say("LMX Home didn’t recognize this shortcut. Copy the link again from the Marketing page.", 401);
  const text = String((typeof parsed === "object" && (parsed.text || parsed.Text || Object.values(parsed).find((v) => typeof v === "string"))) || "").trim();
  if (!text) return say("LMX Home got the request but no words. Set the shortcut’s text field to Provided Input.");
  const words = text.toLowerCase();
  if (/^(undo|cancel|scratch that|delete (that|it|the last( one)?))$/.test(words.replace(/[.!]/g, "").trim())) {
    const data = await loadMarketing();
    const last = [...data.inquiries].reverse().find((i) => i.by === "siri" && Date.now() - Date.parse(i.at) < 3600e3);
    if (!last) return say("There’s no inquiry from the last hour to take back.");
    data.inquiries = data.inquiries.filter((i) => i !== last);
    await saveMarketing(data);
    return say(`Removed the ${CHANNEL_NAMES[last.channel] || "inquiry"} from ${NAMES[last.source] || last.source}.`);
  }
  const inq = parseInquiry(text);
  const data = await loadMarketing();
  data.inquiries.push({ id: newId(), at: new Date().toISOString(), by: "siri", heard: text.slice(0, 200), ...inq });
  await saveMarketing(data);
  const count = thisMonth(data.inquiries);
  return say(`Logged a ${CHANNEL_NAMES[inq.channel]} from ${NAMES[inq.source]}${inq.about ? ` about ${inq.about}` : ""}. ${count} ${count === 1 ? "inquiry" : "inquiries"} this month.${inq.source === "unknown" ? " Next time, say where they heard about you, like Google or Instagram." : ""}`);
};
