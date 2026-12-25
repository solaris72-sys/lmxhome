import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";

// Marketing: target search terms, inquiries (and where they came from), and platform numbers
// typed in from dashboards that have no open data feed (BVM, Google Business Profile, Instagram).

const KEY = "marketing.json";
const SEARCH_KEY = "marketing-search.json";
const SITE = "https://lmxfurniture.com";
const store = () => getStore({ name: "home", consistency: "strong" });
export const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

const term = (phrase, theme, extra = {}) => ({ id: newId(), phrase, theme, added: "2026-12-24", ...extra });

// Starting list. "Restaurants & businesses" is the new direction: none of these words are on the site yet
const STARTING_TERMS = [
  ...["restaurant tables", "custom restaurant furniture", "bar top", "booth seating", "commercial woodworking", "custom tables for cafe"]
    .map((p) => term(p, "Restaurants & businesses")),
  ...["custom furniture", "custom dining table", "walnut table", "furniture maker", "woodworker", "custom cabinets"]
    .map((p) => term(p, "Custom furniture")),
  ...["woodworking lessons", "woodworking classes"].map((p) => term(p, "Lessons")),
  ...["walnut lumber", "walnut slabs"].map((p) => term(p, "Lumber")),
  term("custom framing", "Framing"),
];

// Numbers already read from the dashboards (BVM on November 4 and December 24, 2026; Google Business Profile for October 2026)
const STARTING_SNAPSHOTS = [
  { id: newId(), platform: "bvm", date: "2026-11-04", window: "Last 90 days", values: { metaImpressions: 6373, metaReach: 5878, metaClicks: 88, listingGoogle: 378, listingFacebook: 5569, calls: 0, websiteClicks: 10, directions: 140, cost: 406.10 } },
  { id: newId(), platform: "bvm", date: "2026-12-24", window: "Last 90 days", values: { metaImpressions: 11024, metaReach: 10097, listingGoogle: 560, listingFacebook: 9813, calls: 2, websiteClicks: 13, directions: 101, cost: 406.10 } },
  { id: newId(), platform: "gbp", date: "2026-10-31", window: "October 2026", values: { views: 188, searches: 22, calls: 0, websiteClicks: 3, directions: 37 } },
];

export async function loadMarketing() {
  let data = await store().get(KEY, { type: "json" });
  if (!data) {
    data = { terms: STARTING_TERMS, inquiries: [], snapshots: STARTING_SNAPSHOTS };
    await saveMarketing(data);
  }
  data.terms ||= [];
  data.inquiries ||= [];
  data.snapshots ||= [];
  return data;
}
export const saveMarketing = (data) => store().setJSON(KEY, data);
export const loadSearch = async () => (await store().get(SEARCH_KEY, { type: "json" })) || null;

// ── Where an inquiry came from, from a few spoken or typed words ──

const SOURCES = [
  ["chatgpt", /\b(chat ?gpt|gpt|openai|ai|claude|gemini|perplexity|copilot)\b/],
  ["google", /\b(google|googled|search(ed)?|maps)\b/],
  ["bing", /\bbing\b/],
  ["instagram", /\b(instagram|insta|ig)\b/],
  ["facebook", /\b(facebook|fb|meta)\b/],
  ["bvm", /\b(bvm|magazine|berkeley hills( living)?|newsletter ad|print ad)\b/],
  ["yelp", /\byelp\b/],
  ["nextdoor", /\bnext ?door\b/],
  ["marketplace", /\b(marketplace|craigslist|etsy|offer ?up)\b/],
  ["flyer", /\b(flyer|flier|postcard|qr)\b/],
  ["referral", /\b(word of mouth|friend|referral|referred|neighbor|past client|repeat)\b/],
  ["website", /\b(website|site|lmxfurniture)\b/],
];
const CHANNELS = [["text", /\b(text|texted|sms)\b/], ["email", /\b(email|emailed|e-mail)\b/], ["dm", /\b(dm|dmed|message|messaged)\b/], ["visit", /\b(walk ?in|visit|stopped by|in person)\b/], ["call", /\b(call|called|phone)\b/]];

export function parseInquiry(raw) {
  let text = String(raw || "").toLowerCase().replace(/[‘’]/g, "'").replace(/[“”".!?,;]/g, " ").replace(/\s+/g, " ").trim();
  const source = SOURCES.find(([, re]) => re.test(text))?.[0] || "unknown";
  const channel = CHANNELS.find(([, re]) => re.test(text))?.[0] || "call";
  for (const [, re] of [...SOURCES, ...CHANNELS]) text = text.replace(new RegExp(re.source, "g"), " ");
  const about = text.replace(/\b(new inquiry|inquiry|from|about|for|a|an|the|on|via|through|they|wants?|wanted|looking|someone|somebody|person|lead|found|find|me|i|recommended|saw|seen|heard|of|us|my|work|on)\b/g, " ").replace(/\s+/g, " ").trim();
  return { source, channel, about: about.slice(0, 120) };
}

// Website visits: where the visitor first came from (their browser's referrer), as a source
export function sourceFromReferrer(ref, utm) {
  const r = String(utm || ref || "").toLowerCase();
  if (!r) return "website";
  if (/chatgpt|openai|perplexity|claude\.ai|gemini|copilot/.test(r)) return "chatgpt";
  if (/google/.test(r)) return "google";
  if (/bing|duckduckgo|yahoo/.test(r)) return "bing";
  if (/instagram/.test(r)) return "instagram";
  if (/facebook|fb\.|meta/.test(r)) return "facebook";
  if (/yelp/.test(r)) return "yelp";
  if (/nextdoor/.test(r)) return "nextdoor";
  if (/flyer|qr|lmxflyers/.test(r)) return "flyer";
  if (/lmxfurniture\.com/.test(r)) return "website";
  return "other";
}

// ── Search data: Google Search Console and Bing Webmaster Tools ──

const iso = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5);

export const searchSetup = () => ({
  google: Boolean(process.env.GSC_CLIENT_EMAIL && process.env.GSC_PRIVATE_KEY),
  bing: Boolean(process.env.BING_WEBMASTER_KEY),
});

// Rebuild the key in standard form, so a paste that lost its line breaks, kept the
// literal \n characters, or picked up quotes or a trailing comma still works
function cleanPem(raw) {
  const body = String(raw).replace(/\\n/g, "\n").replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/[^A-Za-z0-9+/=]/g, "");
  return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----\n`;
}

async function googleToken() {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
    iss: process.env.GSC_CLIENT_EMAIL, scope: "https://www.googleapis.com/auth/webmasters.readonly",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  })}`;
  const key = cleanPem(process.env.GSC_PRIVATE_KEY);
  let sig;
  try { sig = crypto.sign("RSA-SHA256", Buffer.from(unsigned), key).toString("base64url"); }
  catch (e) {
    // Describe the saved key without showing it, so a bad paste is easy to spot
    const raw = String(process.env.GSC_PRIVATE_KEY);
    const body = key.replace(/-----[A-Z ]+-----|\s/g, "");
    throw new Error(`The GSC_PRIVATE_KEY in Netlify can't be read (${raw.length} characters, ${/BEGIN PRIVATE KEY/.test(raw) ? "has" : "no"} BEGIN line, ${/END PRIVATE KEY/.test(raw) ? "has" : "no"} END line, ${body.length} of about 1,620 key characters). Copy the whole private_key value again.`);
  }
  const jwt = `${unsigned}.${sig}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google sign-in failed: ${body.error_description || body.error || res.status}`);
  return body.access_token;
}

// Searches in each 28-day window (Search Console runs about 3 days behind)
async function googleQueries() {
  const token = await googleToken();
  const site = process.env.GSC_SITE || "sc-domain:lmxfurniture.com";
  const window = async (from, to) => {
    const res = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ startDate: iso(from), endDate: iso(to), dimensions: ["query"], rowLimit: 1000 }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Search Console: ${body.error?.message || res.status}`);
    return (body.rows || []).map((r) => ({ query: r.keys[0], impressions: r.impressions, clicks: r.clicks, position: r.position }));
  };
  const [now, before] = await Promise.all([window(daysAgo(31), daysAgo(3)), window(daysAgo(59), daysAgo(32))]);
  return { now, before, range: `${iso(daysAgo(31))} to ${iso(daysAgo(3))}` };
}

// Bing reports each search by week; add up the last 4 weeks and the 4 before
async function bingQueries() {
  const url = `https://ssl.bing.com/webmaster/api.svc/json/GetQueryStats?siteUrl=${encodeURIComponent(SITE + "/")}&apikey=${encodeURIComponent(process.env.BING_WEBMASTER_KEY)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Bing: ${body.Message || res.status}`);
  const cut1 = daysAgo(28).getTime();
  const cut2 = daysAgo(56).getTime();
  const sum = (rows) => {
    const by = {};
    for (const r of rows) {
      const q = (by[r.Query] ||= { query: r.Query, impressions: 0, clicks: 0, posSum: 0 });
      q.impressions += r.Impressions;
      q.clicks += r.Clicks;
      q.posSum += (r.AvgImpressionPosition || 0) * r.Impressions;
    }
    return Object.values(by).map(({ posSum, ...q }) => ({ ...q, position: q.impressions ? posSum / q.impressions : null }));
  };
  const when = (r) => Number(/\d+/.exec(r.Date || "")?.[0] || 0);
  const rows = body.d || [];
  return { now: sum(rows.filter((r) => when(r) >= cut1)), before: sum(rows.filter((r) => when(r) >= cut2 && when(r) < cut1)) };
}

// The words on each page of the site, to show which terms the site actually uses
async function siteText() {
  const res = await fetch(`${SITE}/sitemap.xml`, { signal: AbortSignal.timeout(5000) });
  const urls = [...(await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  const pages = {};
  await Promise.all(urls.slice(0, 60).map(async (u) => {
    try {
      const html = await (await fetch(u, { signal: AbortSignal.timeout(5000) })).text();
      pages[u.replace(SITE, "") || "/"] = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&[a-z]+;/g, " ")
        .toLowerCase().replace(/\s+/g, " ");
    } catch { /* skip a page that doesn't answer */ }
  }));
  return pages;
}

// Fetches everything it can, keeping whatever part fails as an error to show
export async function refreshSearch() {
  const setup = searchSetup();
  const out = { fetchedAt: new Date().toISOString(), errors: {} };
  await Promise.all([
    setup.google ? googleQueries().then((g) => { out.google = g; }).catch((e) => { out.errors.google = e.message; }) : null,
    setup.bing ? bingQueries().then((b) => { out.bing = b; }).catch((e) => { out.errors.bing = e.message; }) : null,
    siteText().then((p) => { out.pages = p; }).catch((e) => { out.errors.site = e.message; }),
  ]);
  await store().setJSON(SEARCH_KEY, out);
  return out;
}
